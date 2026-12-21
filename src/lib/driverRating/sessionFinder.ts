// Driver Rating's session finder (docs/driver-rating.md): a driver's uploaded laps grouped into driving sessions, each
// with a stable key and a fingerprint of the laps it holds, so a session is assessed once, again only when more of it
// arrives, and never twice. Pure, no I/O, so `node --test` runs it.
//
// A lap is one lap however often it was uploaded: online by iRacing's subsession, session and lap number; offline by
// track, car, session, lap and lap time (My Dashboard's LAP_KEY_SQL). A session is one iRacing session online
// (practice, qualifying and a race are three); offline, laps of one simulator, car and track 30 minutes apart or more,
// or whose lap number goes back, start a new one (as on My Sessions).

export type FinderLap = {
  id: number;
  track: string;
  trackKey: string | null;
  simulator: string;
  car: string;
  subsessionId: number;
  sessionNum: number;
  sessionType: string;
  lapNumber: number;
  lapTimeSeconds: number;
  hasPosition: boolean;
  completedAt: Date;
  uploadedAt: Date;
};

export type FoundSession<L extends FinderLap = FinderLap> = {
  key: string;
  simulator: string;
  car: string;
  track: string;
  trackKey: string | null;
  sessionType: string;
  laps: L[];
  startedAt: Date;
  endedAt: Date;
  // The latest upload of any of its laps: a session is settled once nothing has arrived for a while
  lastUploadAt: Date;
  lapCount: number;
  positionLaps: number;
  fingerprint: string;
};

export const OFFLINE_GAP_MS = 30 * 60_000;

const lower = (s: string) => s.trim().toLowerCase();
const layoutOf = (lap: FinderLap) => lower(lap.trackKey ?? lap.track);

export function lapKey(lap: FinderLap): string {
  return lap.subsessionId > 0
    ? `${lap.simulator}|${lap.subsessionId}|${lap.sessionNum}|${lap.lapNumber}`
    : `${lap.simulator}|offline|${lower(lap.track)}|${lower(lap.car)}|${lap.sessionNum}|${lap.lapNumber}|${lap.lapTimeSeconds}`;
}

// FNV-1a, 32 bits twice with different seeds: a fingerprint, not a security measure
export function fingerprintOf(keys: readonly string[]): string {
  const text = [...keys].sort().join('\n');
  const hash = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  return `${hash(0x811c9dc5)}${hash(0x01000193)}`;
}

function toSession<L extends FinderLap>(key: string, laps: L[]): FoundSession<L> {
  const sorted = [...laps].sort((a, b) => a.completedAt.getTime() - b.completedAt.getTime() || a.id - b.id);
  const newest = sorted[sorted.length - 1];
  return {
    key,
    simulator: newest.simulator,
    car: newest.car,
    track: newest.track,
    trackKey: newest.trackKey,
    sessionType: newest.sessionType,
    laps: sorted,
    startedAt: sorted[0].completedAt,
    endedAt: newest.completedAt,
    lastUploadAt: new Date(Math.max(...sorted.map((l) => l.uploadedAt.getTime()))),
    lapCount: sorted.length,
    positionLaps: sorted.filter((l) => l.hasPosition).length,
    fingerprint: fingerprintOf(sorted.map(lapKey)),
  };
}

// Every session in these laps (any order), oldest first
export function findSessions<L extends FinderLap>(laps: readonly L[]): FoundSession<L>[] {
  // One row per lap: the first uploaded
  const unique = new Map<string, L>();
  for (const lap of [...laps].sort((a, b) => a.id - b.id)) {
    const key = lapKey(lap);
    if (!unique.has(key)) unique.set(key, lap);
  }

  const online = new Map<string, L[]>();
  const offline = new Map<string, L[]>();
  for (const lap of unique.values()) {
    if (lap.subsessionId > 0) {
      const key = `${lap.simulator}|${lap.subsessionId}|${lap.sessionNum}|${lower(lap.car)}|${layoutOf(lap)}`;
      const group = online.get(key);
      if (group) group.push(lap);
      else online.set(key, [lap]);
    } else {
      const key = `${lap.simulator}|${lower(lap.car)}|${layoutOf(lap)}`;
      const group = offline.get(key);
      if (group) group.push(lap);
      else offline.set(key, [lap]);
    }
  }

  const sessions: FoundSession<L>[] = [...online].map(([key, group]) => toSession(key, group));
  for (const [group, groupLaps] of offline) {
    const sorted = [...groupLaps].sort((a, b) => a.completedAt.getTime() - b.completedAt.getTime() || a.id - b.id);
    let current: L[] = [];
    const flush = () => {
      if (current.length > 0) sessions.push(toSession(`${group.replace(/\|/, '|offline|')}|${current[0].completedAt.getTime()}`, current));
      current = [];
    };
    for (const lap of sorted) {
      const previous = current[current.length - 1];
      if (previous && (lap.completedAt.getTime() - previous.completedAt.getTime() >= OFFLINE_GAP_MS || lap.lapNumber < previous.lapNumber)) flush();
      current.push(lap);
    }
    flush();
  }
  return sessions.sort((a, b) => a.endedAt.getTime() - b.endedAt.getTime() || (a.key < b.key ? -1 : 1));
}

