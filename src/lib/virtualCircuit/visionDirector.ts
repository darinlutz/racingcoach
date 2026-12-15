// The 3D Virtual Circuit's TV director (docs/virtual-circuit.md, "Broadcast cameras"): which car the cameras are on
// and which shot, decided from the cars' positions four times a second. Pure; tested by scripts/virtual-circuit.test.mjs.
//
// In order:
// 1. The followed driver (pinned, else the one the announcers follow) on pit road: the pit lane cameras, for as long as
//    they're on it. Nothing else interrupts a pit stop.
// 2. An announcer's cue (src/lib/broadcastCues.ts), while it holds: the car and shot of the moment being described, so
//    the picture cuts as the announcers speak.
// 3. Otherwise a rotation of shots on the followed car or the leader, eight seconds each, with close pairs framed
//    together and a lead change shown from behind. At least every two laps (FIXED_EVERY_LAPS; FIXED_EVERY_SECONDS
//    when laps aren't known) one of the 3D Camera Manager's four cameras (cam1-cam4, each over a quarter of the lap)
//    takes its turn: the one whose quarter the car will be in halfway through the shot.

import type { CameraCueKind } from '../broadcastCues.ts';
import type { CameraKind } from './cameras.ts';

export type RaceContext = {
  brake?: number | null;
  steering?: number | null;
  number?: string | null;
  session?: string;
  position?: number | null;
  lap?: number | null;
  gear?: number | null;
  commentary?: boolean;
  unavailable?: boolean;
  measuredSpeed?: boolean;
  // iRacing's CarIdx in the session, for the announcers' camera cues
  idx?: number | null;
};

export type Entry = RaceContext & { id: string; pct: number; speed: number; onPitRoad?: boolean; stopped?: boolean };

// An announcer's cue as the director gets it: the cars already resolved to the scene's ids; only passed while it holds
export type DirectorCue = { id: number; kind: CameraCueKind; carId: string | null; rivalId: string | null };

export type ProgrammeReason = 'pit' | 'cue' | 'rotation';
export type Programme = {
  subject: Entry;
  shot: CameraKind;
  order: Entry[];
  since: number;
  sequence: number;
  leaderId?: string;
  rivalId?: string;
  reason?: ProgrammeReason;
  cueId?: number;
  // When one of the four broadcast cameras was last used: the subject's laps run (lap + pct) and the clock
  fixedProgress?: number;
  fixedSince?: number;
};

export const FIXED_EVERY_LAPS = 2;
export const FIXED_EVERY_SECONDS = 150;
const SHOT_SECONDS = 8;
const FIXED_CAMERAS = ['cam1', 'cam2', 'cam3', 'cam4'] as const;

const progressOf = (entry: Entry) => (entry.lap != null ? entry.lap + entry.pct : null);

// The camera (cam1-cam4) whose quarter of the lap the car will be in halfway through a shot
export function fixedCameraFor(entry: Entry, length: number): CameraKind {
  const ahead = length > 0 ? (Math.max(0, entry.speed) * SHOT_SECONDS) / 2 / length : 0;
  const pct = (((entry.pct + ahead) % 1) + 1) % 1;
  return FIXED_CAMERAS[Math.min(3, Math.floor(pct * 4))];
}

function fixedDue(previous: Programme | null, subject: Entry, seconds: number) {
  if (previous?.fixedSince == null) return true;
  const progress = progressOf(subject);
  if (progress != null && previous.fixedProgress != null) return progress - previous.fixedProgress >= FIXED_EVERY_LAPS;
  return seconds - previous.fixedSince >= FIXED_EVERY_SECONDS;
}

function separation(first: Entry, second: Entry, length: number) {
  if (first.lap != null && second.lap != null) return Math.abs(first.lap - second.lap + first.pct - second.pct) * length;
  const delta = Math.abs(first.pct - second.pct);
  return Math.min(delta, 1 - delta) * length;
}
const rotation = ['helicopter', 'trackside', 'chase', 'broadcast', 'cinematic'] as const;

// The shot that tells each kind of moment best
export function cueShot(kind: CameraCueKind, subject: Entry, rival: Entry | null, length: number): CameraKind {
  switch (kind) {
    case 'pit':
      return subject.onPitRoad ? 'pit' : 'chase';
    case 'battle':
    case 'overtake':
      return rival && separation(subject, rival, length) < 120 ? 'battle' : 'chase';
    case 'incident':
      return 'helicopter';
    case 'start':
      return 'blimp';
    case 'fastestLap':
      return 'trackside';
    default:
      return 'chase';
  }
}

