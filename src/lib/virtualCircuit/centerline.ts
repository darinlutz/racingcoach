// The 3D Virtual Circuit's track line (docs/virtual-circuit.md): the outline from Track Data (500 [lat, lon] points,
// point i at LapDistPct i / 500, with each point's altitude) as a smooth closed curve in meters, which both the road
// and the cars are placed on, so a car at a LapDistPct always sits on the road drawn there. Pure, no React or
// three.js; scripts/virtual-circuit.test.mjs runs it with node.
//
// Coordinates: meters east (x), north (y) and up (z) of the outline's middle (the same local origin and
// equirectangular projection as the Live Racing 3D map, liveMap3d.ts' toLocal), heights above the outline's lowest
// point. A local origin keeps every number small, so float32 on the GPU stays precise to millimeters.
//
// The outline is a driven line (one clean lap's positions, averaged per step), not a surveyed centerline: the road
// is built around it, as wide as the configuration says. A track whose configuration gives real edges later can
// replace it without changing anything that uses this module.

import { outlineGeometry, toLocal, type LatLon } from '../liveMap3d.ts';
import type { BankPoint, WidthPoint } from './types.ts';
import { jumpsRiseAt, type JumpDef } from './rallycross.ts';

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export type TrackSample = {
  pct: number; // share of the lap
  s: number; // meters from the start/finish line along the curve
  position: Vec3; // east, north, up
  tangent: Vec2; // unit, direction of travel
  left: Vec2; // unit, to the left of travel
  curvature: number; // 1/m, + turning left
  grade: number; // rise over run
  width: number; // m
  bank: number; // radians, + left side up
};

export type TrackLine = {
  origin: LatLon;
  baseAltitude: number; // m above sea level of height 0
  hasAltitudes: boolean;
  length: number; // m
  clockwise: boolean;
  samples: TrackSample[]; // evenly spaced round the lap, the first at pct 0, not repeated at the end
  // Local control points (east, north) and heights, point i at pct i / count
  points: Vec2[];
  heights: number[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number; minZ: number; maxZ: number };
};

const wrap = (pct: number) => ((pct % 1) + 1) % 1;

// Catmull-Rom (uniform) through p0..p3 at t in [0, 1], and its derivative
function cr(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}
function crd(p0: number, p1: number, p2: number, p3: number, t: number): number {
  return 0.5 * (-p0 + p2 + 2 * (2 * p0 - 5 * p1 + 4 * p2 - p3) * t + 3 * (-p0 + 3 * p1 - 3 * p2 + p3) * t * t);
}

// A value along a closed list of control values at a share of the lap
function along(values: number[], pct: number): number {
  const n = values.length;
  const f = wrap(pct) * n;
  const i = Math.floor(f) % n;
  const t = f - Math.floor(f);
  return cr(values[(i - 1 + n) % n], values[i], values[(i + 1) % n], values[(i + 2) % n], t);
}
function alongDerivative(values: number[], pct: number): number {
  const n = values.length;
  const f = wrap(pct) * n;
  const i = Math.floor(f) % n;
  const t = f - Math.floor(f);
  return crd(values[(i - 1 + n) % n], values[i], values[(i + 1) % n], values[(i + 2) % n], t) * n; // per unit pct
}

// Linear between profile points round the lap (a single value everywhere when given a number)
export function profileAt(profile: number | { pct: number; value: number }[], pct: number): number {
  if (typeof profile === 'number') return profile;
  if (profile.length === 0) return 0;
  if (profile.length === 1) return profile[0].value;
  const sorted = [...profile].sort((a, b) => a.pct - b.pct);
  const p = wrap(pct);
  for (let k = 0; k < sorted.length; k++) {
    const a = sorted[k];
    const b = sorted[(k + 1) % sorted.length];
    const span = wrap(b.pct - a.pct) || 1;
    const into = wrap(p - a.pct);
    if (into <= span) return a.value + (b.value - a.value) * (into / span);
  }
  return sorted[0].value;
}
export const widthProfile = (width: number | WidthPoint[]) =>
  typeof width === 'number' ? width : width.map((w) => ({ pct: w.pct, value: w.width }));
export const bankProfile = (bank: BankPoint[] | undefined) => (bank?.length ? bank.map((b) => ({ pct: b.pct, value: b.degrees })) : 0);

function smoothClosed(values: number[], each: number): number[] {
  if (each <= 0) return values.slice();
  const n = values.length;
  return values.map((_, i) => {
    let sum = 0;
    for (let k = -each; k <= each; k++) sum += values[(i + k + n) % n];
    return sum / (each * 2 + 1);
  });
}

export type TrackLineOptions = {
  adjustments?: { pct: number; east: number; north: number; up: number }[];
  jumps?: JumpDef[];
  width: number | WidthPoint[];
  banking?: BankPoint[];
  smoothing?: number; // control points each way
  spacing?: number; // m between samples
};

