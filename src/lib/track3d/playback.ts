// 3D Track Analysis's playback (docs/track-3d-analysis.md, phase 4), pure: no Cesium, React or I/O, so Node tests it
// (scripts/track3d.test.mjs). One clock drives both cars; where each car is comes from its own lap's samples, never the
// other lap's sample index.
//
// The clock is seconds on the reference lap's timeline (the Target lap, or the Compare lap when the Target lap has no
// line). Two ways of putting the cars on it:
//   - Elapsed time ('time'): both laps run from their own first sample together, each at the clock's time into its own
//     lap, so the gap between the cars is the distance one lost to the other. A lap that ends first is held at its end.
//   - Track distance ('distance'): the clock's time gives the reference lap's lap position, and each car is put where
//     its own lap was at that lap position (its own LapDistPct, unwrapped, never the sample index or the distance it
//     drove, which differ between laps: a car on a wider line drives further to the same place). Pit lane positions
//     are iRacing's own lap positions there, so a car in the pit lane is beside the track at the same lap position. A
//     lap that doesn't cover the lap position (an incomplete lap, before it starts or after it ends) is held at its
//     nearest end and marked 'outside'.
//
// Heights, headings and positions come from the drawn line (the lap's own positions, or the labelled approximate line,
// calibrated for display), so the car sits exactly on what's drawn. The heading is the lap's own Yaw (lapHeadings)
// where the line is the lap's own, turned by the display calibration's rotation, else the direction of travel along the
// drawn line. Lap files have no Pitch or Roll: a car is pitched by the slope of its drawn line (its altitude, when it
// has one) and never rolled.

import { distanceMeters, type LapLine3D, type LapPoint3D } from './geometry.ts';

export type SyncMode = 'time' | 'distance';
export const SYNC_MODES: SyncMode[] = ['time', 'distance'];
export const PLAYBACK_SPEEDS = [0.25, 0.5, 1, 2, 4, 8] as const;
// One press of Step forward/back (s of the clock)
export const STEP_SECONDS = 0.1;

export type PlaybackLap = {
  // The drawn line (points carry the sample index and t, seconds into the lap)
  line: LapLine3D;
  // The lap's own samples: each sample's time (s) and unwrapped lap position, and speed (m/s)
  times: number[];
  pcts: number[];
  speeds: number[];
  // Compass bearing the car points at each sample (radians clockwise from north, lapHeadings), or null
  headings: number[] | null;
  // The display calibration's rotation (degrees clockwise), added to headings so the car lines up with its drawn line
  headingOffsetDeg: number;
};

// Where a car is at a moment of the clock: `t` and `pct` are its own lap's; heading in degrees clockwise from north;
// slope is the drawn line's rise over run there (0 without altitude); state says whether it's running, held at the end
// of its lap (elapsed time) or held because its lap doesn't reach this lap position (track distance)
export type CarState = 'running' | 'finished' | 'outside';
export type CarPose = {
  lat: number;
  lon: number;
  alt: number;
  heading: number;
  slope: number;
  t: number;
  pct: number;
  speed: number;
  state: CarState;
};

const last = <T,>(a: T[]) => a[a.length - 1];

// The lap's duration: its last sample's time
export const lapDuration = (lap: Pick<PlaybackLap, 'times'>) => (lap.times.length ? last(lap.times) : 0);

// A sample-indexed value at a time into the lap (times are evenly spaced, but searched so they needn't be)
function sampleIndexAt(times: number[], t: number): number {
  const n = times.length;
  if (n === 0) return 0;
  if (t <= times[0]) return 0;
  if (t >= times[n - 1]) return n - 1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo + (times[hi] > times[lo] ? (t - times[lo]) / (times[hi] - times[lo]) : 0);
}

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

function valueAt(values: number[], x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const a = values[i];
  const b = values[Math.min(values.length - 1, i + 1)];
  if (!Number.isFinite(a)) return b;
  if (!Number.isFinite(b)) return a;
  return lerp(a, b, f);
}

// The lap position the lap was at, a time into it
export function pctAtTime(lap: Pick<PlaybackLap, 'times' | 'pcts'>, t: number): number {
  if (lap.pcts.length === 0) return NaN;
  return valueAt(lap.pcts, sampleIndexAt(lap.times, t));
}

// The time into the lap it reached a lap position (unwrapped), or null when the lap doesn't cover it
export function timeAtPct(lap: Pick<PlaybackLap, 'times' | 'pcts'>, pct: number): number | null {
  const { pcts, times } = lap;
  const n = pcts.length;
  if (n === 0 || !Number.isFinite(pct)) return null;
  if (pct < pcts[0] || pct > pcts[n - 1]) return null;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pcts[mid] <= pct) lo = mid;
    else hi = mid;
  }
  const f = pcts[hi] > pcts[lo] ? (pct - pcts[lo]) / (pcts[hi] - pcts[lo]) : 0;
  return lerp(times[lo], times[hi], f);
}

