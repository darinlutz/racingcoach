import { builderSites } from '../virtualCircuit/builder.ts';
import { trackIndex } from '../virtualCircuit/terrain.ts';
import { withinRange, wrapPct } from '../virtualCircuit/pitRoad.ts';
import { buildCircuit, placeObject, overlapsTrack, type CircuitBuild, type OutlineInput } from '../virtualCircuit/generate.ts';
import { validateBuild } from '../virtualCircuit/validate.ts';
import type { EnvironmentObject, VirtualCircuitConfig } from '../virtualCircuit/types.ts';
import { landscapeInputs, type LandscapeGoal, type LandscapePlan, type PitShapeReading } from './landscapePlan.ts';

function stats(build: CircuitBuild) {
  const { trees, triangles, terrainTriangles, roadTriangles, objects } = build.stats;
  return { trees, triangles, terrainTriangles, roadTriangles, objects, cameras: build.cameras.length };
}

// Find open sites outside corners. Keep provisional structures clear of both pit roads,
// the running surface, existing scenery and the photographed woodland.
function addScenery(config: VirtualCircuitConfig, build: CircuitBuild, buildings: boolean) {
  const index = trackIndex(build.line);
  const occupied = [...build.objects];
  const additions: EnvironmentObject[] = [];
  const sites = builderSites(build);
  const approaches = [-45, 45, -90, 90].flatMap(distance => sites.map(site => ({
    ...site, pct: wrapPct(site.pct + distance / build.line.length),
  })));
  for (const site of [...sites, ...approaches]) {
    if (additions.length >= (buildings ? 2 : 4) || config.objects.length + additions.length >= 150) break;
    if ([config.pitRoad, config.secondaryPitRoad].some(pit => pit && withinRange(site.pct, pit))) continue;
    const asset = buildings ? 'grandstand' : 'billboard';
    const id = `factory-${asset}-${site.number}`;
    if (occupied.some(object => object.id === id) || config.objects.some(object => object.id === id)) continue;
    for (const offset of buildings ? [42, 58, 76] : [22, 30, 40]) {
      const object: EnvironmentObject = { id, asset, scale: buildings ? 0.55 : 1,
        at: { pct: site.pct, side: site.side, offset }, provenance: 'provisional' };
      const placed = placeObject(build.line, build.terrain, object);
      if (!placed || overlapsTrack(index, build.line, placed)) continue;
      const [x, y] = placed.position;
      if (build.terrain.landscape?.wooded(x, y)) continue;
      if (occupied.some(other => Math.hypot(x - other.position[0], y - other.position[1]) <
          (Math.hypot(placed.size[0], placed.size[1]) + Math.hypot(other.size[0], other.size[1])) / 2 + 4)) continue;
      additions.push(object);
      occupied.push(placed);
      break;
    }
  }
  if (!additions.length) throw new Error('No suitable open scenery sites remain.');
  config.objects = [...config.objects, ...additions];
  return additions.map(item => item.id);
}

