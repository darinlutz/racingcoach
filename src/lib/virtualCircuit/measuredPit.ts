// Measured pit road and pit lane from a driven lap (docs/virtual-circuit.md). Pure; no I/O.
//
// Pit road (from / to): where the car left and rejoined the racing line, from its Lat/Lon against Track Data's
// outline. Pit lane (lane.from / lane.to): iRacing's OnPitRoad (ACC/AC isInPitLane) rising and falling edges,
// sent by the collector. PlayerCarInPitStall / isInPit is the box and is not these four percentages.

import { headingAt, outlineGeometry, pointAt, toLocal, type LatLon } from '../liveMap3d.ts';
import { laneWithinRoad, rangeSpan, wrapPct } from './pitRoad.ts';
import type { PitRoadDef } from './types.ts';

const round = (pct: number) => Number(wrapPct(pct).toFixed(4));

export type PitLaneFlags = { entryPct?: number | null; exitPct?: number | null };

export type MeasuredPit = {
  from?: number;
  to?: number;
  side?: 'left' | 'right';
  lane?: { from?: number; to?: number };
};

export type PitSample = { pct: number; lat: number; lon: number };

const MIN_ROAD = 0.03;
const MAX_ROAD = 0.24;
const ENTER_METERS = 7;
const EXIT_METERS = 4.5;

const pctOk = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

export function measuredPitComplete(pit: MeasuredPit | null | undefined): pit is MeasuredPit & {
  from: number; to: number; side: 'left' | 'right'; lane: { from: number; to: number };
} {
  if (!pit || !pctOk(pit.from) || !pctOk(pit.to) || (pit.side !== 'left' && pit.side !== 'right')) return false;
  const span = rangeSpan({ from: pit.from, to: pit.to });
  if (span < MIN_ROAD || span > MAX_ROAD) return false;
  const lane = pit.lane;
  if (!lane || !pctOk(lane.from) || !pctOk(lane.to)) return false;
  return laneWithinRoad({
    from: pit.from, to: pit.to, side: pit.side, offset: 9, width: 12, blend: 40, lane: { from: lane.from, to: lane.to },
    provenance: 'measured',
  });
}

export function mergeMeasuredPit(existing: MeasuredPit | null | undefined, incoming: MeasuredPit): MeasuredPit {
  const next: MeasuredPit = {
    from: existing?.from ?? incoming.from,
    to: existing?.to ?? incoming.to,
    side: existing?.side ?? incoming.side,
    lane: {
      from: existing?.lane?.from ?? incoming.lane?.from,
      to: existing?.lane?.to ?? incoming.lane?.to,
    },
  };
  if (next.lane?.from == null && next.lane?.to == null) delete next.lane;
  return next;
}

export function pitLaneFromFlags(flags: PitLaneFlags): MeasuredPit {
  const lane: { from?: number; to?: number } = {};
  if (pctOk(flags.entryPct)) lane.from = round(flags.entryPct);
  if (pctOk(flags.exitPct)) lane.to = round(flags.exitPct);
  return Object.keys(lane).length ? { lane } : {};
}

// Signed meters left of the racing line at this lap percentage (positive = left of travel)
export function lateralOffsetMeters(origin: LatLon, points: [number, number][], headingDeg: number, lat: number, lon: number, pct: number): number {
  const [x, y] = toLocal(origin, [lat, lon]);
  const [tx, ty] = pointAt(points, pct);
  const heading = (headingDeg * Math.PI) / 180;
  const leftX = -Math.sin(heading);
  const leftY = Math.cos(heading);
  return (x - tx) * leftX + (y - ty) * leftY;
}

