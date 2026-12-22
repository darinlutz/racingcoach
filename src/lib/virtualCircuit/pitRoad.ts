// Pit road and pit lane on the 3D Virtual Circuit (docs/virtual-circuit.md, types.ts' PitRoadDef). Pure, no React or
// three.js; tested by scripts/virtual-circuit.test.mjs.
//
// - Geometry: where pit road's edges are at a lap position, starting under the track at its entry and exit points and
//   easing out from the track's edge over `blend` at each end, so the two surfaces join.
// - Cars: where a car on pit road sits across it. Live telemetry says only whether a car is on pit road (iRacing's
//   OnPitRoad / CarIdxOnPitRoad) and its lap position, so the side is a rule, not a measurement: moving, the half
//   nearest the race track; stopped in the pit lane, the far half (by the garages).
// - Proposals: a pit road for a layout without one, by geometry rules (the straight round the start/finish line), or
//   checked from what the AI Track Builder suggested.
// - Older layouts saved a single `pitLane` (now pit road); `withPitRoad` turns one into a pit road with its lane.

import { poseAt, poser, sideSign, type TrackLine } from './centerline.ts';
import type { Corner } from './autoLayout.ts';
import type { LapRange, PitRoadDef, Side, VirtualCircuitConfig } from './types.ts';

export const wrapPct = (pct: number) => ((pct % 1) + 1) % 1;
export const rangeSpan = (range: LapRange) => wrapPct(range.to - range.from);
export const withinRange = (pct: number, range: LapRange) => wrapPct(pct - range.from) <= rangeSpan(range);

// The pit lane starts after pit road does and ends before (or where) it ends
export function laneWithinRoad(pit: PitRoadDef): boolean {
  const road = rangeSpan(pit);
  const start = wrapPct(pit.lane.from - pit.from);
  const end = wrapPct(pit.lane.to - pit.from);
  return rangeSpan(pit.lane) > 0 && start < end && end <= road + 1e-9;
}

// How far pit road has moved out from the track (0 where it leaves or rejoins it, 1 fully apart); 0 off pit road
export function pitFade(line: TrackLine, pit: PitRoadDef, pct: number): number {
  if (!withinRange(pct, pit)) return 0;
  const into = wrapPct(pct - pit.from) * line.length;
  const total = rangeSpan(pit) * line.length;
  return Math.max(0, Math.min(1, into / pit.blend, (total - into) / pit.blend));
}

const smooth = (t: number) => t * t * (3 - 2 * t);

// Intersect the local track cross-section with the chord through the two track edges.
const linePosers = new WeakMap<TrackLine, ReturnType<typeof poser>>();
function straightEdges(line: TrackLine, pit: PitRoadDef, pct: number): [number, number] {
  let at = linePosers.get(line);
  if (!at) linePosers.set(line, at = poser(line));
  const sign = sideSign(line, pit.side);
  const endpoint = (p: number) => {
    const pose = at(p);
    return [pose.position[0] + sign * pose.left[0] * pose.width / 2,
      pose.position[1] + sign * pose.left[1] * pose.width / 2];
  };
  const [ax, ay] = endpoint(pit.from);
  const [bx, by] = endpoint(pit.to);
  const pose = at(pct);
  const dx = bx - ax, dy = by - ay;
  const length = Math.hypot(dx, dy);
  const projection = sign * (pose.left[1] * dx - pose.left[0] * dy);
  // A cross-section parallel to a degenerate or badly placed chord has no stable intersection.
  if (Math.abs(projection) <= length * 0.05) return [pose.width / 2, pose.width / 2 + pit.width];
  const center = ((ax - pose.position[0]) * -dy + (ay - pose.position[1]) * dx) / projection;
  const half = pit.width * length / (2 * Math.abs(projection));
  return [center - half, center + half];
}

// Where pit road's surface is at a lap position: [near, far] in meters from the track's centre line on its side.
// Where it leaves and rejoins the track (pit road's entry and exit points) it starts under the track itself, from
// inside the track's edge, and widens and moves out as it eases away, so the two surfaces meet with no gap and the
// track, drawn over it, hides where they overlap. Fully apart, it's `offset` beyond the track's edge, `width` wide
export function pitEdges(line: TrackLine, pit: PitRoadDef, pct: number, trackWidth: number): [number, number] {
  if (pit.straight) return straightEdges(line, pit, pct);
  const edge = trackWidth / 2;
  const e = smooth(pitFade(line, pit, pct));
  const overlap = Math.min(pit.width / 2, edge * 0.6);
  const near = edge + pit.offset * e - overlap * (1 - e);
  return [near, Math.max(near + 0.5, edge + (pit.offset + pit.width) * e)];
}

// The lane cars drive in: pit road's full width, eased out from the track's edge
function laneEdges(line: TrackLine, pit: PitRoadDef, pct: number, trackWidth: number): [number, number] {
  const near = trackWidth / 2 + pit.offset * pitFade(line, pit, pct);
  return [near, near + pit.width];
}

