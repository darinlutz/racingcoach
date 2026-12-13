// The 3D Virtual Circuit's first guess at a layout's curbs, runoff and barriers from the track line alone
// (docs/virtual-circuit.md): the corners are found from the line's curvature, curbs go on each corner's inside at
// the apex and its outside at the exit, gravel traps outside slow corners, paved runoff outside fast ones, tire walls
// behind the gravel and Armco elsewhere. Every entry is provenance 'provisional': it looks like a circuit, but where the
// real curbs and runoff are is for Track Studio (or a person with the venue's plans) to correct, and a configuration's
// explicit lists replace these. Pure; tested by scripts/virtual-circuit.test.mjs. The future AI Track Builder starts
// from this too.

import type { TrackLine } from './centerline.ts';
import type { BarrierDef, CurbDef, LapRange, RunoffDef } from './types.ts';

export type Corner = LapRange & {
  sign: 1 | -1; // +1 a left-hander
  minRadius: number; // m
  lengthMeters: number;
};

// A corner is where the radius stays under this
const CORNER_RADIUS = 160;
// Shorter than this it's a kink, not a corner
const MIN_CORNER_METERS = 18;
// Corners closer than this along the lap are one (a chicane's two halves stay apart: they turn opposite ways)
const MERGE_METERS = 12;

const wrap = (pct: number) => ((pct % 1) + 1) % 1;

export function findCorners(line: TrackLine, radius = CORNER_RADIUS): Corner[] {
  const n = line.samples.length;
  const step = line.length / n;
  const sign = (k: number) => {
    const c = line.samples[k].curvature;
    return Math.abs(c) > 1 / radius ? (c > 0 ? 1 : -1) : 0;
  };
  // Start somewhere that isn't in a corner, so a corner across the line isn't split
  let start = 0;
  while (start < n && sign(start) !== 0) start++;
  if (start === n) return [];
  const runs: { from: number; to: number; sign: 1 | -1 }[] = [];
  let current: { from: number; to: number; sign: 1 | -1 } | null = null;
  for (let k = 0; k <= n; k++) {
    const i = (start + k) % n;
    const s = k === n ? 0 : sign(i);
    if (current && s === current.sign) {
      current.to = start + k;
      continue;
    }
    if (current) runs.push(current);
    current = s !== 0 ? { from: start + k, to: start + k, sign: s as 1 | -1 } : null;
  }
  // Merge runs of the same sign a few meters apart
  const merged: typeof runs = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && last.sign === run.sign && (run.from - last.to) * step <= MERGE_METERS) last.to = run.to;
    else merged.push({ ...run });
  }
  return merged
    .filter((run) => (run.to - run.from + 1) * step >= MIN_CORNER_METERS)
    .map((run) => {
      let maxCurvature = 0;
      for (let k = run.from; k <= run.to; k++) maxCurvature = Math.max(maxCurvature, Math.abs(line.samples[k % n].curvature));
      return {
        from: wrap(run.from / n),
        to: wrap((run.to + 1) / n),
        sign: run.sign,
        minRadius: 1 / maxCurvature,
        lengthMeters: (run.to - run.from + 1) * step,
      };
    });
}

// A share of the lap a number of meters on from pct
const ahead = (line: TrackLine, pct: number, meters: number) => wrap(pct + meters / line.length);

export function autoCurbs(line: TrackLine, corners = findCorners(line)): CurbDef[] {
  const curbs: CurbDef[] = [];
  for (const corner of corners) {
    const span = corner.lengthMeters;
    // Inside at the apex: the middle of the corner
    curbs.push({
      from: ahead(line, corner.from, span * 0.25),
      to: ahead(line, corner.from, span * 0.8),
      side: 'cornerInside',
      provenance: 'provisional',
    });
    // Outside on the exit, running on past the corner
    curbs.push({
      from: ahead(line, corner.from, span * 0.7),
      to: ahead(line, corner.to, Math.min(40, span * 0.4)),
      side: 'cornerOutside',
      provenance: 'provisional',
    });
    // Outside on the entry of slower corners
    if (corner.minRadius < 70) {
      curbs.push({ from: ahead(line, corner.from, -15), to: ahead(line, corner.from, span * 0.15), side: 'cornerOutside', provenance: 'provisional' });
    }
  }
  return curbs;
}

export function autoRunoff(line: TrackLine, corners = findCorners(line)): RunoffDef[] {
  const runoff: RunoffDef[] = [];
  for (const corner of corners) {
    const from = ahead(line, corner.from, -25);
    const to = ahead(line, corner.to, 45);
    if (corner.minRadius < 90) {
      runoff.push({ from, to, side: 'cornerOutside', surface: 'gravel', inner: 3, outer: 26, provenance: 'provisional' });
      runoff.push({ from, to, side: 'cornerOutside', surface: 'concrete', inner: 0, outer: 3, provenance: 'provisional' });
    } else {
      runoff.push({ from, to, side: 'cornerOutside', surface: 'concrete', inner: 0, outer: 9, provenance: 'provisional' });
    }
  }
  return runoff;
}

export function autoBarriers(line: TrackLine, corners = findCorners(line)): BarrierDef[] {
  const barriers: BarrierDef[] = [];
  for (const corner of corners) {
    const from = ahead(line, corner.from, -25);
    const to = ahead(line, corner.to, 45);
    if (corner.minRadius < 90) {
      barriers.push({ from, to, side: 'cornerOutside', kind: 'tires', offset: 28, height: 0.9, provenance: 'provisional' });
      barriers.push({ from, to, side: 'cornerOutside', kind: 'fence', offset: 29.5, height: 4, provenance: 'provisional' });
    } else {
      barriers.push({ from, to, side: 'cornerOutside', kind: 'armco', offset: 14, height: 0.75, provenance: 'provisional' });
    }
  }
  return barriers;
}