// The track line from Track Data's outline; null when the outline isn't usable (too few points, gaps)
export function buildTrackLine(points: LatLon[], alts: number[] | null | undefined, options: TrackLineOptions): TrackLine | null {
  const geometry = outlineGeometry(points, alts);
  if (!geometry || geometry.length < 100) return null;
  const smoothing = Math.max(0, Math.round(options.smoothing ?? 0));
  const xs = smoothClosed(geometry.points.map((p) => p[0]), smoothing);
  const ys = smoothClosed(geometry.points.map((p) => p[1]), smoothing);
  const heights = geometry.heights?.slice() ?? new Array<number>(xs.length).fill(0);
  for (const point of options.adjustments ?? []) {
    for (let index = 0; index < xs.length; index++) {
      const delta = Math.abs(index / xs.length - point.pct);
      const distance = Math.min(delta, 1 - delta) * geometry.length;
      if (distance >= 60) continue;
      const weight = (1 + Math.cos(Math.PI * distance / 60)) / 2;
      xs[index] += point.east * weight;
      ys[index] += point.north * weight;
      heights[index] += point.up * weight;
    }
  }
  // Rallycross jumps raise the road itself, so the cars ride over them too
  if (options.jumps?.length) for (let index = 0; index < heights.length; index++) heights[index] += jumpsRiseAt(options.jumps, index / heights.length, geometry.length);
  const control: Vec2[] = xs.map((x, i) => [x, ys[i]]);
  const baseAltitude = alts && geometry.heights ? Math.min(...smoothClosed(alts, 2)) : 0;

  const spacing = Math.min(Math.max(options.spacing ?? 2, 0.5), 10);
  const count = Math.max(64, Math.ceil(geometry.length / spacing));
  const widths = widthProfile(options.width);
  const banks = bankProfile(options.banking);
  const raw = Array.from({ length: count }, (_, k) => {
    const pct = k / count;
    const x = along(xs, pct);
    const y = along(ys, pct);
    const dx = alongDerivative(xs, pct);
    const dy = alongDerivative(ys, pct);
    const d = Math.hypot(dx, dy) || 1;
    return { pct, x, y, z: along(heights, pct), tx: dx / d, ty: dy / d,
      width: Math.max(4, profileAt(widths, pct)), bank: (profileAt(banks, pct) * Math.PI) / 180 };
  });
  return measureLine({ origin: geometry.origin, baseAltitude, hasAltitudes: !!geometry.heights, points: control, heights }, raw);
}

export function offsetLine(line: TrackLine, offsets: number[]): TrackLine {
  const points = line.samples.map((sample, index): Vec2 => [
    sample.position[0] + offsets[index] * sample.left[0], sample.position[1] + offsets[index] * sample.left[1],
  ]);
  const heights = line.samples.map((sample, index) => sample.position[2] + Math.tan(sample.bank) * offsets[index]);
  const count = points.length;
  const raw = line.samples.map(({ pct, width, bank }, index) => {
    const before = points[(index + count - 1) % count];
    const after = points[(index + 1) % count];
    const east = after[0] - before[0];
    const north = after[1] - before[1];
    const distance = Math.hypot(east, north) || 1;
    return { pct, width, bank, x: points[index][0], y: points[index][1], z: heights[index], tx: east / distance, ty: north / distance };
  });
  return measureLine({ origin: line.origin, baseAltitude: line.baseAltitude, hasAltitudes: line.hasAltitudes, points, heights }, raw);
}

function measureLine(source: Pick<TrackLine, 'origin' | 'baseAltitude' | 'hasAltitudes' | 'points' | 'heights'>,
  raw: { pct: number; x: number; y: number; z: number; tx: number; ty: number; width: number; bank: number }[]): TrackLine {
  const count = raw.length;
  // Distances along the curve
  const s = new Array<number>(count).fill(0);
  for (let k = 1; k < count; k++) s[k] = s[k - 1] + Math.hypot(raw[k].x - raw[k - 1].x, raw[k].y - raw[k - 1].y);
  const length = s[count - 1] + Math.hypot(raw[0].x - raw[count - 1].x, raw[0].y - raw[count - 1].y);
  // Curvature over about ±6 m, so the outline's step-to-step noise doesn't make every sample a corner
  const reach = Math.max(1, Math.round(6 / (length / count)));
  const heading = raw.map((r) => Math.atan2(r.ty, r.tx));
  const curvature = raw.map((_, k) => {
    const a = heading[(k - reach + count) % count];
    const b = heading[(k + reach) % count];
    const turn = Math.atan2(Math.sin(b - a), Math.cos(b - a));
    return turn / ((2 * reach * length) / count);
  });
  const grade = raw.map((_, k) => {
    const a = raw[(k - reach + count) % count].z;
    const b = raw[(k + reach) % count].z;
    return (b - a) / ((2 * reach * length) / count);
  });
  let area = 0;
  for (let k = 0; k < count; k++) {
    const a = raw[k];
    const b = raw[(k + 1) % count];
    area += a.x * b.y - b.x * a.y;
  }
  const samples: TrackSample[] = raw.map((r, k) => ({
    pct: r.pct,
    s: s[k],
    position: [r.x, r.y, r.z],
    tangent: [r.tx, r.ty],
    left: [-r.ty, r.tx],
    curvature: curvature[k],
    grade: grade[k],
    width: r.width,
    bank: r.bank,
  }));
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const sample of samples) {
    const [x, y, z] = sample.position;
    bounds.minX = Math.min(bounds.minX, x);
    bounds.maxX = Math.max(bounds.maxX, x);
    bounds.minY = Math.min(bounds.minY, y);
    bounds.maxY = Math.max(bounds.maxY, y);
    bounds.minZ = Math.min(bounds.minZ, z);
    bounds.maxZ = Math.max(bounds.maxZ, z);
  }
  return {
    ...source,
    length,
    clockwise: area < 0,
    samples,
    bounds,
  };
}

