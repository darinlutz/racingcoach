// The measured findings a Visual Coaching lesson may state (docs/visual-coaching.md): every number a lesson shows or
// says is one of these, worked out here from the two laps' own samples, never by the AI. Pure.

import { cornerPhases, detectLapEvents, type LapEvents } from '../lapEvents.ts';
import { withoutThrottleBlips, type AreaTrace } from '../lapData.ts';
import { channelOnGrid, frameAtDistance, indexOf, sharedDistanceGrid, timeAtDistance } from './align.ts';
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
  // Pedals (brake-throttle-comparison, trail-braking)
  'brakePoint',
  'peakBrake',
  'brakeRelease',
  'throttlePickup',
  'fullThrottle',
  'coastDistance',
  'brakeAtTurnIn',
  'trailBrakeDistance',
  'releaseTime',
  // The line (racing-line-comparison)
  'lineOffset',
  // Corner phases (corner-time-loss)
  'phaseTime',
] as const;
export type EvidenceMetric = (typeof EVIDENCE_METRICS)[number];

// position: a place along the segment (m), only ever shown against the other lap's; pct: a pedal share (0-1);
// offset: across the track from the reference's line (m, + towards the inside of the corner)
export type EvidenceUnit = 's' | 'm/s' | 'deg' | 'deg/s' | 'count' | 'm' | 'pct' | 'position' | 'offset';

// The stretches of a corner the time-loss lesson splits it into: the reference lap's own phases (lapEvents.ts), or
// thirds of the area when it doesn't brake there
export const PHASES = ['braking', 'turnIn', 'apex', 'exit', 'entry', 'middle', 'end'] as const;
export type PhaseId = (typeof PHASES)[number];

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
  // The corner phase it was measured over (phaseTime only)
  phase?: PhaseId;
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

// Lap Compare's events (lapEvents.ts: brakepoint, peak brake, release, lift, pickup, full throttle, turn-in, apex)
// over a stretch of the segment, measured in meters along it rather than lap positions, so they match Lap Compare's
// markers; null without the pedals or speed
export function eventsIn(seg: TelemetrySegment, fromM: number, toM: number): LapEvents | null {
  if (!seg.available.brake || !seg.available.throttle || !seg.available.speed) return null;
  const [a, b] = indexRange(seg, fromM, toM);
  const slice = <T,>(values: T[]) => values.slice(a, b + 1);
  const brakes = slice(seg.brake);
  const trace = {
    pcts: slice(seg.dist),
    brakes,
    throttles: withoutThrottleBlips(brakes, slice(seg.throttle)),
    // Without steering, no turn-in: a NaN never reaches the turn-in's share of the largest angle
    steerings: slice(seg.steering).map((deg) => (seg.available.steering ? deg * DEG : NaN)),
    speeds: slice(seg.speed),
  } as unknown as AreaTrace;
  return detectLapEvents(trace);
}

// Turn-in as Lap Compare marks it (lapEvents.ts: where the steering first reaches a quarter of its most before the
// apex), in meters
export function turnInAt(seg: TelemetrySegment, fromM: number, toM: number): number | null {
  if (!seg.available.steering) return null;
  return eventsIn(seg, fromM, toM)?.turnIn ?? null;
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
      id: 'ev-turn-in', metric: 'turnIn', unit: 'position', driverValue: finiteOrNull(dt), referenceValue: finiteOrNull(rt), basis: 'measured',
      driverAtM: finiteOrNull(dt), referenceAtM: finiteOrNull(rt),
    });
  }
  return out;
}


// The brake held into the corner counts as trail braking from this much pressure (0-1) with CORNERING_DEG of lock
export const TRAIL_BRAKE = 0.05;

// A lap's value at a place on the segment, interpolated
function valueAt(seg: TelemetrySegment, values: number[], meters: number) {
  const index = indexOf(seg.dist, meters);
  const lo = Math.floor(index);
  const hi = Math.min(lo + 1, values.length - 1);
  return values[lo] + (values[hi] - values[lo]) * (index - lo);
}

// How much of the stretch (m) the driver had the brake on while turning
export function trailBrakeDistance(seg: TelemetrySegment, fromM: number, toM: number): number | null {
  if (!seg.available.brake || !seg.available.steering) return null;
  const [a, b] = indexRange(seg, fromM, toM);
  let meters = 0;
  for (let i = Math.max(a, 1); i <= b; i++) {
    if (seg.brake[i] >= TRAIL_BRAKE && Math.abs(seg.steering[i]) >= CORNERING_DEG) meters += seg.dist[i] - seg.dist[i - 1];
  }
  return meters;
}