// A lap position in [0, 1) put into the lap's own unwrapped range where it can be (a lap starting just before the line
// counts from a little below 0, and one going past it above 1)
export function unwrapInto(lap: Pick<PlaybackLap, 'pcts'>, pct: number): number {
  const p = ((pct % 1) + 1) % 1;
  const first = lap.pcts[0];
  const end = last(lap.pcts);
  for (const candidate of [p, p - 1, p + 1]) if (candidate >= first && candidate <= end) return candidate;
  return p;
}

// The clock's length: elapsed time runs until the longer lap ends, track distance until the reference lap does
export function clockDuration(mode: SyncMode, reference: PlaybackLap, other: PlaybackLap | null): number {
  const ref = lapDuration(reference);
  return mode === 'time' && other ? Math.max(ref, lapDuration(other)) : ref;
}

// Each car's own time into its lap at a moment of the clock (and its state)
export function lapTimeAt(mode: SyncMode, clock: number, reference: PlaybackLap, lap: PlaybackLap): { t: number; state: CarState } {
  const end = lapDuration(lap);
  if (mode === 'time' || lap === reference) {
    return { t: Math.min(Math.max(clock, 0), end), state: clock > end ? 'finished' : 'running' };
  }
  const pct = pctAtTime(reference, clock);
  const t = timeAtPct(lap, pct);
  if (t !== null) return { t, state: 'running' };
  // Not on this lap: held at the end nearer the lap position
  return { t: pct < lap.pcts[0] ? 0 : end, state: 'outside' };
}

// The drawn point at a time into the lap, interpolated between the line's points (which carry t)
function linePointAt(points: LapPoint3D[], t: number): { a: LapPoint3D; b: LapPoint3D; f: number; i: number } {
  const n = points.length;
  if (t <= points[0].t) return { a: points[0], b: points[Math.min(1, n - 1)], f: 0, i: 0 };
  if (t >= points[n - 1].t) return { a: points[Math.max(0, n - 2)], b: points[n - 1], f: 1, i: Math.max(0, n - 2) };
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const span = points[hi].t - points[lo].t;
  return { a: points[lo], b: points[hi], f: span > 0 ? (t - points[lo].t) / span : 0, i: lo };
}

const toRad = Math.PI / 180;

function bearingDeg(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const y = Math.sin((b.lon - a.lon) * toRad) * Math.cos(b.lat * toRad);
  const x = Math.cos(a.lat * toRad) * Math.sin(b.lat * toRad) - Math.sin(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.cos((b.lon - a.lon) * toRad);
  return normalizeHeading(Math.atan2(y, x) / toRad);
}

export const normalizeHeading = (deg: number) => ((deg % 360) + 360) % 360;

// The two drawn points about `span` meters either side of point i (for the direction of travel and the slope)
function around(points: LapPoint3D[], i: number, span: number): [LapPoint3D, LapPoint3D] {
  let back = i;
  let ahead = Math.min(points.length - 1, i + 1);
  let d = 0;
  while (back > 0 && d < span) {
    d += distanceMeters(points[back - 1], points[back]);
    back--;
  }
  d = 0;
  while (ahead < points.length - 1 && d < span) {
    d += distanceMeters(points[ahead], points[ahead + 1]);
    ahead++;
  }
  return [points[back], points[ahead]];
}

// Where a lap's car is drawn a time into its lap
export function poseAt(lap: PlaybackLap, t: number, state: CarState = 'running'): CarPose | null {
  const points = lap.line.points;
  if (points.length < 2) return null;
  const { a, b, f, i } = linePointAt(points, t);
  const lat = lerp(a.lat, b.lat, f);
  const lon = lerp(a.lon, b.lon, f);
  const alt = Number.isFinite(a.alt) && Number.isFinite(b.alt) ? lerp(a.alt, b.alt, f) : Number.isFinite(a.alt) ? a.alt : b.alt;
  const x = sampleIndexAt(lap.times, t);
  const [behind, ahead] = around(points, f < 0.5 ? i : Math.min(points.length - 1, i + 1), 4);
  // The lap's own heading where it has one (a slide shows as the nose off the line), else the direction of travel
  let heading = bearingDeg(behind, ahead);
  if (lap.headings && !lap.line.approximate) {
    const k = Math.floor(x);
    const h0 = lap.headings[k];
    const h1 = lap.headings[Math.min(lap.headings.length - 1, k + 1)];
    if (Number.isFinite(h0) && Number.isFinite(h1)) {
      // Interpolated the short way round
      const d = Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0));
      heading = normalizeHeading((h0 + d * (x - k)) / toRad + lap.headingOffsetDeg);
    }
  }
  const run = distanceMeters(behind, ahead);
  const slope = lap.line.hasAltitude && run > 0.5 && Number.isFinite(behind.alt) && Number.isFinite(ahead.alt) ? (ahead.alt - behind.alt) / run : 0;
  return {
    lat,
    lon,
    alt,
    heading,
    slope: Math.max(-0.5, Math.min(0.5, slope)),
    t,
    pct: pctAtTime(lap, t),
    speed: lap.speeds.length ? valueAt(lap.speeds, x) : NaN,
    state,
  };
}

