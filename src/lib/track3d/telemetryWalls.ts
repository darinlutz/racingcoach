// 3D Track Analysis's telemetry walls and line comparison (docs/track-3d-analysis.md, phase 3), pure: no Cesium, React
// or I/O, so Node tests it (scripts/track3d.test.mjs). A wall stands on a lap's drawn line, one value per drawn point,
// each the lap's own recorded sample at that point (LapPoint3D.index), so a wall shows what was recorded, never an
// interpolation between laps. Nothing here is invented: a mode whose channel neither lap has is unavailable, with the
// reason, and a lap without it gets no wall. Both laps share one scale per mode, so their walls compare.

import { areaTrace, lapSideslips, type LapSamples } from '../lapData.ts';
import { detectLapEvents } from '../lapEvents.ts';
import { carBalance, tireSlipAngles } from '../lapChannels.ts';
import { distanceMeters, type LapLine3D, type LapPoint3D } from './geometry.ts';

export const WALL_MODES = [
  'pedals',
  'throttle',
  'brake',
  'speed',
  'delta',
  'steering',
  'gear',
  'rpm',
  'abs',
  'tc',
  'frontSlip',
  'rearSlip',
  'balance',
  'longG',
  'latG',
  'elevation',
] as const;
export type WallMode = (typeof WALL_MODES)[number];

// Why a mode can't be drawn for these laps (dictionary keys under track3d.walls.unavailable)
export type Unavailable = 'noChannel' | 'noTcChannel' | 'noAltitude' | 'noHandling' | 'oneLap';

export const STANDARD_GRAVITY = 9.80665;
const DEG = 180 / Math.PI;

// Every channel a wall can show, per lap sample, in display-neutral units, or null when the lap file doesn't have it:
// pedals 0-1, speed m/s, steering degrees (right positive, like Lap Compare's steering chart), RPM, gear, ABS 0/1,
// slip angles and balance degrees (estimated for a typical GT3, lapChannels.ts; balance understeer positive), G
// (longitudinal: positive accelerating; lateral: positive to the left, as the lap files record it), altitude m and
// gradient % (from the lap's own Alt and positions). times is seconds into the lap at each sample.
export type LapChannels3D = {
  times: number[];
  pcts: number[];
  throttle: number[];
  brake: number[];
  speed: number[];
  steering: number[] | null;
  gear: number[] | null;
  rpm: number[] | null;
  abs: number[] | null;
  frontSlip: number[] | null;
  rearSlip: number[] | null;
  balance: number[] | null;
  longG: number[] | null;
  latG: number[] | null;
  altitude: number[] | null;
  gradient: number[] | null;
};

// Present when at least half the lap's samples have a value (a column that's there but empty isn't a channel)
function present(values: number[] | null | undefined): number[] | null {
  if (!values || values.length === 0) return null;
  let n = 0;
  for (const v of values) if (Number.isFinite(v)) n++;
  return n >= values.length / 2 ? values : null;
}

// Gradient (%) at each sample: rise over run across GRADIENT_SPAN_M either side, from the lap's own Alt and positions
const GRADIENT_SPAN_M = 15;

export function gradients(lats: number[], lons: number[], alts: number[]): number[] | null {
  const n = alts.length;
  if (!present(alts)) return null;
  // Distance along the lap at each sample (NaN where it has no position)
  const along: number[] = new Array(n).fill(NaN);
  let total = 0;
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(lats[i]) || !Number.isFinite(lons[i]) || (lats[i] === 0 && lons[i] === 0)) continue;
    if (last >= 0) total += distanceMeters({ lat: lats[last], lon: lons[last] }, { lat: lats[i], lon: lons[i] });
    along[i] = total;
    last = i;
  }
  const out: number[] = new Array(n).fill(NaN);
  let a = 0;
  let b = 0;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(along[i]) || !Number.isFinite(alts[i])) continue;
    while (a < i && (!Number.isFinite(along[a]) || along[i] - along[a] > GRADIENT_SPAN_M)) a++;
    if (b < i) b = i;
    while (b + 1 < n && (!Number.isFinite(along[b + 1]) || along[b + 1] - along[i] <= GRADIENT_SPAN_M)) b++;
    // The ends of the window that have a position and an altitude
    let lo = a;
    while (lo < i && !(Number.isFinite(along[lo]) && Number.isFinite(alts[lo]))) lo++;
    let hi = b;
    while (hi > i && !(Number.isFinite(along[hi]) && Number.isFinite(alts[hi]))) hi--;
    const run = along[hi] - along[lo];
    if (run >= GRADIENT_SPAN_M) out[i] = ((alts[hi] - alts[lo]) / run) * 100;
  }
  return present(out);
}