// Where the line is at a share of the lap, from the same spline as the samples (so a car sits exactly on the road
// drawn there, not on a chord between samples), and which way it goes
export type LinePose = { position: Vec3; tangent: Vec2; left: Vec2; heading: number; pitch: number; width: number; bank: number };

export function poseAt(line: TrackLine, pct: number): LinePose {
  const xs = line.points.map((p) => p[0]);
  const ys = line.points.map((p) => p[1]);
  return poseFrom(line, xs, ys, pct);
}

// poseAt for many calls a frame: the control values split once
export function poser(line: TrackLine): (pct: number) => LinePose {
  const xs = line.points.map((p) => p[0]);
  const ys = line.points.map((p) => p[1]);
  return (pct) => poseFrom(line, xs, ys, pct);
}

function poseFrom(line: TrackLine, xs: number[], ys: number[], pct: number): LinePose {
  const dx = alongDerivative(xs, pct);
  const dy = alongDerivative(ys, pct);
  const d = Math.hypot(dx, dy) || 1;
  const tangent: Vec2 = [dx / d, dy / d];
  // Heights per meter: the derivative per unit pct over the meters per unit pct
  const rise = alongDerivative(line.heights, pct) / d;
  const sample = sampleAt(line, pct);
  return {
    position: [along(xs, pct), along(ys, pct), along(line.heights, pct)],
    tangent,
    left: [-tangent[1], tangent[0]],
    heading: Math.atan2(tangent[1], tangent[0]),
    pitch: Math.atan(rise),
    width: sample.width,
    bank: sample.bank,
  };
}

// The sample at or just before a share of the lap
export function sampleIndexAt(line: TrackLine, pct: number): number {
  return Math.floor(wrap(pct) * line.samples.length) % line.samples.length;
}
export const sampleAt = (line: TrackLine, pct: number) => line.samples[sampleIndexAt(line, pct)];

// Meters along the lap at a share of it, and back (the samples are evenly spaced in pct, nearly so in meters)
export function distanceAt(line: TrackLine, pct: number): number {
  const n = line.samples.length;
  const f = wrap(pct) * n;
  const i = Math.floor(f) % n;
  const a = line.samples[i].s;
  const b = i + 1 < n ? line.samples[i + 1].s : line.length;
  return a + (b - a) * (f - Math.floor(f));
}
export function pctAtDistance(line: TrackLine, meters: number): number {
  const s = ((meters % line.length) + line.length) % line.length;
  const n = line.samples.length;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (line.samples[mid].s <= s) lo = mid;
    else hi = mid - 1;
  }
  const a = line.samples[lo].s;
  const b = lo + 1 < n ? line.samples[lo + 1].s : line.length;
  return (lo + (b > a ? (s - a) / (b - a) : 0)) / n;
}

// Which way is "left" for a side: the loop's inside is on the right going clockwise
export function sideSign(line: TrackLine, side: 'left' | 'right' | 'inside' | 'outside'): 1 | -1 {
  if (side === 'left') return 1;
  if (side === 'right') return -1;
  const insideLeft = !line.clockwise;
  return (side === 'inside') === insideLeft ? 1 : -1;
}

// A local corner's inside (+1 left) at a share of the lap, from the curvature over the range around it; 0 on a straight
export function cornerSign(line: TrackLine, from: number, to: number): 1 | -1 | 0 {
  const n = line.samples.length;
  const start = Math.floor(wrap(from) * n);
  const span = Math.max(1, Math.round(wrap(to - from) * n));
  let sum = 0;
  for (let k = 0; k <= span; k++) sum += line.samples[(start + k) % n].curvature;
  if (Math.abs(sum / (span + 1)) < 1 / 2000) return 0;
  return sum > 0 ? 1 : -1;
}

// Meters east/north of the circuit's origin for a latitude and longitude, for objects placed on the earth
export const localOf = (line: TrackLine, at: LatLon): Vec2 => toLocal(line.origin, at);
