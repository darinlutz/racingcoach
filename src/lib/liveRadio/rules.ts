// RacingCoach Live Radio's rules (docs/live-radio.md): who may connect and for how long, the month an allowance counts
// in, latency statistics and the session's communication profile. Pure, so the routes, the Live Radio tab and Node's
// tests (scripts/live-radio.test.mjs) share them.

import type { LiveRadioSettings, LiveRadioTier } from './settings.ts';

export type RadioRefusal = 'off' | 'aiFeaturesDisabled' | 'adminsOnly' | 'notInPlan' | 'allowanceUsed' | 'emailNotVerified';

export type RadioEntitlement =
  | {
      allowed: true;
      // Seconds left this month; null when unlimited
      remainingSeconds: number | null;
      // The longest this connection may run: the session maximum, or what's left of the allowance when that's less
      sessionSeconds: number;
      monthlySeconds: number | null;
    }
  | { allowed: false; reason: RadioRefusal; remainingSeconds: number | null; monthlySeconds: number | null };

// Whether the Live Racing page shows the Live Radio tab: rolled out to the account and AI features on. Whether it may
// connect (minutes, plan, email) is radioEntitlement's, answered with a reason when it tries.
// Shown to Admins, and with rollout everyone to members whose level has minutes (Silver and Gold by default); a level
// with none (Bronze) doesn't see the tab at all rather than a refusal
export function liveRadioVisible(
  user: { role: string; membershipLevel?: string | null },
  settings: Pick<LiveRadioSettings, 'rollout'> & Partial<Pick<LiveRadioSettings, 'monthlyMinutes'>>,
  aiFeaturesEnabled: boolean
): boolean {
  if (!aiFeaturesEnabled || settings.rollout === 'off') return false;
  if (user.role === 'Admin') return true;
  if (settings.rollout !== 'everyone') return false;
  return !settings.monthlyMinutes || settings.monthlyMinutes[radioTier(user.membershipLevel)] !== 0;
}

// Under this many seconds left a new connection isn't worth starting (the engineer's opening line alone is a few)
export const MIN_SESSION_SECONDS = 30;

export function radioTier(membershipLevel: string | null | undefined): LiveRadioTier {
  return membershipLevel === 'Gold' ? 'Gold' : membershipLevel === 'Silver' ? 'Silver' : 'Bronze';
}

export function radioEntitlement(
  user: { role: string; membershipLevel: string; emailVerified?: boolean },
  settings: LiveRadioSettings,
  aiFeaturesEnabled: boolean,
  usedSeconds: number
): RadioEntitlement {
  const admin = user.role === 'Admin';
  const tier = radioTier(user.membershipLevel);
  const minutes = admin ? null : settings.monthlyMinutes[tier];
  const monthlySeconds = minutes === null ? null : minutes * 60;
  const remainingSeconds = monthlySeconds === null ? null : Math.max(0, monthlySeconds - Math.max(0, usedSeconds));
  const refuse = (reason: RadioRefusal): RadioEntitlement => ({ allowed: false, reason, remainingSeconds, monthlySeconds });
  if (settings.rollout === 'off') return refuse('off');
  if (!aiFeaturesEnabled) return refuse('aiFeaturesDisabled');
  if (user.emailVerified === false) return refuse('emailNotVerified');
  if (settings.rollout === 'admins' && !admin) return refuse('adminsOnly');
  if (monthlySeconds === 0) return refuse('notInPlan');
  if (remainingSeconds !== null && remainingSeconds < MIN_SESSION_SECONDS) return refuse('allowanceUsed');
  const max = settings.maxSessionMinutes * 60;
  return { allowed: true, remainingSeconds, monthlySeconds, sessionSeconds: remainingSeconds === null ? max : Math.min(max, remainingSeconds) };
}

// The first instant of the calendar month (UTC) that `now` is in: allowances count from there
export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

// How long a session counts against the allowance: by the server's clock from its start to its last heartbeat (or its
// end), never more than the client claims plus a heartbeat's slack, and ElevenLabs' own duration when it's known
export const HEARTBEAT_SECONDS = 20;

export function billedSeconds(session: {
  startedAt: Date;
  lastSeenAt: Date;
  endedAt: Date | null;
  providerSeconds: number | null;
}): number {
  const end = session.endedAt ?? session.lastSeenAt;
  const byServer = Math.max(0, Math.round((end.getTime() - session.startedAt.getTime()) / 1000));
  return session.providerSeconds != null ? Math.max(byServer, Math.round(session.providerSeconds)) : byServer;
}