export function lapChannels3D(samples: LapSamples, lapSeconds: number): LapChannels3D {
  const n = samples.pcts.length;
  const sampleSeconds = Number.isFinite(lapSeconds) && lapSeconds > 0 && n > 0 ? lapSeconds / n : 1 / 60;
  const steering = present(samples.steerings)?.map((radians) => -radians * DEG) ?? null;
  // Slip angles and balance need the yaw rate and a sideslip (VelocityX/VelocityY, or Yaw against the positions)
  let frontSlip: number[] | null = null;
  let rearSlip: number[] | null = null;
  let balance: number[] | null = null;
  if (present(samples.steerings) && present(samples.yawRates)) {
    const sideslips = lapSideslips(samples);
    if (present(sideslips)) {
      const trace = { steerings: samples.steerings, speeds: samples.speeds, handling: { yawRates: samples.yawRates, sideslips, rearWheelSlips: [] } };
      const slips = tireSlipAngles(trace);
      // Right positive, like the steering
      frontSlip = present(slips.front.map((v) => -v));
      rearSlip = present(slips.rear.map((v) => -v));
      balance = present(carBalance(trace));
    }
  }
  const altitude = present(samples.alts);
  return {
    times: Array.from({ length: n }, (_, i) => i * sampleSeconds),
    pcts: samples.pcts,
    throttle: samples.throttles,
    brake: samples.brakes,
    speed: samples.speeds,
    steering,
    gear: present(samples.gears),
    rpm: present(samples.rpms),
    abs: present(samples.absActive),
    frontSlip,
    rearSlip,
    balance,
    longG: present(samples.longAccels)?.map((a) => a / STANDARD_GRAVITY) ?? null,
    latG: present(samples.latAccels)?.map((a) => a / STANDARD_GRAVITY) ?? null,
    altitude,
    gradient: altitude ? gradients(samples.lats, samples.lons, samples.alts) : null,
  };
}

// Seconds into the lap where it reaches `pct`, interpolated between samples (pcts rise through the lap)
export function timeAt(ch: Pick<LapChannels3D, 'pcts' | 'times'>, pct: number): number {
  const { pcts, times } = ch;
  const n = pcts.length;
  if (n === 0) return NaN;
  if (pct <= pcts[0]) return times[0];
  if (pct >= pcts[n - 1]) return times[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pcts[mid] <= pct) lo = mid;
    else hi = mid;
  }
  const f = pcts[hi] > pcts[lo] ? (pct - pcts[lo]) / (pcts[hi] - pcts[lo]) : 0;
  return times[lo] + (times[hi] - times[lo]) * f;
}

// Compare minus Target (s) at each of the Compare lap's samples: positive is behind, so time lost. Lap positions
// are matched (never sample indices), like Lap Compare's charts
export function timeDeltas(compare: LapChannels3D, target: LapChannels3D): number[] {
  return compare.pcts.map((pct, i) => compare.times[i] - timeAt(target, pct));
}