// Which way the corner turns, from the change of the lap's direction of travel over the stretch: 1 left, -1 right, 0
// when it barely turns (less than 0.2 rad, about 11°) or has no positions
export function cornerDirection(seg: TelemetrySegment, fromM: number, toM: number): -1 | 0 | 1 {
  if (!seg.available.position) return 0;
  const [a, b] = indexRange(seg, fromM, toM);
  let total = 0;
  let last: number | null = null;
  let [px, py] = [NaN, NaN];
  for (let i = a; i <= b; i++) {
    const [x, y] = [seg.x[i], seg.y[i]];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    // Headings between points at least 2 m apart, so the 60 Hz jitter doesn't add up
    if (Number.isFinite(px) && Math.hypot(x - px, y - py) < 2) continue;
    if (Number.isFinite(px)) {
      const heading = Math.atan2(x - px, y - py); // clockwise from north
      if (last !== null) {
        let d = heading - last;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        total += d;
      }
      last = heading;
    }
    [px, py] = [x, y];
  }
  return total > 0.2 ? -1 : total < -0.2 ? 1 : 0;
}

// How far the driver's car was to the left (+) or right (-) of the reference's line (m) where the driver was at a
// place: the distance to the nearest point of the reference's recorded line within LINE_WINDOW_M of that place
const LINE_WINDOW_M = 40;
export function leftOfReference(driver: TelemetrySegment, reference: TelemetrySegment, meters: number): number {
  const p = frameAtDistance(driver, meters);
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return NaN;
  const [a, b] = indexRange(reference, meters - LINE_WINDOW_M, meters + LINE_WINDOW_M);
  let best = Infinity;
  let signed = NaN;
  for (let i = a; i < b; i++) {
    const [ax, ay, bx, by] = [reference.x[i], reference.y[i], reference.x[i + 1], reference.y[i + 1]];
    if (!Number.isFinite(ax) || !Number.isFinite(bx)) continue;
    const [dx, dy] = [bx - ax, by - ay];
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const t = Math.min(1, Math.max(0, ((p.x - ax) * dx + (p.y - ay) * dy) / len2));
    const [qx, qy] = [ax + t * dx, ay + t * dy];
    const d = Math.hypot(p.x - qx, p.y - qy);
    if (d < best) {
      best = d;
      // East-north axes: positive cross product is to the left of the direction of travel
      signed = dx * (p.y - qy) - dy * (p.x - qx) >= 0 ? d : -d;
    }
  }
  return signed;
}

// The driver's line against the reference's at each place: + towards the inside of the corner (direction from
// cornerDirection), NaN where either lap has no position
export const insideOffsets = (driver: TelemetrySegment, reference: TelemetrySegment, grid: number[], direction: -1 | 0 | 1) =>
  grid.map((m) => (direction === 0 ? NaN : leftOfReference(driver, reference, m) * direction));

// The pedal findings: Lap Compare's events of each lap, and what they make (coasting, brake into the turn, the
// release)
export function pedalEvidence(driver: TelemetrySegment, reference: TelemetrySegment, fromM: number, toM: number): Evidence[] {
  const out: Evidence[] = [];
  const [de, re] = [eventsIn(driver, fromM, toM), eventsIn(reference, fromM, toM)];
  if (!de || !re) return out;
  const base = { fromM, toM };
  const add = (e: Omit<Evidence, 'fromM' | 'toM'>) => {
    if (e.driverValue === null && e.referenceValue === null) return;
    out.push({ ...base, ...e });
  };
  const place = (id: string, metric: EvidenceMetric, d: number | null, r: number | null) =>
    add({ id, metric, unit: 'position', driverValue: finiteOrNull(d), referenceValue: finiteOrNull(r), basis: 'measured', driverAtM: finiteOrNull(d), referenceAtM: finiteOrNull(r) });
  place('ev-brake-point', 'brakePoint', de.brakePoint, re.brakePoint);
  add({
    id: 'ev-peak-brake', metric: 'peakBrake', unit: 'pct', driverValue: de.peakBrake?.value ?? null, referenceValue: re.peakBrake?.value ?? null, basis: 'measured',
    driverAtM: de.peakBrake?.pct ?? null, referenceAtM: re.peakBrake?.pct ?? null,
  });
  place('ev-brake-release', 'brakeRelease', de.brakeRelease, re.brakeRelease);
  place('ev-throttle-pickup', 'throttlePickup', de.throttlePickup, re.throttlePickup);
  place('ev-full-throttle', 'fullThrottle', de.fullThrottle, re.fullThrottle);
  // Neither pedal between the brake coming off and the throttle going back on
  const coast = (e: LapEvents) => (e.brakeRelease !== null && e.throttlePickup !== null ? Math.max(0, e.throttlePickup - e.brakeRelease) : null);
  add({ id: 'ev-coast', metric: 'coastDistance', unit: 'm', driverValue: coast(de), referenceValue: coast(re), basis: 'derived' });
  // The brake still on at turn-in, and how long it takes to come off from its peak
  const brakeAt = (seg: TelemetrySegment, e: LapEvents) => (e.turnIn !== null ? finiteOrNull(valueAt(seg, seg.brake, e.turnIn)) : null);
  add({
    id: 'ev-brake-at-turn-in', metric: 'brakeAtTurnIn', unit: 'pct', driverValue: brakeAt(driver, de), referenceValue: brakeAt(reference, re), basis: 'measured',
    driverAtM: de.turnIn, referenceAtM: re.turnIn,
  });
  add({ id: 'ev-trail-brake', metric: 'trailBrakeDistance', unit: 'm', driverValue: trailBrakeDistance(driver, fromM, toM), referenceValue: trailBrakeDistance(reference, fromM, toM), basis: 'derived' });
  const release = (seg: TelemetrySegment, e: LapEvents) =>
    e.peakBrake && e.brakeRelease !== null ? finiteOrNull(timeAtDistance(seg, e.brakeRelease) - timeAtDistance(seg, e.peakBrake.pct)) : null;
  add({ id: 'ev-release-time', metric: 'releaseTime', unit: 's', driverValue: release(driver, de), referenceValue: release(reference, re), basis: 'derived' });
  return out;
}