// The drawn path a car covered in the last `seconds` before t (its trail), oldest first, ending where the car is
export function trailPoints(lap: PlaybackLap, t: number, seconds: number): { lat: number; lon: number; alt: number }[] {
  const from = Math.max(0, t - seconds);
  if (t <= from) return [];
  const pts = lap.line.points.filter((p) => p.t > from && p.t < t).map((p) => ({ lat: p.lat, lon: p.lon, alt: p.alt }));
  const start = poseAt(lap, from);
  const end = poseAt(lap, t);
  if (!start || !end) return pts;
  return [{ lat: start.lat, lon: start.lon, alt: start.alt }, ...pts, { lat: end.lat, lon: end.lon, alt: end.alt }];
}

// A moment's two cars
export function carsAt(mode: SyncMode, clock: number, reference: PlaybackLap, other: PlaybackLap | null) {
  const own = lapTimeAt(mode, clock, reference, reference);
  const ref = poseAt(reference, own.t, own.state);
  if (!other) return { reference: ref, other: null };
  const o = lapTimeAt(mode, clock, reference, other);
  return { reference: ref, other: poseAt(other, o.t, o.state) };
}

// The clock moved on by dt seconds of real time at a playback speed, inside [from, to]: at the end it loops back to
// `from` when looping, else stops there (`ended`)
export function advance(clock: number, dt: number, speed: number, range: { from: number; to: number }, loop: boolean): { clock: number; ended: boolean } {
  const next = clock + Math.max(0, dt) * speed;
  if (next < range.to) return { clock: Math.max(range.from, next), ended: false };
  if (loop && range.to > range.from) return { clock: range.from + ((next - range.from) % (range.to - range.from)), ended: false };
  return { clock: range.to, ended: true };
}

// A focus area as a stretch of the clock: from when the reference lap reached its start to when it reached its end. An
// area over the start/finish line (end before start) runs from its start to the end of the lap. Null when the
// reference lap doesn't cover the start
export type ClockArea = { name: string; start: number; end: number };
export function areaClock(reference: PlaybackLap, area: { name: string; start: number; end: number }): ClockArea | null {
  const start = timeAtPct(reference, unwrapInto(reference, area.start));
  if (start === null) return null;
  const wraps = area.end < area.start;
  const endT = wraps ? lapDuration(reference) : timeAtPct(reference, unwrapInto(reference, area.end));
  const end = endT === null || endT <= start ? lapDuration(reference) : endT;
  return { name: area.name, start, end };
}

// The corners in lap order on the clock
export function cornerClocks(reference: PlaybackLap, areas: { name: string; start: number; end: number }[]): ClockArea[] {
  return areas
    .map((a) => areaClock(reference, a))
    .filter((a): a is ClockArea => a !== null)
    .sort((a, b) => a.start - b.start);
}

// Previous / next corner from a moment: next is the first starting after it; previous the last starting more than
// half a second before it (so pressing it at a corner's start goes to the one before)
export function nextCorner(corners: ClockArea[], clock: number): ClockArea | null {
  return corners.find((c) => c.start > clock + 0.05) ?? null;
}
export function previousCorner(corners: ClockArea[], clock: number): ClockArea | null {
  let found: ClockArea | null = null;
  for (const c of corners) if (c.start < clock - 0.5) found = c;
  return found;
}
// The corner the clock is in, else the next one ahead (Corner Focus and Trackside cameras)
export function cornerAt(corners: ClockArea[], clock: number): ClockArea | null {
  return corners.find((c) => clock >= c.start && clock <= c.end) ?? nextCorner(corners, clock) ?? corners[0] ?? null;
}

// How far apart the cars are: in track distance mode the time between them at this lap position (other minus
// reference, s: positive is behind); in elapsed time the lap distance between them (m: positive is ahead)
export function gapBetween(mode: SyncMode, reference: CarPose | null, other: CarPose | null, lapLengthM: number): number | null {
  if (!reference || !other || reference.state === 'outside' || other.state === 'outside') return null;
  if (mode === 'distance') return other.t - reference.t;
  if (!(lapLengthM > 0) || !Number.isFinite(reference.pct) || !Number.isFinite(other.pct)) return null;
  return (other.pct - reference.pct) * lapLengthM;
}