// A car on pit road: meters left (+) of the track's centre line, or null when the lap position isn't on pit road.
// Moving, the middle of the track-side half; stopped in the pit lane, the middle of the far half. Near pit road's
// ends the car eases across from the racing line, so it leaves and rejoins the track rather than jumping sideways
export function pitCarOffset(line: TrackLine, pit: PitRoadDef, pct: number, stopped: boolean): number | null {
  if (!withinRange(pct, pit)) return null;
  if (pit.straight) {
    const [near, far] = straightEdges(line, pit, pct);
    const lane = stopped && withinRange(pct, pit.lane) ? 0.75 : 0.25;
    return sideSign(line, pit.side) * (near + (far - near) * lane) * smooth(Math.min(1, pitFade(line, pit, pct) / 0.35));
  }
  const width = poseAt(line, pct).width;
  const fade = pitFade(line, pit, pct);
  const [near] = laneEdges(line, pit, pct, width);
  const farHalf = stopped && withinRange(pct, pit.lane);
  const across = near + pit.width * (farHalf ? 0.75 : 0.25);
  const t = Math.min(1, fade / 0.35);
  return sideSign(line, pit.side) * across * smooth(t);
}

// For the cars each frame: a car's offset across pit road and the turn of its path there (radians, + left)
export function pitPlacer(line: TrackLine, pit: PitRoadDef) {
  const step = 1.5 / line.length;
  return (pct: number, stopped: boolean): { offset: number; yaw: number } | null => {
    const offset = pitCarOffset(line, pit, pct, stopped);
    if (offset == null) return null;
    const ahead = pitCarOffset(line, pit, wrapPct(pct + step), stopped) ?? 0;
    const behind = pitCarOffset(line, pit, wrapPct(pct - step), stopped) ?? 0;
    return { offset, yaw: Math.atan((ahead - behind) / 3) };
  };
}

// An older layout's single pit lane is pit road; its lane is the stretch fully apart from the track
type LegacyPitLane = LapRange & { side: Side; offset: number; width: number; blend: number; provenance: PitRoadDef['provenance'] };
export function withPitRoad<Config extends VirtualCircuitConfig>(config: Config): Config {
  const legacy = (config as Config & { pitLane?: LegacyPitLane }).pitLane;
  if (config.pitRoad || !legacy) return config;
  const { pitLane: _old, ...rest } = config as Config & { pitLane?: LegacyPitLane };
  void _old;
  const inset = Math.min(0.01, rangeSpan(legacy) * 0.2);
  return { ...rest, pitRoad: { ...legacy, lane: { from: wrapPct(legacy.from + inset), to: wrapPct(legacy.to - inset) } } } as unknown as Config;
}

const round = (pct: number) => Number(wrapPct(pct).toFixed(4));
const MIN_ROAD = 0.03;
const MAX_ROAD = 0.16;

// A pit road by rules: on the inside of the straight through the start/finish line, entering after the corner before
// it and leaving before the corner after it (at most 16% of the lap, centred on the line when the straight is longer),
// with the pit lane inside it, 15% of pit road in from each end
export function rulesPitRoad(line: TrackLine, corners: Corner[], startFinish: number, side: Side = 'inside'): PitRoadDef {
  const lastBefore = corners.reduce<number | null>((best, corner) => {
    const end = wrapPct(startFinish - corner.to);
    return end < 0.5 && (best == null || end < best) ? end : best;
  }, null);
  const firstAfter = corners.reduce<number | null>((best, corner) => {
    const start = wrapPct(corner.from - startFinish);
    return start < 0.5 && (best == null || start < best) ? start : best;
  }, null);
  const before = Math.min(MAX_ROAD / 2, Math.max(MIN_ROAD / 2, (lastBefore ?? 0.08) - 0.005));
  const after = Math.min(MAX_ROAD / 2, Math.max(MIN_ROAD / 2, (firstAfter ?? 0.08) - 0.005));
  const from = wrapPct(startFinish - before);
  const to = wrapPct(startFinish + after);
  const span = before + after;
  const blend = Math.round(Math.max(20, Math.min(140, span * line.length * 0.3)));
  return {
    from: round(from), to: round(to), side, offset: 9, width: 12, blend,
    lane: { from: round(from + span * 0.15), to: round(to - span * 0.15) },
    provenance: 'provisional',
  };
}

// What the AI Track Builder may suggest: lap percentages (0-100) of the four points and the side
export type PitSuggestion = { side: 'left' | 'right'; roadEntry: number; laneStart: number; laneEnd: number; roadExit: number };

// The AI's suggestion as a pit road, or null when it's unusable (not round the start/finish line, out of order, too
// short or long): the caller then uses rulesPitRoad
export function suggestedPitRoad(line: TrackLine, suggestion: PitSuggestion | undefined, startFinish: number): PitRoadDef | null {
  if (!suggestion) return null;
  const pcts = [suggestion.roadEntry, suggestion.laneStart, suggestion.laneEnd, suggestion.roadExit].map(value => value / 100);
  if (pcts.some(value => !Number.isFinite(value) || value < 0 || value > 1)) return null;
  const [from, laneFrom, laneTo, to] = pcts.map(wrapPct);
  const road = { from, to };
  const span = rangeSpan(road);
  if (span < MIN_ROAD || span > MAX_ROAD * 1.5 || !withinRange(startFinish, road)) return null;
  const pit: PitRoadDef = {
    from: round(from), to: round(to), side: suggestion.side, offset: 9, width: 12,
    blend: Math.round(Math.max(20, Math.min(140, span * line.length * 0.3))),
    lane: { from: round(laneFrom), to: round(laneTo) }, provenance: 'provisional',
  };
  return laneWithinRoad(pit) && rangeSpan(pit.lane) >= span * 0.3 ? pit : null;
}
