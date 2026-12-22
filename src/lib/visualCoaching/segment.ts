// Visual Coaching's normalized telemetry (docs/visual-coaching.md): one lap's stretch of track around a focus area,
// on the lap's own samples, in one set of units, whatever the lap came from (a collector lap, or an Expert
// Reference's 60 Hz CSV, both read by lapSamplesFromText). Pure, no I/O, so the server, the browser and the tests share
// it.
//
// Nothing is smoothed or invented: each array is the lap file's value at its own sample, converted only in units
// (steering radians to degrees). A channel the file doesn't have stays NaN and is reported missing, never 0.
// Distances are along the lap by LapDistPct times Track Data's length, so two laps of the same layout line up by
// where they are on the track (the distance-aligned comparison), and times are each lap's own elapsed time from the
// segment's start line (the time-aligned one).

import { areaSpan, type LapSamples } from '../lapData.ts';

export type SegmentSource = 'driver' | 'reference';

// The channels a segment can carry. `position` is the car's place on the earth (Lat/Lon), projected to meters
export const SEGMENT_CHANNELS = ['speed', 'brake', 'throttle', 'steering', 'gear', 'position'] as const;
export type SegmentChannel = (typeof SEGMENT_CHANNELS)[number];

export type SegmentQuality = {
  samples: number;
  // Largest distance between two consecutive samples (m): a hole in the data shows here
  maxGapM: number;
  // Share of samples (0-1) with a finite value, per channel
  coverage: Record<SegmentChannel, number>;
  missing: SegmentChannel[];
  // 0-1: the share of the channels the lessons use most that are present throughout, less for large gaps
  score: number;
};

export type TelemetrySegment = {
  source: SegmentSource;
  // Meters along the lap from the segment's start line, and seconds from crossing it (the first sample can be a
  // little before it, so slightly negative)
  dist: number[];
  time: number[];
  speed: number[]; // m/s
  brake: number[]; // 0-1
  throttle: number[]; // 0-1, as recorded (downshift blips included)
  steering: number[]; // steering wheel angle in degrees, + to the left (iRacing's convention)
  gear: number[];
  // Meters east and north of the comparison's shared origin (NaN without positions)
  x: number[];
  y: number[];
  available: Record<SegmentChannel, boolean>;
  // The segment's length along the track (m) and the lap's time through it (s)
  lengthM: number;
  seconds: number;
  quality: SegmentQuality;
  // Where the segment lies in the lap's samples, so the raw data it came from can always be found again
  rawIndex: { from: number; to: number };
};

export type Origin = { lat: number; lon: number };

const EARTH_RADIUS_M = 6371008.8;
const DEG = Math.PI / 180;
// A channel present on at least this share of samples counts as available
const MIN_COVERAGE = 0.95;

const mod1 = (v: number) => ((v % 1) + 1) % 1;

// Meters east and north of an origin; over a corner's few hundred meters the flat projection is well inside a
// centimeter of the true distances
export function project(lat: number, lon: number, origin: Origin): [number, number] {
  return [
    (lon - origin.lon) * DEG * EARTH_RADIUS_M * Math.cos(origin.lat * DEG),
    (lat - origin.lat) * DEG * EARTH_RADIUS_M,
  ];
}

// The first sample with a position in the lap's stretch [start, end] (lap positions), as the comparison's origin
export function originOf(samples: LapSamples, startPct: number, endPct: number): Origin | null {
  const span = areaSpan(samples.pcts, mod1(startPct), mod1(endPct));
  if (!span) return null;
  for (let i = Math.max(0, Math.floor(span.startIndex)); i <= Math.min(samples.pcts.length - 1, Math.ceil(span.endIndex)); i++) {
    if (Number.isFinite(samples.lats[i]) && Number.isFinite(samples.lons[i])) return { lat: samples.lats[i], lon: samples.lons[i] };
  }
  return null;
}

const coverageOf = (values: number[]) => (values.length ? values.filter(Number.isFinite).length / values.length : 0);

// The lap's samples from startPct to endPct (lap positions 0-1; endPct before startPct wraps past the line), or null
// when the lap doesn't cover them. lengthM is Track Data's length of the layout.
export function segmentFromLap(
  samples: LapSamples,
  lapSeconds: number,
  { source, startPct, endPct, lengthM, origin }: { source: SegmentSource; startPct: number; endPct: number; lengthM: number; origin: Origin | null }
): TelemetrySegment | null {
  const n = samples.pcts.length;
  if (n < 2 || !(lapSeconds > 0) || !(lengthM > 0)) return null;
  const [start, end] = [mod1(startPct), mod1(endPct)];
  const span = areaSpan(samples.pcts, start, end);
  if (!span) return null;
  const { startIndex, endIndex, shift } = span;
  const from = Math.max(0, Math.floor(startIndex));
  const to = Math.min(n - 1, Math.ceil(endIndex));
  if (to - from < 2) return null;
  const dt = lapSeconds / n;
  const out: TelemetrySegment = {
    source,
    dist: [], time: [], speed: [], brake: [], throttle: [], steering: [], gear: [], x: [], y: [],
    available: {} as Record<SegmentChannel, boolean>,
    lengthM: ((end <= start ? end + 1 : end) - start) * lengthM,
    seconds: (endIndex - startIndex) * dt,
    quality: {} as SegmentQuality,
    rawIndex: { from, to },
  };
  for (let i = from; i <= to; i++) {
    out.dist.push((samples.pcts[i] - shift - start) * lengthM);
    out.time.push((i - startIndex) * dt);
    out.speed.push(samples.speeds[i]);
    out.brake.push(samples.brakes[i]);
    out.throttle.push(samples.throttles[i]);
    out.steering.push(samples.steerings[i] / DEG);
    out.gear.push(samples.gears[i]);
    const [lat, lon] = [samples.lats[i], samples.lons[i]];
    if (origin && Number.isFinite(lat) && Number.isFinite(lon)) {
      const [x, y] = project(lat, lon, origin);
      out.x.push(x);
      out.y.push(y);
    } else {
      out.x.push(NaN);
      out.y.push(NaN);
    }
  }
  const coverage = {
    speed: coverageOf(out.speed),
    brake: coverageOf(out.brake),
    throttle: coverageOf(out.throttle),
    steering: coverageOf(out.steering),
    gear: coverageOf(out.gear),
    position: coverageOf(out.x),
  } satisfies Record<SegmentChannel, number>;
  for (const channel of SEGMENT_CHANNELS) out.available[channel] = coverage[channel] >= MIN_COVERAGE;
  let maxGapM = 0;
  for (let i = 1; i < out.dist.length; i++) maxGapM = Math.max(maxGapM, out.dist[i] - out.dist[i - 1]);
  const core: SegmentChannel[] = ['speed', 'brake', 'throttle', 'steering', 'position'];
  // A gap of more than 10 m (about 0.2 s at racing speed) makes a corner's inputs hard to trust
  const gapPenalty = maxGapM > 10 ? 0.5 : maxGapM > 5 ? 0.85 : 1;
  out.quality = {
    samples: out.dist.length,
    maxGapM,
    coverage,
    missing: SEGMENT_CHANNELS.filter((c) => !out.available[c]),
    score: (core.filter((c) => out.available[c]).length / core.length) * gapPenalty,
  };
  return out;
}