export function directVision(entries: Entry[], previous: Programme | null, pinned: string | null, seconds: number, length: number, cue: DirectorCue | null = null): Programme | null {
  const ordered = (session: string | undefined) => entries.filter(entry => entry.session === session).sort((first, second) => (first.position || Infinity) - (second.position || Infinity));
  const leaderOf = (order: Entry[]) => order.find(entry => !entry.unavailable) ?? order[0];
  const held = (shot: CameraKind, subject: Entry, reason: ProgrammeReason) => previous?.reason === reason && previous.shot === shot && previous.subject.id === subject.id;

  // 1. The followed driver on pit road, even though pit road takes them out of the rotation
  const followed = entries.find(entry => entry.id === pinned) ?? entries.find(entry => entry.commentary);
  if (followed?.onPitRoad) {
    const order = ordered(followed.session);
    const leader = leaderOf(order);
    return {
      subject: followed, shot: 'pit', order, reason: 'pit',
      since: held('pit', followed, 'pit') ? previous!.since : seconds,
      sequence: previous?.sequence ?? 0,
      leaderId: leader?.position === 1 ? leader.id : undefined,
      cueId: previous?.cueId,
      fixedProgress: previous?.fixedProgress,
      fixedSince: previous?.fixedSince,
    };
  }

  // 2. The moment the announcers are describing
  // A cue naming no car: the start is the followed driver's (else anyone's), a new leader the leader of their session
  const fallback = (kind: DirectorCue['kind']) =>
    kind === 'start' ? followed ?? entries[0] : kind === 'leader' ? leaderOf(ordered((followed ?? entries[0])?.session)) ?? null : null;
  // (a car that's named but not here, e.g. it left, means the cue is ignored)
  const cued = !cue ? null : cue.carId ? entries.find(entry => entry.id === cue.carId) ?? null : fallback(cue.kind);
  if (cue && cued && (!cued.unavailable || cued.onPitRoad)) {
    const order = ordered(cued.session);
    const leader = leaderOf(order);
    const rival = entries.find(entry => entry.id === cue.rivalId) ?? null;
    const shot = cueShot(cue.kind, cued, rival, length);
    return {
      subject: cued, shot, order, reason: 'cue', cueId: cue.id,
      since: previous?.cueId === cue.id && held(shot, cued, 'cue') ? previous!.since : seconds,
      sequence: previous?.sequence ?? 0,
      leaderId: leader?.position === 1 ? leader.id : undefined,
      rivalId: shot === 'battle' && rival ? rival.id : undefined,
      fixedProgress: previous?.fixedProgress,
      fixedSince: previous?.fixedSince,
    };
  }

  // 3. The rotation
  const available = entries.filter(entry => !entry.unavailable);
  if (!available.length) return null;
  const specific = available.find(entry => entry.id === pinned);
  const commentary = available.find(entry => entry.commentary);
  const last = available.find(entry => entry.id === previous?.subject.id);
  const session = (specific ?? commentary ?? last ?? available[0]).session;
  const order = ordered(session);
  const leader = leaderOf(order);
  const fromRotation = previous && previous.reason !== 'pit' && previous.reason !== 'cue' ? previous : null;
  const elapsed = fromRotation ? seconds - fromRotation.since : Infinity;
  const forced = specific ?? commentary;
  const leaderId = leader.position === 1 ? leader.id : undefined;
  const changedLead = previous?.leaderId && leaderId && leaderId !== previous.leaderId;
  if (fromRotation && last && last.session === session && elapsed >= 0 && elapsed < SHOT_SECONDS && (!forced || forced === last) &&
      (elapsed < 3 || !changedLead || forced)) {
    const rival = order.find(entry => entry.id === fromRotation.rivalId && !entry.unavailable);
    const lostBattle = fromRotation.shot === 'battle' && (!rival || separation(last, rival, length) >= 55);
    return { ...fromRotation, subject: last, order, shot: lostBattle ? 'chase' : fromRotation.shot, cueId: previous?.cueId };
  }
  const sequence = (previous?.sequence ?? -1) + 1;
  let subject = forced ?? leader;
  let rivalId: string | undefined;
  let shot: CameraKind = rotation[sequence % rotation.length];
  if (changedLead && !forced) shot = 'chase';
  else if (sequence % 2 === 1 && session) {
    let shortest = 55;
    for (const car of order) {
      if (car.unavailable || (forced && car !== forced)) continue;
      for (const other of order) {
        if (other === car || other.unavailable) continue;
        const distance = separation(car, other, length);
        if (distance < shortest) {
          shortest = distance;
          subject = car;
          rivalId = other.id;
          shot = 'battle';
        }
      }
    }
  }
  // One of the four broadcast cameras when it's their turn (not over a battle or a lead change, which come back round)
  let fixedProgress = previous?.fixedProgress;
  let fixedSince = previous?.fixedSince;
  if (shot !== 'battle' && !changedLead && fixedDue(previous, subject, seconds)) {
    shot = fixedCameraFor(subject, length);
    rivalId = undefined;
  }
  if ((FIXED_CAMERAS as readonly string[]).includes(shot)) {
    fixedProgress = progressOf(subject) ?? undefined;
    fixedSince = seconds;
  }
  return { subject, shot, order, since: seconds, sequence, leaderId, rivalId, reason: 'rotation', cueId: previous?.cueId, fixedProgress, fixedSince };
}
