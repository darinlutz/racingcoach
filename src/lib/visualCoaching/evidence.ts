// The measured findings a Visual Coaching lesson may state (docs/visual-coaching.md): every number a lesson shows or
// says is one of these, worked out here from the two laps' own samples, never by the AI. Pure.

import { detectLapEvents } from '../lapEvents.ts';
import { withoutThrottleBlips, type AreaTrace } from '../lapData.ts';
import { channelOnGrid, indexOf, sharedDistanceGrid, timeAtDistance } from './align.ts';
import type { TelemetrySegment } from './segment.ts';

export const EVIDENCE_METRICS = [
  'areaTime',
  'entrySpeed',
  'minSpeed',
  'exitSpeed',
  'peakSteering',
  'peakSteeringRate',
  'steeringReversals',
  'steeringGap',
  'turnIn',
] as const;
export type EvidenceMetric = (typeof EVIDENCE_METRICS)[number];

export type EvidenceUnit = 's' | 'm/s' | 'deg' | 'deg/s' | 'count' | 'm';

export type Evidence = {
  id: string;
  metric: EvidenceMetric;
  driverValue: number | null;
  referenceValue: number | null;
  unit: EvidenceUnit;
  // The stretch it was measured over (m from the segment's start line)
  fromM: number;
  toM: number;
  // Where on each lap it happened, when it's one place (m from the segment's start line)
  driverAtM?: number | null;
  referenceAtM?: number | null;
  // measured: read straight from the samples; derived: worked out from them (a rate, a count)
  basis: 'measured' | 'derived';
};

// A wheel movement back the other way of at least this much counts as a change of direction
export const REVERSAL_DEG = 3;
// Below this much lock the car is going straight: a reversal there isn't counted
const CORNERING_DEG = 5;
// Samples either side for the steering rate (about 67 ms at 60 Hz)
const RATE_SPAN = 2;

const DEG = Math.PI / 180;

function indexRange(seg: TelemetrySegment, fromM: number, toM: number): [number, number] {
  return [Math.max(0, Math.floor(indexOf(seg.dist, fromM))), Math.min(seg.dist.length - 1, Math.ceil(indexOf(seg.dist, toM)))];
}

// The largest steering angle either way in the stretch, and where
export function peakSteering(seg: TelemetrySegment, fromM: number, toM: number): { deg: number; atM: number } | null {
  const [a, b] = indexRange(seg, fromM, toM);
  let best = -1;
  for (let i = a; i <= b; i++) if (Number.isFinite(seg.steering[i]) && (best < 0 || Math.abs(seg.steering[i]) > Math.abs(seg.steering[best]))) best = i;
  return best < 0 ? null : { deg: Math.abs(seg.steering[best]), atM: seg.dist[best] };
}

// The steering rate (deg/s) at each sample, from the samples RATE_SPAN either side; NaN at the ends or without steering
export function steeringRates(seg: TelemetrySegment): number[] {
  return seg.steering.map((_, i) => {
    const [a, b] = [i - RATE_SPAN, i + RATE_SPAN];
    if (a < 0 || b >= seg.steering.length) return NaN;
    const dt = seg.time[b] - seg.time[a];
    return dt > 0 ? (seg.steering[b] - seg.steering[a]) / dt : NaN;
  });
}

export function peakSteeringRate(seg: TelemetrySegment, fromM: number, toM: number): { degPerS: number; atM: number } | null {
  const rates = steeringRates(seg);
  const [a, b] = indexRange(seg, fromM, toM);
  let best = -1;
  for (let i = a; i <= b; i++) if (Number.isFinite(rates[i]) && (best < 0 || Math.abs(rates[i]) > Math.abs(rates[best]))) best = i;
  return best < 0 ? null : { degPerS: Math.abs(rates[best]), atM: seg.dist[best] };
}