// Centered moving average over `window` samples either side, NaN skipped (and kept NaN where there's no value)
export function smooth(values: number[], window: number): number[] {
  const w = Math.max(0, Math.round(window));
  if (w === 0) return values;
  const n = values.length;
  const out = new Array<number>(n);
  let sum = 0;
  let count = 0;
  let lo = 0;
  let hi = -1;
  for (let i = 0; i < n; i++) {
    while (hi < Math.min(n - 1, i + w)) {
      hi++;
      if (Number.isFinite(values[hi])) {
        sum += values[hi];
        count++;
      }
    }
    while (lo < i - w) {
      if (Number.isFinite(values[lo])) {
        sum -= values[lo];
        count--;
      }
      lo++;
    }
    out[i] = Number.isFinite(values[i]) && count > 0 ? sum / count : NaN;
  }
  return out;
}

// A mode's availability for the laps shown: unavailable when no shown lap has the channel, with the reason
export function modeAvailability(mode: WallMode, laps: { target: LapChannels3D | null; compare: LapChannels3D | null }): Unavailable | null {
  const shown = [laps.target, laps.compare].filter((l): l is LapChannels3D => l !== null);
  const any = (pick: (l: LapChannels3D) => unknown) => shown.some((l) => pick(l) !== null);
  switch (mode) {
    case 'pedals':
    case 'throttle':
    case 'brake':
    case 'speed':
      return shown.length > 0 ? null : 'noChannel';
    case 'delta':
      return laps.target && laps.compare ? null : 'oneLap';
    case 'tc':
      // No simulator's lap files have traction control activity (docs/track-3d-analysis.md's telemetry table)
      return 'noTcChannel';
    case 'steering':
      return any((l) => l.steering) ? null : 'noChannel';
    case 'gear':
      return any((l) => l.gear) ? null : 'noChannel';
    case 'rpm':
      return any((l) => l.rpm) ? null : 'noChannel';
    case 'abs':
      return any((l) => l.abs) ? null : 'noChannel';
    case 'frontSlip':
      return any((l) => l.frontSlip) ? null : 'noHandling';
    case 'rearSlip':
      return any((l) => l.rearSlip) ? null : 'noHandling';
    case 'balance':
      return any((l) => l.balance) ? null : 'noHandling';
    case 'longG':
      return any((l) => l.longG) ? null : 'noChannel';
    case 'latG':
      return any((l) => l.latG) ? null : 'noChannel';
    case 'elevation':
      return any((l) => l.altitude) ? null : 'noAltitude';
  }
}

// Colors. Pedals are the site's (green throttle, red brake); signed channels get one color each way; gradients go
// cool to hot. Each wall point gets one of a fixed set of colors, so the viewer draws one piece per run of a color
export const WALL_COLORS = {
  throttle: '#22c55e',
  brake: '#ef4444',
  gain: '#22c55e',
  loss: '#ef4444',
  left: '#a78bfa',
  right: '#f59e0b',
  abs: '#fbbf24',
  understeer: '#60a5fa',
  oversteer: '#f87171',
  accelerating: '#22c55e',
  braking: '#ef4444',
  climb: '#f97316',
  descent: '#38bdf8',
} as const;
// Cool to hot, for speed, RPM, slip angles
export const GRADIENT = ['#1d4ed8', '#2563eb', '#0ea5e9', '#14b8a6', '#22c55e', '#84cc16', '#eab308', '#f97316', '#ef4444', '#dc2626'];
// One per gear (neutral and reverse grey)
export const GEAR_COLORS = ['#64748b', '#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899'];

export const gradientColor = (share: number) => GRADIENT[Math.min(GRADIENT.length - 1, Math.max(0, Math.floor(share * GRADIENT.length)))];
export const gearColor = (gear: number) => (Number.isFinite(gear) && gear >= 1 ? GEAR_COLORS[Math.min(GEAR_COLORS.length - 1, Math.round(gear))] : GEAR_COLORS[0]);