// What's already stored about a session
export type KnownSession = {
  key: string;
  simulator: string;
  car: string;
  track: string;
  trackKey: string | null;
  startedAt: Date;
  endedAt: Date;
  lapCount: number;
  positionLaps: number;
  fingerprint: string;
  status: 'assessed' | 'insufficient' | 'failed';
  attempts: number;
  nextAttemptAt: Date | null;
};

export type SessionDecision<L extends FinderLap> =
  | { action: 'assess'; session: FoundSession<L>; storedKey: string; why: 'new' | 'moreLaps' | 'morePositions' | 'retry' }
  | { action: 'skip'; session: FoundSession<L>; why: 'unsettled' | 'unchanged' | 'fewerLaps' | 'waitingRetry' | 'beforeActivation' };

export type DecideOptions = { now: Date; settleMs: number; activatedAt: Date | null; maxAttempts: number; reprocess?: boolean };

// Whether each found session needs (re)assessing. A session matches its stored assessment by key, else (an offline
// session whose first lap expired has a new key) by the same simulator, car and layout overlapping in time; it's
// assessed again only when it has more laps, or more laps with track positions, than were assessed: laps expiring or
// being erased never change a rating that was earned from them.
export function decideSessions<L extends FinderLap>(found: readonly FoundSession<L>[], known: readonly KnownSession[], options: DecideOptions): SessionDecision<L>[] {
  const byKey = new Map(known.map((k) => [k.key, k]));
  return found.map((session): SessionDecision<L> => {
    let stored = byKey.get(session.key);
    if (!stored && session.key.includes('|offline|')) {
      stored = known.find(
        (k) =>
          k.key.includes('|offline|') && k.simulator === session.simulator &&
          lower(k.car) === lower(session.car) &&
          lower(k.trackKey ?? k.track) === lower(session.trackKey ?? session.track) &&
          k.startedAt.getTime() <= session.endedAt.getTime() &&
          session.startedAt.getTime() <= k.endedAt.getTime()
      );
    }
    if (options.now.getTime() - session.lastUploadAt.getTime() < options.settleMs) return { action: 'skip', session, why: 'unsettled' };
    if (!stored) {
      if (options.activatedAt && session.endedAt.getTime() < options.activatedAt.getTime()) return { action: 'skip', session, why: 'beforeActivation' };
      return { action: 'assess', session, storedKey: session.key, why: 'new' };
    }
    if (options.reprocess && session.lapCount >= stored.lapCount) {
      return { action: 'assess', session, storedKey: stored.key, why: 'retry' };
    }
    // A failed attempt (a first one, or assessing more of an assessed session) waits for its retry, and stops after
    // maxAttempts until an Admin's recalculation
    if (stored.attempts > 0) {
      if (stored.attempts >= options.maxAttempts) return { action: 'skip', session, why: 'waitingRetry' };
      if (stored.nextAttemptAt && stored.nextAttemptAt.getTime() > options.now.getTime()) return { action: 'skip', session, why: 'waitingRetry' };
    }
    if (stored.status === 'failed') return { action: 'assess', session, storedKey: stored.key, why: 'retry' };
    if (session.lapCount > stored.lapCount) return { action: 'assess', session, storedKey: stored.key, why: 'moreLaps' };
    if (session.lapCount === stored.lapCount && session.positionLaps > stored.positionLaps) return { action: 'assess', session, storedKey: stored.key, why: 'morePositions' };
    return { action: 'skip', session, why: session.lapCount < stored.lapCount ? 'fewerLaps' : 'unchanged' };
  });
}

// Up to `max` of the laps spread evenly over the session (always the first and last), for measuring the focus areas:
// an even spread rather than the fastest, so a long session's sample isn't biased
export function spreadSample<T>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  if (max <= 1) return items.slice(0, Math.max(0, max));
  const picked = new Set<number>();
  for (let i = 0; i < max; i++) picked.add(Math.round((i * (items.length - 1)) / (max - 1)));
  return [...picked].sort((a, b) => a - b).map((i) => items[i]);
}
