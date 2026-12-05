// 3D Track Analysis's charts and engineering analysis (docs/track-3d-analysis.md, phase 5), pure: no React, Cesium or
// I/O, so Node tests it (scripts/track3d.test.mjs). Everything is measured from the laps' own samples (the same
// LapChannels3D the walls use, and Lap Compare's own areaStats and lapEvents for the corners), on the lap's own
// altitude: the drawing's elevation exaggeration never reaches anything here.

import { areaStats, areaTrace, type LapSamples } from '../lapData.ts';
import { detectLapEvents } from '../lapEvents.ts';
import { modeAvailability, timeAt, type LapChannels3D, type WallMode } from './telemetryWalls.ts';

// The charts offered, in the specification's order. TC is listed and always unavailable: no lap file has it
export const CHART_CHANNELS = [
  'throttle', 'brake', 'speed', 'steering', 'gear', 'rpm', 'delta', 'abs', 'tc',
  'frontSlip', 'rearSlip', 'balance', 'latG', 'longG', 'elevation', 'gradient',
] as const;
export type ChartChannel = (typeof CHART_CHANNELS)[number];
export const DEFAULT_CHARTS: ChartChannel[] = ['delta', 'speed', 'throttle', 'brake', 'steering', 'elevation'];

export type ChartLap = { channels: LapChannels3D; deltas?: number[] | null };

// Why a chart can't be drawn: the walls' reasons (a gradient needs the altitude)
export function chartAvailability(id: ChartChannel, target: LapChannels3D | null, compare: LapChannels3D | null) {
  const mode: WallMode = id === 'gradient' ? 'elevation' : id;
  return modeAvailability(mode, { target, compare });
}

// A chart's values on one lap, sample by sample: pedals and ABS 0-100 %, speed m/s, steering and slips degrees (right
// positive), RPM, delta s (Compare minus Target, the Compare lap only), G, altitude m, gradient %. Null when the lap
// doesn't have it
export function chartValues(id: ChartChannel, lap: ChartLap): number[] | null {
  const c = lap.channels;
  switch (id) {
    case 'throttle':
      return c.throttle.map((v) => v * 100);
    case 'brake':
      return c.brake.map((v) => v * 100);
    case 'speed':
      return c.speed;
    case 'steering':
      return c.steering;
    case 'gear':
      return c.gear;
    case 'rpm':
      return c.rpm;
    case 'delta':
      return lap.deltas ?? null;
    case 'abs':
      return c.abs?.map((v) => (Number.isFinite(v) ? v * 100 : v)) ?? null;
    case 'tc':
      return null;
    case 'frontSlip':
      return c.frontSlip;
    case 'rearSlip':
      return c.rearSlip;
    case 'balance':
      return c.balance;
    case 'latG':
      return c.latG;
    case 'longG':
      return c.longG;
    case 'elevation':
      return c.altitude;
    case 'gradient':
      return c.gradient;
  }
}

// What's drawn: the values thinned to `buckets` columns across [from, to] of lap position, each column's lowest and
// highest value kept in the order they came, so a peak (a brake spike, a gear change) is never smoothed away
export function chartPath(pcts: number[], values: number[] | null, from: number, to: number, buckets: number): [number, number][] {
  if (!values || to <= from || buckets < 1) return [];
  const out: [number, number][] = [];
  const width = (to - from) / buckets;
  // No column yet (the margin before `from` is column -1, so this can't be -1)
  let column = Number.NaN;
  let lo: [number, number] | null = null;
  let hi: [number, number] | null = null;
  const flush = () => {
    if (!lo || !hi) return;
    if (lo === hi) out.push(lo);
    else if (lo[0] <= hi[0]) out.push(lo, hi);
    else out.push(hi, lo);
  };
  for (let i = 0; i < pcts.length; i++) {
    const x = pcts[i];
    const y = values[i];
    if (x < from - width || x > to + width || !Number.isFinite(y) || !Number.isFinite(x)) continue;
    const col = Math.floor((x - from) / width);
    if (col !== column) {
      flush();
      column = col;
      lo = hi = [x, y];
      continue;
    }
    if (y < lo![1]) lo = [x, y];
    if (y > hi![1]) hi = [x, y];
  }
  flush();
  return out;
}

// One y scale for both laps: fixed for pedals and ABS, symmetric about 0 for signed channels, else the range of both
// (with a little room)
const SIGNED: ChartChannel[] = ['steering', 'delta', 'frontSlip', 'rearSlip', 'balance', 'latG', 'longG', 'gradient'];
export function chartScale(id: ChartChannel, series: (number[] | null)[]): [number, number] {
  if (id === 'throttle' || id === 'brake' || id === 'abs') return [0, 100];
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series) for (const v of s ?? []) if (Number.isFinite(v)) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!Number.isFinite(lo)) return [0, 1];
  if (SIGNED.includes(id)) {
    const m = Math.max(Math.abs(lo), Math.abs(hi), 1e-6);
    return [-m * 1.05, m * 1.05];
  }
  if (id === 'gear') return [Math.min(0, lo), hi + 0.5];
  const pad = (hi - lo) * 0.05 || 1;
  return [lo - pad, hi + pad];
}