// A session whose browser stopped sending heartbeats is over: counted to its last heartbeat
export const STALE_SESSION_SECONDS = HEARTBEAT_SECONDS * 3;

// A client still open at ElevenLabs this long after its session ended here isn't just slow to hang up
const HANG_UP_SECONDS = 60;
// Its token has long expired by then, so a conversation ElevenLabs doesn't know never happened
const NEVER_CONNECTED_SECONDS = 60 * 60;

// What an ended session counts, from what ElevenLabs says of its conversation: its own duration once that's final; for
// one still running, the time so far, or the whole session it was allowed once it should long have hung up. Null when
// there's nothing to record yet
export function settledUsage(
  usage: { state: 'done' | 'running' | 'processing' | 'notFound'; seconds: number | null },
  session: { startedAt: Date; endedAt: Date; maxSeconds: number },
  now: Date
): { seconds: number | null; final: boolean } | null {
  const sinceEnd = (now.getTime() - session.endedAt.getTime()) / 1000;
  if (usage.state === 'done') return { seconds: usage.seconds, final: true };
  if (usage.state === 'notFound') return sinceEnd > NEVER_CONNECTED_SECONDS ? { seconds: null, final: true } : null;
  if (usage.state === 'processing') return null;
  const elapsed = Math.max(0, Math.round((now.getTime() - session.startedAt.getTime()) / 1000));
  return { seconds: sinceEnd > HANG_UP_SECONDS ? Math.max(elapsed, session.maxSeconds) : elapsed, final: false };
}

// Median, 95th and 99th percentile (nearest rank), mean, min and max of the samples; nulls with none
export type LatencyStats = { count: number; mean: number | null; median: number | null; p95: number | null; p99: number | null; min: number | null; max: number | null };

export function latencyStats(samples: readonly number[]): LatencyStats {
  const sorted = samples.filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  const count = sorted.length;
  if (!count) return { count, mean: null, median: null, p95: null, p99: null, min: null, max: null };
  const rank = (p: number) => sorted[Math.min(count - 1, Math.max(0, Math.ceil(p * count) - 1))];
  return {
    count,
    mean: Math.round(sorted.reduce((a, b) => a + b, 0) / count),
    median: rank(0.5),
    p95: rank(0.95),
    p99: rank(0.99),
    min: sorted[0],
    max: sorted[count - 1],
  };
}

// How the engineer talks, from iRacing's session type (docs/live-radio.md, Session-aware communication)
export const RADIO_PROFILES = ['practice', 'qualifying', 'race', 'garage', 'none'] as const;
export type RadioProfile = (typeof RADIO_PROFILES)[number];

export function radioProfile(snapshot: { sessionType?: string | null; onTrack?: boolean } | null): RadioProfile {
  if (!snapshot) return 'none';
  if (snapshot.onTrack === false) return 'garage';
  const type = (snapshot.sessionType ?? '').toLowerCase();
  if (type.includes('race')) return 'race';
  if (type.includes('qual')) return 'qualifying';
  return 'practice';
}

// What each profile tells the engineer about how to talk
export const PROFILE_GUIDANCE: Record<RadioProfile, string> = {
  race: 'Race: short, tactical, actionable calls, one or two sentences, the most important number first.',
  qualifying: 'Qualifying: concise pace and lap preparation; keep the driver focused on the lap.',
  practice: 'Practice: detailed performance coaching is welcome; explain why, compare to their best and their reference.',
  garage: 'Garage: the driver is out of the car; detailed vehicle engineering and debrief are welcome.',
  none: 'No live session: general motorsport and RacingCoach help; say there is no live telemetry when asked for it.',
};

// A short digest of what matters in the snapshot: the radio sends the agent new facts only when it changes
export function factsDigest(snapshot: {
  lap?: number | null;
  position?: number | null;
  onTrack?: boolean;
  onPitRoad?: boolean | null;
  flag?: string | null;
  fuelLaps?: number | null;
  sessionType?: string | null;
} | null): string {
  if (!snapshot) return 'none';
  return [
    snapshot.sessionType ?? '',
    snapshot.lap ?? '',
    snapshot.position ?? '',
    snapshot.onTrack ? 1 : 0,
    snapshot.onPitRoad ? 1 : 0,
    snapshot.flag ?? '',
    snapshot.fuelLaps != null ? Math.floor(snapshot.fuelLaps) : '',
  ].join('|');
}
