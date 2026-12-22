// Checks of a 3D Virtual Circuit configuration and its built geometry (docs/virtual-circuit.md), the gate the future
// Track Studio and AI Track Builder pass a draft through before it can be published. Pure; tested by
// scripts/virtual-circuit.test.mjs. Each problem is a code and where, for the page (or an AI) to explain.

import type { CircuitBuild } from './generate.ts';
import { ASSET_SIZES } from './generate.ts';
import { laneWithinRoad, withinRange } from './pitRoad.ts';
import { VIRTUAL_CIRCUIT_FORMAT, type LapRange, type VirtualCircuitConfig } from './types.ts';
import { dirtSectionsProblem, jumpsProblem } from './rallycross.ts';

export type ConfigProblem = { code: string; at: string };

const pctOk = (p: unknown) => typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1;
const rangeOk = (r: LapRange) => pctOk(r.from) && pctOk(r.to) && r.from !== r.to;

export function validateConfig(config: VirtualCircuitConfig): ConfigProblem[] {
  const problems: ConfigProblem[] = [];
  const add = (code: string, at: string) => problems.push({ code, at });
  if (config.format !== VIRTUAL_CIRCUIT_FORMAT) add('format', 'format');
  if (!/^[a-z0-9-]{3,64}$/.test(config.id)) add('id', 'id');
  if (!Number.isInteger(config.version) || config.version < 1) add('version', 'version');
  if (!config.trackKeys.length || config.trackKeys.some((k) => !k.trim())) add('trackKeys', 'trackKeys');
  const widths = typeof config.width === 'number' ? [{ pct: 0, width: config.width }] : config.width;
  if (!widths.length) add('width', 'width');
  widths.forEach((w, i) => {
    if (!pctOk(w.pct) || !(w.width >= 4 && w.width <= 40)) add('width', `width[${i}]`);
  });
  (config.banking ?? []).forEach((b, i) => {
    if (!pctOk(b.pct) || !(Math.abs(b.degrees) <= 35)) add('banking', `banking[${i}]`);
  });
  if (!pctOk(config.startFinish.pct)) add('startFinish', 'startFinish');
  if (dirtSectionsProblem(config.dirtSections)) add('dirtSections', 'dirtSections');
  if (jumpsProblem(config.jumps)) add('jumps', 'jumps');
  if (config.curbs !== 'auto') {
    config.curbs.forEach((c, i) => {
      if (!rangeOk(c)) add('range', `curbs[${i}]`);
      if (c.width != null && !(c.width > 0 && c.width <= 4)) add('curbWidth', `curbs[${i}]`);
    });
  }
  const runoff = config.runoff === 'auto' ? [] : config.runoff;
  [...runoff, ...(config.extraRunoff ?? [])].forEach((r, i) => {
    if (!rangeOk(r)) add('range', `runoff[${i}]`);
    if (!(r.outer > (r.inner ?? 0) && r.outer <= 200)) add('runoffWidth', `runoff[${i}]`);
  });
  const barriers = config.barriers === 'auto' ? [] : config.barriers;
  [...barriers, ...(config.extraBarriers ?? [])].forEach((b, i) => {
    if (!rangeOk(b)) add('range', `barriers[${i}]`);
    if (!(b.offset >= 0 && b.offset <= 300)) add('barrierOffset', `barriers[${i}]`);
  });
  if (config.secondaryPitRoad && (!config.pitRoad || withinRange(config.pitRoad.from, config.secondaryPitRoad) ||
      withinRange(config.secondaryPitRoad.from, config.pitRoad))) add('pitRoad', 'secondaryPitRoad');
  for (const p of [config.pitRoad, config.secondaryPitRoad]) {
    if (!p) continue;
    if (!rangeOk(p)) add('range', 'pitRoad');
    if (!(p.width >= 4 && p.width <= 30) || !(p.offset >= 2 && p.offset <= 100) || !(p.blend > 0)) add('pitRoad', 'pitRoad');
    if (!p.lane || !rangeOk(p.lane)) add('range', 'pitRoad.lane');
    else if (!laneWithinRoad(p)) add('pitLaneOutsidePitRoad', 'pitRoad.lane');
  }
  if (!(config.terrain.margin >= 50 && config.terrain.margin <= 3000)) add('terrain', 'terrain.margin');
  if (config.terrain.mode === 'heightmap' && !config.terrain.heightmapUrl) add('heightmap', 'terrain.heightmapUrl');
  if (!(config.vegetation.density >= 0 && config.vegetation.density <= 1000) || !(config.vegetation.cover >= 0 && config.vegetation.cover <= 1)) {
    add('vegetation', 'vegetation');
  }
  const ids = new Set<string>();
  config.objects.forEach((o, i) => {
    if (ids.has(o.id)) add('duplicateId', `objects[${i}]`);
    ids.add(o.id);
    if (!(o.asset in ASSET_SIZES)) add('asset', `objects[${i}]`);
    if ('pct' in o.at ? !pctOk(o.at.pct) || !(o.at.offset >= 0) : !Number.isFinite(o.at.east) || !Number.isFinite(o.at.north)) add('anchor', `objects[${i}]`);
    if (o.assetUrl && !/^\/api\//.test(o.assetUrl)) add('assetUrl', `objects[${i}]`);
  });
  if (!config.sources.length) add('sources', 'sources');
  return problems;
}

// The built geometry: a closed road with no folds or gaps, every vertex finite, the land under the road everywhere
export function validateBuild(build: CircuitBuild): ConfigProblem[] {
  const problems: ConfigProblem[] = [];
  const { line } = build;
  const n = line.samples.length;
  const step = line.length / n;
  for (let k = 0; k < n; k++) {
    const a = line.samples[k].position;
    const b = line.samples[(k + 1) % n].position;
    const gap = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (gap > step * 3 || gap < step * 0.2) {
      problems.push({ code: 'uneven', at: `samples[${k}]` });
      break;
    }
  }
  const road = build.meshes.road.positions;
  if (!road.every(Number.isFinite)) problems.push({ code: 'notFinite', at: 'road' });
  // Every road vertex above the land under it
  for (let i = 0; i < road.length; i += 3) {
    if (road[i + 2] < build.terrain.heightAt(road[i], road[i + 1]) - 0.01) {
      problems.push({ code: 'roadUnderground', at: `road[${i / 3}]` });
      break;
    }
  }
  return problems;
}