// The driver's line against the reference's at the reference's turn-in, apex and the end of the area, and where they
// were furthest apart. The reference's offset from its own line is 0 by definition
export function lineEvidence(driver: TelemetrySegment, reference: TelemetrySegment, fromM: number, toM: number): Evidence[] {
  if (!driver.available.position || !reference.available.position) return [];
  const direction = cornerDirection(reference, fromM, toM);
  if (direction === 0) return [];
  const re = eventsIn(reference, fromM, toM);
  const at = (m: number) => finiteOrNull(leftOfReference(driver, reference, m) * direction);
  const out: Evidence[] = [];
  const add = (id: string, m: number | null) => {
    if (m === null) return;
    const value = at(m);
    if (value === null) return;
    out.push({ id, metric: 'lineOffset', unit: 'offset', driverValue: value, referenceValue: 0, fromM, toM, basis: 'measured', driverAtM: m, referenceAtM: m });
  };
  add('ev-line-turn-in', re?.turnIn ?? fromM);
  add('ev-line-apex', re?.apex?.pct ?? peakSteering(reference, fromM, toM)?.atM ?? (fromM + toM) / 2);
  add('ev-line-exit', toM);
  const grid = sharedDistanceGrid(driver, reference, 1).filter((m) => m >= fromM && m <= toM);
  let best: number | null = null;
  let bestValue = 0;
  for (const m of grid) {
    const v = at(m);
    if (v !== null && Math.abs(v) > Math.abs(bestValue)) [best, bestValue] = [m, v];
  }
  add('ev-line-max', best);
  return out;
}

// Each lap's time through the reference's corner phases (braking, turn-in, apex, exit), both laps over the same
// stretches of track; thirds of the area (entry, middle, end) when the reference doesn't brake into an apex there
export function phaseEvidence(driver: TelemetrySegment, reference: TelemetrySegment, fromM: number, toM: number): Evidence[] {
  const re = eventsIn(reference, fromM, toM);
  let phases: { id: PhaseId; start: number; end: number }[] = re ? cornerPhases(re, toM) : [];
  if (phases.length < 2) {
    const third = (toM - fromM) / 3;
    phases = [
      { id: 'entry', start: fromM, end: fromM + third },
      { id: 'middle', start: fromM + third, end: fromM + 2 * third },
      { id: 'end', start: fromM + 2 * third, end: toM },
    ];
  }
  const span = (seg: TelemetrySegment, a: number, b: number) => finiteOrNull(timeAtDistance(seg, b) - timeAtDistance(seg, a));
  return phases.map((p) => ({
    id: `ev-phase-${p.id.toLowerCase()}`,
    metric: 'phaseTime' as const,
    unit: 's' as const,
    driverValue: span(driver, p.start, p.end),
    referenceValue: span(reference, p.start, p.end),
    fromM: p.start,
    toM: p.end,
    basis: 'measured' as const,
    phase: p.id,
  }));
}

// Everything every lesson template can use, over the focus area itself. Ids are stable and unique
export function lessonEvidence(driver: TelemetrySegment, reference: TelemetrySegment, fromM: number, toM: number): Evidence[] {
  return [
    ...steeringEvidence(driver, reference, fromM, toM),
    ...pedalEvidence(driver, reference, fromM, toM),
    ...lineEvidence(driver, reference, fromM, toM),
    ...phaseEvidence(driver, reference, fromM, toM),
  ];
}
