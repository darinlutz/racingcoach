// First-pass pit buildings, stands, bridges and signs from the measured line (docs/virtual-circuit.md). Every
// placement is provisional for Track Studio review. Pure; tested by scripts/virtual-circuit.test.mjs.

import { findCorners } from './autoLayout.ts';
import type { TrackLine } from './centerline.ts';
import type { EnvironmentObject, PitRoadDef, Side } from './types.ts';
import { withinRange } from './pitRoad.ts';

const wrap = (pct: number) => ((pct % 1) + 1) % 1;
const mid = (from: number, to: number) => wrap(from + wrap(to - from) / 2);

function signLabel(name: string) {
  const word = name.replace(/\s*\(.*$/, '').trim().split(/\s+/)[0]?.toUpperCase() ?? 'CIRCUIT';
  return word.slice(0, 12);
}

function straights(line: TrackLine, minMeters = 180) {
  const n = line.samples.length;
  const step = line.length / n;
  const runs: { from: number; to: number; length: number }[] = [];
  let start = 0;
  const bent = (i: number) => Math.abs(line.samples[i].curvature) > 1 / 220;
  while (start < n && bent(start)) start++;
  if (start === n) return runs;
  let current: { from: number; to: number } | null = null;
  for (let k = 0; k <= n; k++) {
    const i = (start + k) % n;
    const turn = k === n || bent(i);
    if (!turn) {
      current ??= { from: start + k, to: start + k };
      current.to = start + k;
      continue;
    }
    if (current) {
      const length = (current.to - current.from + 1) * step;
      if (length >= minMeters) {
        runs.push({ from: wrap(current.from / n), to: wrap((current.to + 1) / n), length });
      }
    }
    current = null;
  }
  return runs.sort((a, b) => b.length - a.length);
}

// Footbridges where two stretches of the lap pass within 22 m of each other (overpasses, Dunlop-style crossings)
export function bridgeSites(line: TrackLine, limit = 3): number[] {
  const n = line.samples.length;
  const minSep = Math.max(8, Math.floor(n * 0.1));
  const hits: { pct: number; score: number }[] = [];
  for (let i = 0; i < n; i += 5) {
    const a = line.samples[i];
    for (let skip = minSep; skip < n - minSep; skip += 5) {
      const b = line.samples[(i + skip) % n];
      const dist = Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1]);
      if (dist > 22 || dist < 3) continue;
      const higher = a.position[2] >= b.position[2] ? a : b;
      hits.push({ pct: higher.pct, score: (22 - dist) + Math.abs(a.position[2] - b.position[2]) });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  const picked: number[] = [];
  for (const hit of hits) {
    if (picked.some((pct) => Math.min(wrap(pct - hit.pct), wrap(hit.pct - pct)) < 0.04)) continue;
    picked.push(Number(hit.pct.toFixed(4)));
    if (picked.length >= limit) break;
  }
  return picked;
}

export function autoVenueObjects(line: TrackLine, pit: PitRoadDef | undefined, name: string): EnvironmentObject[] {
  const objects: EnvironmentObject[] = [];
  const add = (object: Omit<EnvironmentObject, 'provenance'>) =>
    objects.push({ ...object, provenance: 'provisional' });
  const pitSide: Side = pit?.side ?? 'inside';
  const standSide: Side = pitSide === 'left' || pitSide === 'inside' ? 'outside' : pitSide === 'right' || pitSide === 'outside' ? 'inside' : 'outside';
  const pitMid = pit ? mid(pit.from, pit.to) : 0.02;
  add({ id: 'start-gantry', asset: 'gantry', at: { pct: 0.002, side: pitSide, offset: 0 } });
  if (pit) {
    add({ id: 'pit-building', asset: 'pitBuilding', at: { pct: pitMid, side: pitSide, offset: 24 }, scale: [1.6, 1, 1] });
    add({ id: 'paddock-garages', asset: 'garageRow', at: { pct: wrap(pitMid + 0.015), side: pitSide, offset: 70 }, scale: [1.2, 1, 1] });
    add({ id: 'control-tower', asset: 'controlTower', at: { pct: wrap(pit.lane.from), side: pitSide, offset: 40 } });
    add({ id: 'main-grandstand-a', asset: 'grandstand', at: { pct: wrap(pitMid - 0.012), side: standSide, offset: 16 }, scale: [1.3, 0.9, 1] });
    add({ id: 'main-grandstand-b', asset: 'grandstand', at: { pct: wrap(pitMid + 0.012), side: standSide, offset: 16 }, scale: [1.2, 0.9, 1] });
    add({ id: 'sign-pit', asset: 'billboard', at: { pct: wrap(pit.from - 0.004), side: pitSide, offset: 26 }, label: 'PIT ENTRY' });
  } else {
    add({ id: 'main-grandstand', asset: 'grandstand', at: { pct: 0.01, side: 'outside', offset: 16 } });
  }
  add({ id: 'sign-venue', asset: 'billboard', at: { pct: 0.96, side: standSide, offset: 10 }, label: signLabel(name) });
  const corners = findCorners(line);
  corners.slice(0, 4).forEach((corner, index) => {
    const pct = wrap(corner.from + (corner.lengthMeters * 0.5) / line.length);
    if (pit && withinRange(pct, pit)) return;
    add({
      id: `stand-corner-${index + 1}`,
      asset: 'bleachers',
      at: { pct, side: 'outside', offset: corner.minRadius < 90 ? 32 : 22 },
      scale: [1.1, 0.85, 0.9],
    });
  });
  straights(line).slice(0, 2).forEach((run, index) => {
    const pct = mid(run.from, run.to);
    if (Math.min(wrap(pct - 0.002), wrap(0.002 - pct)) < 0.05) return;
    if (pit && withinRange(pct, pit)) return;
    add({ id: `stand-straight-${index + 1}`, asset: 'bleachers', at: { pct, side: 'outside', offset: 22 }, scale: [1.2, 0.85, 0.9] });
  });
  bridgeSites(line).forEach((pct, index) => {
    add({ id: `bridge-${index + 1}`, asset: 'bridge', at: { pct, side: 'inside', offset: 0 } });
  });
  add({ id: 'tent-1', asset: 'tent', at: { pct: wrap(pitMid + 0.03), side: pitSide, offset: 55 }, scale: [1.4, 1.4, 1], minQuality: 'medium' });
  return objects;
}