// A sample-indexed value at a lap position, interpolated (NaN where the lap doesn't cover it or has no value)
export function valueAtPct(pcts: number[], values: number[] | null, pct: number): number {
  if (!values || pcts.length === 0 || pct < pcts[0] || pct > pcts[pcts.length - 1]) return NaN;
  let lo = 0;
  let hi = pcts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pcts[mid] <= pct) lo = mid;
    else hi = mid;
  }
  const a = values[lo];
  const b = values[hi];
  if (!Number.isFinite(a)) return b;
  if (!Number.isFinite(b)) return a;
  const f = pcts[hi] > pcts[lo] ? (pct - pcts[lo]) / (pcts[hi] - pcts[lo]) : 0;
  return a + (b - a) * f;
}

// The time between the laps at a lap position: Compare minus Target (s), + Compare behind (losing), − ahead
export function deltaAtPct(target: LapChannels3D, compare: LapChannels3D, pct: number): number {
  const covers = (c: LapChannels3D) => c.pcts.length > 0 && pct >= c.pcts[0] && pct <= c.pcts[c.pcts.length - 1];
  if (!covers(target) || !covers(compare)) return NaN;
  return timeAt(compare, pct) - timeAt(target, pct);
}

// ---- Elevation and gradient (the lap's own Alt; never terrain, never exaggerated) ----

export type ElevationSection = { kind: 'uphill' | 'downhill'; from: number; to: number; rise: number; maxGradient: number };
export type ElevationFeature = { kind: 'crest' | 'compression'; pct: number; alt: number; change: number };
export type ElevationProfile = {
  highest: { pct: number; alt: number };
  lowest: { pct: number; alt: number };
  // Total climbed and descended over the lap (m), from the altitude smoothed over a few meters so noise doesn't add up
  climb: number;
  descent: number;
  sections: ElevationSection[];
  features: ElevationFeature[];
};

// Sections steeper than this (%) for at least SECTION_MIN_M are uphill or downhill
export const SLOPE_THRESHOLD = 1.5;
const SECTION_MIN_M = 40;
// A crest or compression: the gradient changes by at least this many points across FEATURE_SPAN_M either side
export const FEATURE_CHANGE = 2.5;
const FEATURE_SPAN_M = 30;

export function elevationProfile(channels: LapChannels3D, lapLengthM: number): ElevationProfile | null {
  const { altitude: alts, gradient, pcts } = channels;
  if (!alts || !gradient || !(lapLengthM > 0)) return null;
  const n = pcts.length;
  let highest = { pct: NaN, alt: -Infinity };
  let lowest = { pct: NaN, alt: Infinity };
  for (let i = 0; i < n; i++) {
    const a = alts[i];
    if (!Number.isFinite(a)) continue;
    if (a > highest.alt) highest = { pct: pcts[i], alt: a };
    if (a < lowest.alt) lowest = { pct: pcts[i], alt: a };
  }
  if (!Number.isFinite(highest.pct)) return null;

  // Climb and descent from the altitude every 5 m along the lap (lap position times its length)
  let climb = 0;
  let descent = 0;
  let lastAt = -Infinity;
  let lastAlt = NaN;
  for (let i = 0; i < n; i++) {
    const at = pcts[i] * lapLengthM;
    if (!Number.isFinite(alts[i]) || at - lastAt < 5) continue;
    if (Number.isFinite(lastAlt)) {
      const d = alts[i] - lastAlt;
      if (d > 0) climb += d;
      else descent -= d;
    }
    lastAt = at;
    lastAlt = alts[i];
  }

  // Uphill and downhill sections: runs of the gradient past the threshold, long enough to matter
  const sections: ElevationSection[] = [];
  let run: { kind: 'uphill' | 'downhill'; start: number; end: number; max: number } | null = null;
  const close = () => {
    if (!run) return;
    const from = pcts[run.start];
    const to = pcts[run.end];
    if ((to - from) * lapLengthM >= SECTION_MIN_M && Number.isFinite(alts[run.end]) && Number.isFinite(alts[run.start])) {
      sections.push({ kind: run.kind, from, to, rise: alts[run.end] - alts[run.start], maxGradient: run.max });
    }
    run = null;
  };
  for (let i = 0; i < n; i++) {
    const g = gradient[i];
    const kind = !Number.isFinite(g) ? null : g >= SLOPE_THRESHOLD ? 'uphill' : g <= -SLOPE_THRESHOLD ? 'downhill' : null;
    if (run && kind === run.kind) {
      run.end = i;
      if (Math.abs(g) > Math.abs(run.max)) run.max = g;
      continue;
    }
    close();
    if (kind) run = { kind, start: i, end: i, max: g };
  }
  close();

  // Crests (the gradient falling through zero: up, then down) and compressions (rising through it: down, then up),
  // by how much the gradient changes across them; one per change, at its turning point
  const features: ElevationFeature[] = [];
  const indexAt = (meters: number) => {
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pcts[mid] * lapLengthM <= meters) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  for (let i = 1; i < n; i++) {
    const g0 = gradient[i - 1];
    const g1 = gradient[i];
    if (!Number.isFinite(g0) || !Number.isFinite(g1) || Math.sign(g0) === Math.sign(g1) || g1 === 0) continue;
    const at = pcts[i] * lapLengthM;
    const before = gradient[indexAt(at - FEATURE_SPAN_M)];
    const after = gradient[indexAt(at + FEATURE_SPAN_M)];
    if (!Number.isFinite(before) || !Number.isFinite(after)) continue;
    const change = after - before;
    if (Math.abs(change) < FEATURE_CHANGE) continue;
    const kind = change < 0 ? 'crest' : 'compression';
    const previous = features[features.length - 1];
    // One feature per turn: a gradient wobbling about zero isn't a crest each time it crosses
    if (previous && previous.kind === kind && (pcts[i] - previous.pct) * lapLengthM < FEATURE_SPAN_M * 2) {
      if (Math.abs(change) > Math.abs(previous.change)) features[features.length - 1] = { kind, pct: pcts[i], alt: alts[i], change };
      continue;
    }
    features.push({ kind, pct: pcts[i], alt: alts[i], change });
  }
  return { highest, lowest, climb, descent, sections, features };
}

