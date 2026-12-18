// How busy the driver is right now (docs/live-radio.md, Driver workload awareness), so the radio decision engine
// (radioEngine.ts) keeps non-critical messages for a straight. Worked out from the driver's last second of inputs the
// collector sends 20 times a second (brake, throttle, steering and its rate, speed), whether the car is in one of the
// track's focus areas (its corners), pit road, cars within a second (wheel to wheel) and a race start. When the inputs
// aren't there (an older collector, ACC without them, a stale update) the level is 'unknown', never a guess.
// Pure, no imports.

import type { WorkloadSensitivity } from './comms.ts';

export const WORKLOAD_LEVELS = ['low', 'moderate', 'high', 'critical'] as const;
export type WorkloadLevel = (typeof WORKLOAD_LEVELS)[number] | 'unknown';

// One of the collector's input samples: [SessionTime s, throttle 0-1, brake 0-1, steering rad (+ left), gear,
// speed m/s, delta to best s]; nulls where the simulator didn't give it
export type InputSample = [number, number | null, number | null, number | null, number | null, number | null, number | null];

export type WorkloadInput = {
  samples: readonly InputSample[];
  // The inputs' freshness: how long ago the newest sample reached the server (ms)
  ageMs: number | null;
  onTrack: boolean;
  onPitRoad: boolean | null;
  // Inside one of Track Data's focus areas (a corner), not between two; null without Track Data
  inCorner: boolean | null;
  // The road gap to the nearest car ahead or behind in a race (s); null when unknown
  nearestCarSeconds: number | null;
  // A race in its first lap
  raceStart: boolean;
};

export type Workload = { level: WorkloadLevel; reasons: string[] };

// Inputs older than this aren't the driver's workload now
const STALE_MS = 3_000;
// The last this much of the inputs is what counts (s of SessionTime)
const WINDOW_S = 1.0;

// Each sensitivity scales the thresholds: strict calls more moments busy
const SCALE: Record<WorkloadSensitivity, number> = { relaxed: 1.4, normal: 1, strict: 0.7 };

const RANK: Record<WorkloadLevel, number> = { unknown: -1, low: 0, moderate: 1, high: 2, critical: 3 };

export function classifyWorkload(input: WorkloadInput, sensitivity: WorkloadSensitivity = 'normal'): Workload {
  const reasons: string[] = [];
  let level: WorkloadLevel = 'low';
  const raise = (to: WorkloadLevel, why: string) => {
    reasons.push(why);
    if (RANK[to] > RANK[level]) level = to;
  };
  if (!input.onTrack) return { level: 'low', reasons: ['not on track'] };
  if (input.raceStart) raise('critical', 'race start');
  if (input.nearestCarSeconds !== null && input.nearestCarSeconds <= 0.5) raise('high', 'wheel to wheel');
  else if (input.nearestCarSeconds !== null && input.nearestCarSeconds <= 1.0) raise('moderate', 'car within a second');
  if (input.onPitRoad) raise('moderate', 'pit road');

  const fresh = input.ageMs !== null && input.ageMs <= STALE_MS && input.samples.length >= 3;
  if (!fresh) {
    // Without the inputs only what's known counts; nothing known that's busy is unknown, never low
    if (input.inCorner) raise('high', 'in a corner');
    return reasons.length ? { level, reasons: [...reasons, 'no live inputs'] } : { level: 'unknown', reasons: ['no live inputs'] };
  }

  const k = SCALE[sensitivity];
  const latest = input.samples[input.samples.length - 1][0];
  const window = input.samples.filter((s) => s[0] >= latest - WINDOW_S);
  const max = (i: 1 | 2 | 5, abs = false) =>
    window.reduce((m, s) => {
      const v = s[i];
      return v === null ? m : Math.max(m, abs ? Math.abs(v) : v);
    }, 0);
  const brake = max(2);
  const speed = max(5);
  const steer = window.reduce((m, s) => (s[3] === null ? m : Math.max(m, Math.abs(s[3]))), 0);
  let steerRate = 0;
  for (let i = 1; i < window.length; i++) {
    const a = window[i - 1];
    const b = window[i];
    const dt = b[0] - a[0];
    if (a[3] !== null && b[3] !== null && dt > 0) steerRate = Math.max(steerRate, Math.abs(b[3] - a[3]) / dt);
  }
  const throttle = window[window.length - 1][1];

  if (brake >= 0.5 * k && steer >= 0.15 * k) raise('critical', 'trail braking into a corner');
  else if (brake >= 0.5 * k) raise('high', 'heavy braking');
  else if (brake >= 0.15 * k) raise('moderate', 'braking');
  if (steerRate >= 3 / k) raise('critical', 'steering correction');
  if (steer >= 0.2 * k && speed >= 45) raise('high', 'high-speed corner');
  else if (steer >= 0.35 * k) raise('high', 'cornering');
  else if (steer >= 0.1 * k) raise('moderate', 'turning');
  if (input.inCorner) raise('moderate', 'in a corner');
  if (level === 'low' && throttle !== null && throttle >= 0.9 && steer < 0.1) reasons.push('straight');
  return { level, reasons };
}

// Whether a non-critical message may go now: low workload, or moderate for a message that can't wait. Unknown
// workload doesn't hold a message back (nothing says the driver is busy)
export function workloadAllows(level: WorkloadLevel, urgent: boolean): boolean {
  if (level === 'unknown' || level === 'low') return true;
  return level === 'moderate' && urgent;
}