export function improveLandscape(current: VirtualCircuitConfig, outline: OutlineInput, goal: LandscapeGoal, plan: LandscapePlan, reading?: PitShapeReading) {
  const vegetation = { ...current.vegetation };
  const terrain = { ...current.terrain };
  const before = buildCircuit(current, outline, 'high');
  if (!before) throw new Error('A measured circuit outline is required.');
  const config: VirtualCircuitConfig = { ...current, vegetation, terrain, status: 'draft' };
  const combined = goal === 'complete' || goal === 'visual';
  const plant = goal === 'vegetation' || combined;
  const changes: string[] = [];
  if (plant) {
    vegetation.density = Math.min(500, vegetation.density + plan.densityIncrease);
    vegetation.cover = Math.min(1, Math.round((vegetation.cover + plan.coverIncrease / 100) * 10000) / 10000);
  }
  if (goal === 'terrain' || combined) terrain.detail = Math.min(3, (terrain.detail ?? 0) + plan.detailIncrease);
  if (goal === 'buildings' || goal === 'trackside') changes.push(...addScenery(config, before, goal === 'buildings'));
  if (goal === 'surface' || goal === 'complete') {
    if (!config.rubberDetail) changes.push('Braking zone rubber');
    config.rubberDetail = true;
  }
  if ((goal === 'pit' || goal === 'complete') && config.pitRoad && !config.pitBoxes) {
    config.pitBoxes = true;
    changes.push('Pit box markings');
  }
  if (goal === 'pit' && reading) {
    for (const key of ['pitRoad', 'secondaryPitRoad'] as const) {
      const pit = config[key], shape = reading[key];
      if (!pit || !shape || shape === 'unsure' || !!pit.straight === (shape === 'straight')) continue;
      config[key] = { ...pit, straight: shape === 'straight' };
      changes.push(`${key === 'pitRoad' ? 'Pit road' : 'Backstretch pit road'} follows satellite photo: ${shape}`);
    }
  }
  if (goal === 'cameras') {
    const cameras = [...config.cameras];
    for (const corner of before.corners) {
      if (cameras.length >= Math.min(32, config.cameras.length + 3)) break;
      const pct = wrapPct(corner.from - 50 / before.line.length);
      const id = `factory-cam-${Math.round(pct * 10000)}`;
      if (cameras.some(camera => camera.id === id || Math.abs(camera.at.pct - pct) < 0.01)) continue;
      cameras.push({ id, kind: 'trackside', at: { pct, side: corner.sign > 0 ? 'right' : 'left', offset: 26 },
        height: 11, fov: 36, provenance: 'provisional' });
      changes.push(id);
    }
    config.cameras = cameras;
  }
  if (goal === 'performance') {
    if (terrain.detail) terrain.detail--;
    else vegetation.density = Math.floor(vegetation.density * 0.85);
  }
  let after = buildCircuit(config, outline, 'high');
  // A saturated forest should retain the exact existing placements.
  if (plant && after && after.trees.length <= before.trees.length) {
    if (goal === 'vegetation') throw new Error('No additional trees fit the woodland or quality budget. No draft created.');
    config.vegetation = current.vegetation;
    after = buildCircuit(config, outline, 'high');
  }
  if (!after) throw new Error('A measured circuit outline is required.');
  const problem = validateBuild(after)[0];
  if (problem) throw new Error(`Geometry check failed: ${problem.code} at ${problem.at}`);
  const field = after.terrain;
  let changed = 0, maximum = 0;
  if (terrain.detail !== current.terrain.detail) {
    for (let i = 0; i < field.heights.length; i++) {
      const x = field.minX + (i % field.cols) * field.cell;
      const y = field.minY + Math.floor(i / field.cols) * field.cell;
      const delta = Math.abs(field.heights[i] - before.terrain.heightAt(x, y));
      if (delta >= 0.05) changed++;
      maximum = Math.max(maximum, delta);
    }
  }
  if (!changed && goal === 'terrain') throw new Error('Terrain detail is already at its limit. No draft created.');
  if (!changed && !changes.length && before.trees.length === after.trees.length) throw new Error('No further improvement available for this revision.');
  if (terrain.detail !== current.terrain.detail) changes.push(`Contour detail ${current.terrain.detail ?? 0} → ${terrain.detail} (decorative)`);
  if (config.vegetation.density !== current.vegetation.density) changes.push(`Density ${current.vegetation.density} → ${config.vegetation.density} trees/ha`);
  if (config.vegetation.cover !== current.vegetation.cover) changes.push(`Woodland cover ${current.vegetation.cover} → ${config.vegetation.cover}`);
  const report = {
    changes,
    quality: 'high', before: stats(before), after: stats(after),
    from: landscapeInputs(current), to: landscapeInputs(config),
    changedTerrainVertices: changed, maxHeightChangeMeters: Number(maximum.toFixed(2)),
    elevation: field.landscape ? (terrain.detail ? 'USGS 3DEP with decorative contour enhancement' : 'USGS 3DEP') : 'Interpolated from the track outline',
  };
  const note = `${changes.length ? changes.join(', ') + ' · ' : ''}High quality · trees ${report.before.trees} → ${report.after.trees} · ${changed} terrain vertices changed ≥5 cm (max ${report.maxHeightChangeMeters} m) · mesh triangles ${report.before.triangles} → ${report.after.triangles}.`;
  return { config, report, note };
}
