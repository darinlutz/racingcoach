// Distance-aligned and time-aligned reading of TelemetrySegments (docs/visual-coaching.md). Pure.
//
// Distance-aligned: both laps at the same place on the track, for comparing what the driver did there (steering,
// pedals, speed). Time-aligned: each lap at the same elapsed time since crossing the segment's start line, for
// showing how one gains or loses time. The two are never mixed: every frame says which it is.
//
// Continuous channels are interpolated linearly between the two samples around the place or instant; the gear is
// held from the sample at or before it, never interpolated.

import type { TelemetrySegment } from './segment.ts';

export type ComparisonMode = 'distance' | 'time';

export type Frame = {
  dist: number;
  time: number;
  speed: number;
  brake: number;
  throttle: number;
  steering: number;
  gear: number;
  x: number;
  y: number;
  // Compass bearing the car travels (radians clockwise from north), from its positions either side; NaN without
  heading: number;
  // The fractional sample index the frame was read at
  index: number;
};

// Fractional index where a non-decreasing series first reaches value, clamped to its ends
export function indexOf(series: number[], value: number): number {
  const last = series.length - 1;
  if (last < 0) return NaN;
  if (value <= series[0]) return 0;
  if (value >= series[last]) return last;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (series[mid] < value) lo = mid;
    else hi = mid;
  }
  const span = series[hi] - series[lo];
  return lo + (span > 0 ? (value - series[lo]) / span : 0);
}

const lerpAt = (values: number[], index: number) => {
  const lo = Math.floor(index);
  const hi = Math.min(lo + 1, values.length - 1);
  const f = index - lo;
  const [a, b] = [values[lo], values[hi]];
  if (!Number.isFinite(a) || !Number.isFinite(b)) return f < 0.5 ? a : b;
  return a + (b - a) * f;
};

// Samples either side used for the direction of travel
const HEADING_SPAN = 3;

function headingAt(seg: TelemetrySegment, index: number) {
  const i = Math.round(index);
  const a = Math.max(0, i - HEADING_SPAN);
  const b = Math.min(seg.x.length - 1, i + HEADING_SPAN);
  const [dx, dy] = [seg.x[b] - seg.x[a], seg.y[b] - seg.y[a]];
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return NaN;
  return Math.atan2(dx, dy);
}

export function frameAtIndex(seg: TelemetrySegment, index: number): Frame {
  const i = Math.min(Math.max(index, 0), seg.dist.length - 1);
  return {
    dist: lerpAt(seg.dist, i),
    time: lerpAt(seg.time, i),
    speed: lerpAt(seg.speed, i),
    brake: lerpAt(seg.brake, i),
    throttle: lerpAt(seg.throttle, i),
    steering: lerpAt(seg.steering, i),
    gear: seg.gear[Math.floor(i)],
    x: lerpAt(seg.x, i),
    y: lerpAt(seg.y, i),
    heading: headingAt(seg, i),
    index: i,
  };
}

export const frameAtDistance = (seg: TelemetrySegment, meters: number) => frameAtIndex(seg, indexOf(seg.dist, meters));
export const frameAtTime = (seg: TelemetrySegment, seconds: number) => frameAtIndex(seg, indexOf(seg.time, seconds));

// The lap's elapsed time when it reached a distance
export const timeAtDistance = (seg: TelemetrySegment, meters: number) => lerpAt(seg.time, indexOf(seg.dist, meters));

// How far behind the reference the driver is at a distance (s): + slower, - faster
export const deltaAtDistance = (driver: TelemetrySegment, reference: TelemetrySegment, meters: number) =>
  timeAtDistance(driver, meters) - timeAtDistance(reference, meters);

// Evenly spaced distances over the stretch both laps cover, every stepM meters, both ends included
export function sharedDistanceGrid(a: TelemetrySegment, b: TelemetrySegment, stepM = 1): number[] {
  const from = Math.max(0, a.dist[0], b.dist[0]);
  const to = Math.min(a.dist[a.dist.length - 1], b.dist[b.dist.length - 1]);
  if (!(to > from)) return [];
  const count = Math.max(2, Math.floor((to - from) / stepM) + 1);
  return Array.from({ length: count }, (_, i) => from + (i / (count - 1)) * (to - from));
}

// A channel's values at each grid distance
export function channelOnGrid(seg: TelemetrySegment, channel: 'speed' | 'brake' | 'throttle' | 'steering' | 'time', grid: number[]): number[] {
  const values = seg[channel];
  return grid.map((d) => lerpAt(values, indexOf(seg.dist, d)));
}