// A lap's pit road from the car's position. Pit road often crosses the start/finish line, so a pit stop is split
// over two lap files: the in-lap ends inside pit road (only its entry is real; its end is where the lap ended) and the
// out lap starts there (only its exit is real; its start is the pit stall or the line). So a run of samples off the
// racing line gives both ends only when it starts and ends inside the lap (or wraps: a lap that both starts and ends
// in the pits); one ending with the lap gives the entry alone, one starting with it the exit alone
// (mergeMeasuredPit puts the two together).
export function pitRoadFromPositions(outline: LatLon[], samples: PitSample[]): MeasuredPit {
  const geometry = outlineGeometry(outline);
  if (!geometry) return {};
  const flags: Flag[] = [];
  let off = false;
  for (const sample of samples) {
    if (!Number.isFinite(sample.pct) || !Number.isFinite(sample.lat) || !Number.isFinite(sample.lon)) continue;
    if (sample.lat === 0 && sample.lon === 0) continue;
    const pct = wrapPct(sample.pct);
    const heading = headingAt(geometry, pct);
    const left = lateralOffsetMeters(geometry.origin, geometry.points, heading, sample.lat, sample.lon, pct);
    const distance = Math.abs(left);
    if (!off && distance >= ENTER_METERS) off = true;
    else if (off && distance <= EXIT_METERS) off = false;
    flags.push({ pct, off, left });
  }
  if (flags.filter((f) => f.off).length < 8) return {};
  const runs = offRuns(flags);
  const sideOf = (run: Run): 'left' | 'right' => (run.leftSum >= 0 ? 'left' : 'right');
  const whole = runs.filter((run) => !run.atStart && !run.atEnd && run.span >= MIN_ROAD && run.span <= MAX_ROAD);
  if (whole.length) {
    const best = whole.reduce((a, b) => (b.span > a.span ? b : a));
    return { from: round(best.from), to: round(best.to), side: sideOf(best) };
  }
  const result: MeasuredPit = {};
  // In-lap: from where it left the racing line to the end of the lap, which can't be longer than pit road
  const entry = runs.find((run) => run.atEnd && !run.atStart && run.span <= MAX_ROAD);
  if (entry) {
    result.from = round(entry.from);
    result.side = sideOf(entry);
  }
  // Out lap: from the start of the lap (the stall or the line) to where it rejoined
  const exit = runs.find((run) => run.atStart && !run.atEnd && run.span <= MAX_ROAD);
  if (exit) {
    result.to = round(exit.to);
    result.side ??= sideOf(exit);
  }
  return result;
}

type Flag = { pct: number; off: boolean; left: number };
type Run = { from: number; to: number; span: number; leftSum: number; atStart: boolean; atEnd: boolean };

function offRuns(flags: Flag[]): Run[] {
  const runs: Run[] = [];
  let start: number | null = null;
  let startIndex = 0;
  let leftSum = 0;
  const close = (end: number, atEnd: boolean) => {
    if (start == null) return;
    runs.push({ from: start, to: end, span: rangeSpan({ from: start, to: end }), leftSum, atStart: startIndex === 0, atEnd });
    start = null;
    leftSum = 0;
  };
  for (let i = 0; i < flags.length; i++) {
    const previous = i === 0 ? false : flags[i - 1].off;
    if (flags[i].off) {
      if (!previous) {
        start = flags[i].pct;
        startIndex = i;
      }
      leftSum += flags[i].left;
    } else if (previous) close(flags[i].pct, false);
  }
  if (start != null) close(flags[flags.length - 1].pct, true);
  // A lap that starts and ends in the pits: its last run and its first are one pass through pit road
  if (runs.length >= 2 && runs[0].atStart && runs[runs.length - 1].atEnd) {
    const first = runs[0];
    const last = runs[runs.length - 1];
    const merged: Run = {
      from: last.from,
      to: first.to,
      span: rangeSpan({ from: last.from, to: first.to }),
      leftSum: first.leftSum + last.leftSum,
      atStart: false,
      atEnd: false,
    };
    return [merged, ...runs.slice(1, -1)];
  }
  return runs;
}

export function withMeasuredPit(base: PitRoadDef, measured: MeasuredPit): PitRoadDef | null {
  if (!measuredPitComplete(measured)) return null;
  const pit: PitRoadDef = {
    ...base,
    from: measured.from,
    to: measured.to,
    side: measured.side,
    lane: { from: measured.lane.from, to: measured.lane.to },
    provenance: 'measured',
  };
  return laneWithinRoad(pit) ? pit : null;
}

export function pitDefFromMeasured(lineLength: number, measured: MeasuredPit | null | undefined, fallback: PitRoadDef): PitRoadDef {
  const applied = measured ? withMeasuredPit({
    ...fallback,
    blend: Math.round(Math.max(20, Math.min(140, rangeSpan(fallback) * lineLength * 0.3))),
  }, measured) : null;
  return applied ?? fallback;
}

// The median of lap percentages near one another, taken round the start/finish line
export function circularMedian(values: number[]): number | null {
  if (!values.length) return null;
  const anchor = values[0];
  const offsets = values.map((v) => {
    const d = wrapPct(v - anchor);
    return d > 0.5 ? d - 1 : d;
  }).sort((a, b) => a - b);
  const mid = offsets.length >> 1;
  const median = offsets.length % 2 ? offsets[mid] : (offsets[mid - 1] + offsets[mid]) / 2;
  return Number(wrapPct(anchor + median).toFixed(4));
}