// How often the wheel changes direction by at least REVERSAL_DEG while cornering: a turn-in and unwind is one; every
// extra one is a correction. Only compared between the two laps over the same stretch, as a complex of corners has
// several of its own. The distances are where each change began.
export function steeringReversals(seg: TelemetrySegment, fromM: number, toM: number): { count: number; atM: number[] } {
  const [a, b] = indexRange(seg, fromM, toM);
  const atM: number[] = [];
  let direction = 0; // 1 the wheel turning left, -1 right, 0 not known yet
  // Until the first movement of REVERSAL_DEG, the lowest and highest angles so far; then the furthest the wheel has
  // gone in its current direction
  let [lo, loAt, hi, hiAt] = [NaN, 0, NaN, 0];
  let [extreme, extremeAt] = [NaN, 0];
  for (let i = a; i <= b; i++) {
    const v = seg.steering[i];
    if (!Number.isFinite(v)) continue;
    if (direction === 0) {
      if (!(v >= lo)) [lo, loAt] = [v, i];
      if (!(v <= hi)) [hi, hiAt] = [v, i];
      if (hi - lo >= REVERSAL_DEG) {
        direction = hiAt > loAt ? 1 : -1;
        [extreme, extremeAt] = direction > 0 ? [hi, hiAt] : [lo, loAt];
      }
      continue;
    }
    if ((direction > 0 && v > extreme) || (direction < 0 && v < extreme)) {
      [extreme, extremeAt] = [v, i];
    } else if (Math.abs(v - extreme) >= REVERSAL_DEG) {
      if (Math.abs(seg.steering[extremeAt]) >= CORNERING_DEG) atM.push(seg.dist[extremeAt]);
      direction = -direction;
      [extreme, extremeAt] = [v, i];
    }
  }
  return { count: atM.length, atM };
}

// Turn-in as Lap Compare marks it (lapEvents.ts: where the steering first reaches a quarter of its most before the
// apex), in meters
export function turnInAt(seg: TelemetrySegment, fromM: number, toM: number): number | null {
  const [a, b] = indexRange(seg, fromM, toM);
  const slice = <T,>(values: T[]) => values.slice(a, b + 1);
  if (!seg.available.steering) return null;
  const brakes = slice(seg.brake);
  const trace = {
    pcts: slice(seg.dist),
    brakes,
    throttles: withoutThrottleBlips(brakes, slice(seg.throttle)),
    steerings: slice(seg.steering).map((deg) => deg * DEG),
    speeds: slice(seg.speed),
  } as unknown as AreaTrace;
  return detectLapEvents(trace).turnIn;
}

function speedBetween(seg: TelemetrySegment, fromM: number, toM: number) {
  const [a, b] = indexRange(seg, fromM, toM);
  let min = -1;
  for (let i = a; i <= b; i++) if (min < 0 || seg.speed[i] < seg.speed[min]) min = i;
  const at = (m: number) => {
    const index = indexOf(seg.dist, m);
    const lo = Math.floor(index);
    const hi = Math.min(lo + 1, seg.speed.length - 1);
    return seg.speed[lo] + (seg.speed[hi] - seg.speed[lo]) * (index - lo);
  };
  return { entry: at(fromM), min: min < 0 ? NaN : seg.speed[min], minAt: min < 0 ? NaN : seg.dist[min], exit: at(toM) };
}

// Where the two laps' steering differs most in size over the stretch, both laps at the same place
export function largestSteeringGap(driver: TelemetrySegment, reference: TelemetrySegment, fromM: number, toM: number) {
  const grid = sharedDistanceGrid(driver, reference, 0.5).filter((d) => d >= fromM && d <= toM);
  const ds = channelOnGrid(driver, 'steering', grid);
  const rs = channelOnGrid(reference, 'steering', grid);
  let best = -1;
  for (let i = 0; i < grid.length; i++) {
    if (!Number.isFinite(ds[i]) || !Number.isFinite(rs[i])) continue;
    if (best < 0 || Math.abs(Math.abs(ds[i]) - Math.abs(rs[i])) > Math.abs(Math.abs(ds[best]) - Math.abs(rs[best]))) best = i;
  }
  return best < 0 ? null : { atM: grid[best], driverDeg: Math.abs(ds[best]), referenceDeg: Math.abs(rs[best]) };
}