// ---- Corners: Lap Compare's own measurements of a focus area on both laps ----

export type CornerLapStats = {
  seconds: number;
  entrySpeed: number;
  minSpeed: number;
  exitSpeed: number;
  maxBrake: number; // 0-1
  brakePoint: number | null; // lap position
  turnIn: number | null;
  apex: number | null;
  throttlePickup: number | null;
  // The gradient (%) where the lap first braked in the area, from its own altitude (null without altitude)
  brakeGradient: number | null;
};
export type CornerComparison = { name: string; target: CornerLapStats | null; compare: CornerLapStats | null; delta: number | null };

const wrapped = (pct: number) => ((pct % 1) + 1) % 1;

export function cornerLapStats(samples: LapSamples, seconds: number, channels: LapChannels3D, area: { start: number; end: number }): CornerLapStats | null {
  const stats = areaStats(samples, seconds, area.start, area.end);
  if (!stats) return null;
  const trace = areaTrace(samples, seconds, area.start, area.end);
  const events = trace ? detectLapEvents(trace) : null;
  const pctOf = (p: number | null | undefined) => (p === null || p === undefined || !Number.isFinite(p) ? null : wrapped(p));
  const brakePoint = pctOf(stats.brakePct);
  // The gradient at the brakepoint, found on the lap's own unwrapped positions
  let brakeGradient: number | null = null;
  if (brakePoint !== null && channels.gradient) {
    for (const p of [brakePoint, brakePoint - 1, brakePoint + 1]) {
      const g = valueAtPct(channels.pcts, channels.gradient, p);
      if (Number.isFinite(g)) {
        brakeGradient = g;
        break;
      }
    }
  }
  return {
    seconds: stats.seconds,
    entrySpeed: stats.entrySpeed,
    minSpeed: stats.minSpeed,
    exitSpeed: stats.exitSpeed,
    maxBrake: stats.maxBrake,
    brakePoint,
    turnIn: pctOf(events?.turnIn),
    apex: pctOf(events?.apex?.pct),
    throttlePickup: pctOf(stats.throttlePct),
    brakeGradient,
  };
}

// Both laps through a focus area, and the time between them there: Compare minus Target (+ Compare slower)
export function cornerComparison(
  area: { name: string; start: number; end: number },
  target: { samples: LapSamples; seconds: number; channels: LapChannels3D } | null,
  compare: { samples: LapSamples; seconds: number; channels: LapChannels3D } | null
): CornerComparison {
  const t = target ? cornerLapStats(target.samples, target.seconds, target.channels, area) : null;
  const c = compare ? cornerLapStats(compare.samples, compare.seconds, compare.channels, area) : null;
  return { name: area.name, target: t, compare: c, delta: t && c ? c.seconds - t.seconds : null };
}

// Distance (m) between two lap positions along the lap, the short way round
export function pctDistance(a: number, b: number, lapLengthM: number): number {
  let d = wrapped(b) - wrapped(a);
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return d * lapLengthM;
}

// The charts' zoom for a corner: the area with room either side (lap position, unwrapped into [from, to])
export function cornerZoom(area: { start: number; end: number }, margin = 0.01): { from: number; to: number } {
  const end = area.end < area.start ? area.end + 1 : area.end;
  return { from: area.start - margin, to: end + margin };
}