// Color intensity: moves a color away from (k > 1) or towards (k < 1) its own grey, clamped
export function intensify(hex: string, k: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m || !Number.isFinite(k) || k === 1) return hex;
  const n = parseInt(m[1], 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const grey = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  const out = rgb.map((c) => Math.round(Math.min(255, Math.max(0, grey + (c - grey) * k))));
  return `#${out.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

// One lap's wall: for each drawn point its height as a share of the wall's full height (0-1; 0 draws nothing) and
// its color. `second` is the throttle wall in pedals mode (drawn on the same line, behind the brake one)
export type WallShape = { heights: number[]; colors: string[] };

// The values a mode shows at a lap's samples, smoothed (discrete channels never are)
export type WallInputs = { channels: LapChannels3D; deltas?: number[] | null };

// A mode's shared scale across both laps (so their walls compare): the largest magnitude, or a [min, max] range
export type WallScale = { min: number; max: number };

const finite = (values: (number[] | null | undefined)[]) => values.flatMap((v) => (v ? v.filter(Number.isFinite) : []));

function rangeOf(values: number[]): WallScale | null {
  if (values.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}

// A high percentile rather than the largest, so one spike (a kerb strike, a missing sample's jump) doesn't flatten
// every other part of the wall
function magnitudeOf(values: number[], share = 0.99): number {
  if (values.length === 0) return 0;
  const abs = values.map(Math.abs).sort((a, b) => a - b);
  return abs[Math.min(abs.length - 1, Math.floor(abs.length * share))];
}

// Rate of time gained or lost (s per 100 m along the lap) from the deltas, over a short stretch so a single sample's
// jitter doesn't color the wall
const DELTA_SPAN_SAMPLES = 30;
export function deltaRates(deltas: number[], pcts: number[], lapLengthM: number): number[] {
  const n = deltas.length;
  return deltas.map((_, i) => {
    const a = Math.max(0, i - DELTA_SPAN_SAMPLES);
    const b = Math.min(n - 1, i + DELTA_SPAN_SAMPLES);
    const meters = (pcts[b] - pcts[a]) * lapLengthM;
    return meters > 1 ? ((deltas[b] - deltas[a]) / meters) * 100 : NaN;
  });
}

// The per-sample value each mode's wall is drawn from (before scaling), or null when this lap has none
export function modeValues(mode: WallMode, inputs: WallInputs, smoothing: number, lapLengthM: number): { values: number[]; second?: number[] } | null {
  const ch = inputs.channels;
  const s = (v: number[] | null) => (v ? smooth(v, smoothing) : null);
  switch (mode) {
    case 'pedals':
      return { values: s(ch.brake)!, second: s(ch.throttle)! };
    case 'throttle':
      return { values: s(ch.throttle)! };
    case 'brake':
      return { values: s(ch.brake)! };
    case 'speed':
      return { values: s(ch.speed)! };
    case 'delta':
      return inputs.deltas ? { values: s(deltaRates(inputs.deltas, ch.pcts, lapLengthM))! } : null;
    case 'steering':
      return ch.steering ? { values: s(ch.steering)! } : null;
    case 'gear':
      return ch.gear ? { values: ch.gear } : null;
    case 'rpm':
      return ch.rpm ? { values: s(ch.rpm)! } : null;
    case 'abs':
      return ch.abs ? { values: ch.abs } : null;
    case 'tc':
      return null;
    case 'frontSlip':
      return ch.frontSlip ? { values: s(ch.frontSlip)! } : null;
    case 'rearSlip':
      return ch.rearSlip ? { values: s(ch.rearSlip)! } : null;
    case 'balance':
      return ch.balance ? { values: s(ch.balance)! } : null;
    case 'longG':
      return ch.longG ? { values: s(ch.longG)! } : null;
    case 'latG':
      return ch.latG ? { values: s(ch.latG)! } : null;
    case 'elevation':
      return ch.altitude ? { values: ch.altitude, second: ch.gradient ? s(ch.gradient)! : undefined } : null;
  }
}

// The scale both laps share for a mode, from both laps' values
export function sharedScale(mode: WallMode, laps: ({ values: number[]; second?: number[] } | null)[]): WallScale | null {
  const all = finite(laps.map((l) => l?.values));
  if (all.length === 0) return null;
  switch (mode) {
    case 'pedals':
    case 'throttle':
    case 'brake':
    case 'abs':
      return { min: 0, max: 1 };
    case 'gear':
      return rangeOf(all);
    case 'speed':
    case 'rpm':
    case 'elevation': {
      const r = rangeOf(all)!;
      return r.max > r.min ? r : { min: r.min - 1, max: r.max };
    }
    default: {
      // Signed or magnitude channels: 0 to the largest magnitude either way. The time delta's rate has a few sharp
      // spikes (a lap's ends, a moment off line), so it's scaled to the 90th percentile and higher values stand full
      // height
      const m = magnitudeOf(all, mode === 'delta' ? 0.9 : 0.99);
      return { min: 0, max: m > 0 ? m : 1 };
    }
  }
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

// The color a value gets in a mode (before intensity), and its height share
export function wallPoint(mode: WallMode, v: number, scale: WallScale, second?: number): { h: number; c: string } {
  if (!Number.isFinite(v)) return { h: 0, c: GRADIENT[0] };
  const share = (x: number) => clamp01((x - scale.min) / (scale.max - scale.min || 1));
  const mag = (x: number) => clamp01(Math.abs(x) / (scale.max || 1));
  switch (mode) {
    case 'pedals':
    case 'brake':
      return { h: clamp01(v), c: WALL_COLORS.brake };
    case 'throttle':
      return { h: clamp01(v), c: WALL_COLORS.throttle };
    case 'speed':
    case 'rpm':
      return { h: share(v), c: gradientColor(share(v)) };
    case 'delta':
      return { h: mag(v), c: v <= 0 ? WALL_COLORS.gain : WALL_COLORS.loss };
    case 'steering':
    case 'latG':
      // Steering right positive; lateral G as recorded, positive to the left
      return { h: mag(v), c: (mode === 'steering' ? v >= 0 : v < 0) ? WALL_COLORS.right : WALL_COLORS.left };
    case 'gear':
      // A band of one height along the line, colored by gear
      return { h: 0.25, c: gearColor(v) };
    case 'abs':
      return { h: v >= 0.5 ? 1 : 0, c: WALL_COLORS.abs };
    case 'tc':
      return { h: 0, c: GRADIENT[0] };
    case 'frontSlip':
    case 'rearSlip':
      return { h: mag(v), c: gradientColor(mag(v)) };
    case 'balance':
      return { h: mag(v), c: v >= 0 ? WALL_COLORS.understeer : WALL_COLORS.oversteer };
    case 'longG':
      return { h: mag(v), c: v >= 0 ? WALL_COLORS.accelerating : WALL_COLORS.braking };
    case 'elevation': {
      // Height: how high above the lowest point; color: the gradient there (flat grey, climbs orange, descents blue)
      const g = second ?? NaN;
      const c = !Number.isFinite(g) || Math.abs(g) < 1 ? '#a3a3a3' : g > 0 ? WALL_COLORS.climb : WALL_COLORS.descent;
      return { h: Math.max(0.02, share(v)), c };
    }
  }
}

// A lap's wall on its drawn points (each the lap's own sample at that point). Pedals mode gives the brake wall
// and, as `second`, the throttle wall
export function wallShape(
  mode: WallMode,
  points: LapPoint3D[],
  values: { values: number[]; second?: number[] },
  scale: WallScale,
  intensity = 1
): { main: WallShape; second?: WallShape } {
  const make = (pick: (p: LapPoint3D) => { h: number; c: string }): WallShape => {
    const heights: number[] = [];
    const colors: string[] = [];
    for (const p of points) {
      const { h, c } = pick(p);
      heights.push(h);
      colors.push(intensify(c, intensity));
    }
    return { heights, colors };
  };
  const at = (arr: number[] | undefined, p: LapPoint3D) => (arr ? arr[p.index] : NaN);
  if (mode === 'pedals') {
    return {
      main: make((p) => wallPoint('brake', at(values.values, p), scale)),
      second: make((p) => wallPoint('throttle', at(values.second, p), scale)),
    };
  }
  return { main: make((p) => wallPoint(mode, at(values.values, p), scale, at(values.second, p))) };
}

// Runs of consecutive drawn segments with one color and some height, for drawing: [from, to] point indices (to
// inclusive, so a run of k segments has k + 1 points)
export function wallRuns(shape: WallShape, minShare = 0.002): { from: number; to: number; color: string }[] {
  const runs: { from: number; to: number; color: string }[] = [];
  const n = shape.heights.length;
  for (let i = 0; i < n - 1; i++) {
    const visible = shape.heights[i] > minShare || shape.heights[i + 1] > minShare;
    if (!visible) continue;
    const color = shape.colors[i];
    const last = runs[runs.length - 1];
    if (last && last.to === i && last.color === color) last.to = i + 1;
    else runs.push({ from: i, to: i + 1, color });
  }
  return runs;
}

// Signed distance (m) of a point from a line, left of its direction of travel positive, using only the stretch of
// the line within `window` of the point's lap position (so a line passing nearby elsewhere on the lap isn't picked);
// null when that stretch is empty
export function lateralOffset(line: LapLine3D, point: { lat: number; lon: number; pct: number }, window = 0.03): number | null {
  const pts = line.points;
  let best: { d: number; signed: number } | null = null;
  const toRad = Math.PI / 180;
  const kx = 111320 * Math.cos(point.lat * toRad);
  const ky = 110574;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (Math.abs(a.pct - point.pct) > window && Math.abs(b.pct - point.pct) > window) continue;
    // Local meters about the point
    const ax = (a.lon - point.lon) * kx;
    const ay = (a.lat - point.lat) * ky;
    const bx = (b.lon - point.lon) * kx;
    const by = (b.lat - point.lat) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const t = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2));
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    const d = Math.hypot(cx, cy);
    if (!best || d < best.d) {
      // The point is at the origin: left of travel when (b - a) × (p - a) > 0
      const cross = dx * -ay - dy * -ax;
      best = { d, signed: cross >= 0 ? d : -d };
    }
  }
  return best ? best.signed : null;
}

// The drawn point of a line nearest a lap position (for markers at the same place on both laps)
export function pointAtPct(line: LapLine3D, pct: number): LapPoint3D | null {
  const pts = line.points;
  if (pts.length === 0) return null;
  let lo = 0;
  let hi = pts.length - 1;
  if (pct <= pts[0].pct) return pts[0];
  if (pct >= pts[hi].pct) return pts[hi];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].pct <= pct) lo = mid;
    else hi = mid;
  }
  return pct - pts[lo].pct <= pts[hi].pct - pct ? pts[lo] : pts[hi];
}

// A lap position in a focus area's terms: areas over the start/finish line end before they start, and lap files'
// positions are unwrapped past 1
export function inArea(pct: number, start: number, end: number): boolean {
  const p = ((pct % 1) + 1) % 1;
  return end >= start ? p >= start && p <= end : p >= start || p <= end;
}

// Each focus area's measured events on a lap (Lap Compare's own, lapEvents.ts): the brakepoint, turn-in, apex and
// throttle pickup, as lap positions, for the reference point markers. An event the lap doesn't have is left out
export type ReferenceKind = 'brakePoint' | 'turnIn' | 'apex' | 'throttlePickup';
export type ReferencePoint = { area: string; kind: ReferenceKind; pct: number };

export function referencePoints(samples: LapSamples, lapSeconds: number, areas: { name: string; start: number; end: number }[]): ReferencePoint[] {
  const out: ReferencePoint[] = [];
  for (const area of areas) {
    const trace = areaTrace(samples, lapSeconds, area.start, area.end);
    if (!trace) continue;
    const e = detectLapEvents(trace);
    const add = (kind: ReferenceKind, pct: number | null | undefined) => {
      if (pct !== null && pct !== undefined && Number.isFinite(pct)) out.push({ area: area.name, kind, pct: ((pct % 1) + 1) % 1 });
    };
    add('brakePoint', e.brakePoint);
    add('turnIn', e.turnIn);
    add('apex', e.apex?.pct);
    add('throttlePickup', e.throttlePickup);
  }
  return out;
}