const finiteOrNull = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Every finding the steering comparison can use, over the focus area itself [areaFromM, areaToM] (the segment carries
// some track before and after it for the approach)
export function steeringEvidence(driver: TelemetrySegment, reference: TelemetrySegment, areaFromM: number, areaToM: number): Evidence[] {
  const out: Evidence[] = [];
  const base = { fromM: areaFromM, toM: areaToM };
  const add = (e: Omit<Evidence, 'fromM' | 'toM'> & Partial<Pick<Evidence, 'fromM' | 'toM'>>) => {
    if (e.driverValue === null && e.referenceValue === null) return;
    out.push({ ...base, ...e });
  };
  const dTime = timeAtDistance(driver, areaToM) - timeAtDistance(driver, areaFromM);
  const rTime = timeAtDistance(reference, areaToM) - timeAtDistance(reference, areaFromM);
  add({ id: 'ev-area-time', metric: 'areaTime', unit: 's', driverValue: finiteOrNull(dTime), referenceValue: finiteOrNull(rTime), basis: 'measured' });
  if (driver.available.speed && reference.available.speed) {
    const [ds, rs] = [speedBetween(driver, areaFromM, areaToM), speedBetween(reference, areaFromM, areaToM)];
    add({ id: 'ev-entry-speed', metric: 'entrySpeed', unit: 'm/s', driverValue: finiteOrNull(ds.entry), referenceValue: finiteOrNull(rs.entry), basis: 'measured' });
    add({
      id: 'ev-min-speed', metric: 'minSpeed', unit: 'm/s', driverValue: finiteOrNull(ds.min), referenceValue: finiteOrNull(rs.min), basis: 'measured',
      driverAtM: finiteOrNull(ds.minAt), referenceAtM: finiteOrNull(rs.minAt),
    });
    add({ id: 'ev-exit-speed', metric: 'exitSpeed', unit: 'm/s', driverValue: finiteOrNull(ds.exit), referenceValue: finiteOrNull(rs.exit), basis: 'measured' });
  }
  if (driver.available.steering && reference.available.steering) {
    const [dp, rp] = [peakSteering(driver, areaFromM, areaToM), peakSteering(reference, areaFromM, areaToM)];
    add({
      id: 'ev-peak-steering', metric: 'peakSteering', unit: 'deg', driverValue: dp?.deg ?? null, referenceValue: rp?.deg ?? null, basis: 'measured',
      driverAtM: dp?.atM ?? null, referenceAtM: rp?.atM ?? null,
    });
    const [dr, rr] = [peakSteeringRate(driver, areaFromM, areaToM), peakSteeringRate(reference, areaFromM, areaToM)];
    add({
      id: 'ev-steering-rate', metric: 'peakSteeringRate', unit: 'deg/s', driverValue: dr?.degPerS ?? null, referenceValue: rr?.degPerS ?? null, basis: 'derived',
      driverAtM: dr?.atM ?? null, referenceAtM: rr?.atM ?? null,
    });
    const [dv, rv] = [steeringReversals(driver, areaFromM, areaToM), steeringReversals(reference, areaFromM, areaToM)];
    add({
      id: 'ev-reversals', metric: 'steeringReversals', unit: 'count', driverValue: dv.count, referenceValue: rv.count, basis: 'derived',
      driverAtM: dv.atM[0] ?? null, referenceAtM: rv.atM[0] ?? null,
    });
    const gap = largestSteeringGap(driver, reference, areaFromM, areaToM);
    if (gap) {
      add({
        id: 'ev-steering-gap', metric: 'steeringGap', unit: 'deg', driverValue: gap.driverDeg, referenceValue: gap.referenceDeg, basis: 'measured',
        driverAtM: gap.atM, referenceAtM: gap.atM,
      });
    }
    const [dt, rt] = [turnInAt(driver, areaFromM, areaToM), turnInAt(reference, areaFromM, areaToM)];
    add({
      id: 'ev-turn-in', metric: 'turnIn', unit: 'm', driverValue: finiteOrNull(dt), referenceValue: finiteOrNull(rt), basis: 'measured',
      driverAtM: finiteOrNull(dt), referenceAtM: finiteOrNull(rt),
    });
  }
  return out;
}

