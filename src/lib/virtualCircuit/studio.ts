import { z } from 'zod';
import { ASSET_SIZES, buildCircuit, GRAPHICS_QUALITIES, type OutlineInput } from './generate.ts';
import { laneWithinRoad } from './pitRoad.ts';
import { validateBuild, validateConfig } from './validate.ts';
import type { EnvironmentAssetId, VirtualCircuitConfig } from './types.ts';
import { DIRT_LIMITS, dirtSectionsProblem, JUMP_LIMITS, jumpsProblem } from './rallycross.ts';

const pct = z.number().min(0).max(1);
const side = z.enum(['inside', 'outside', 'left', 'right']);
const provenance = z.enum(['provisional', 'decorative']);
const range = { from: pct, to: pct, side, provenance };
const anchor = z.object({ pct, side, offset: z.number().min(0).max(300) });
const scale = z.number().min(0.2).max(3);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const shift = z.number().min(-5).max(5);
const width = z.number().min(4).max(40);
const object = z.object({
  id, asset: z.enum(Object.keys(ASSET_SIZES) as EnvironmentAssetId[]),
  at: z.union([anchor, z.object({ east: z.number().min(-10000).max(10000), north: z.number().min(-10000).max(10000) })]),
  rotation: z.number().min(-360).max(360).optional(), scale: z.union([scale, z.tuple([scale, scale, scale])]).optional(),
  elevationOffset: z.number().min(-10).max(30).optional(), visible: z.boolean().optional(),
  minQuality: z.enum(GRAPHICS_QUALITIES).optional(), label: z.string().max(100).optional(), provenance,
});
const pitRoad = z.object({
  from: pct, to: pct, side, straight: z.boolean().optional(),
  provenance: z.enum(['provisional', 'decorative', 'measured']),
  offset: z.number().min(2).max(100), width: z.number().min(4).max(30), blend: z.number().min(10).max(500),
  lane: z.object({ from: pct, to: pct }),
}).optional();
const editable = z.object({
  rubberDetail: z.boolean().optional(), pitBoxes: z.boolean().optional(),
  builderSource: z.enum(['local', 'rules']).optional(),
  width: z.union([width, z.array(z.object({ pct, width })).min(1).max(64)]),
  banking: z.array(z.object({ pct, degrees: z.number().min(-35).max(35) })).max(64).optional(),
  adjustments: z.array(z.object({ pct, east: shift, north: shift, up: shift })).max(48).optional(),
  objects: z.array(object).max(150), edgeLines: z.boolean(),
  terrain: z.object({ detail: z.number().int().min(0).max(3).optional(), undulation: z.number().min(0).max(25) }),
  vegetation: z.object({ density: z.number().min(0).max(500), cover: pct, clearance: z.number().min(10).max(200) }),
  pitRoad, secondaryPitRoad: pitRoad,
  extraCurbs: z.array(z.object({ ...range, width: z.number().min(0.1).max(4), height: z.number().min(0).max(0.25) })).max(48).optional(),
  extraRunoff: z.array(z.object({ ...range, outer: z.number().min(1).max(100), surface: z.enum(['asphalt','grass','gravel','concrete','dirt']) })).max(48).optional(),
  extraBarriers: z.array(z.object({ ...range, offset: z.number().min(0).max(200), kind: z.enum(['armco','concrete','tires','fence']), height: z.number().min(0.2).max(8).optional() })).max(64).optional(),
  dirtSections: z.array(z.object({ from: pct, to: pct, provenance })).max(DIRT_LIMITS.count).optional(),
  jumps: z.array(z.object({
    id, pct, provenance,
    height: z.number().min(JUMP_LIMITS.height.min).max(JUMP_LIMITS.height.max),
    length: z.number().min(JUMP_LIMITS.length.min).max(JUMP_LIMITS.length.max),
  })).max(JUMP_LIMITS.count).optional(),
  curbColors: z.tuple([z.string().regex(/^#[0-9a-fA-F]{6}$/), z.string().regex(/^#[0-9a-fA-F]{6}$/)]).optional(),
  cameras: z.array(z.object({ id, kind: z.literal('trackside'), at: anchor, height: z.number().min(1).max(100), fov: z.number().min(10).max(100).optional(), provenance })).max(32),
});

export function studioConfig(base: VirtualCircuitConfig, input: unknown): VirtualCircuitConfig | null {
  const parsed = editable.safeParse(input);
  if (!parsed.success) return null;
  const data = parsed.data;
  for (const section of [...(data.extraCurbs ?? []), ...(data.extraRunoff ?? []), ...(data.extraBarriers ?? []), ...[data.pitRoad, data.secondaryPitRoad].flatMap(p => p ? [p, p.lane] : [])]) {
    const span = (section.to - section.from + 1) % 1;
    if (span < 0.001 || span > 0.5) return null;
  }
  if (dirtSectionsProblem(data.dirtSections) || jumpsProblem(data.jumps)) return null;
  if (data.pitRoad && !laneWithinRoad({ ...data.pitRoad, provenance: 'provisional' })) return null;
  for (const profile of [data.adjustments, data.banking, typeof data.width === 'number' ? [] : data.width]) {
    const points = (profile ?? []).map(point => point.pct % 1).sort((first, second) => first - second);
    if (points.some((point, index) => (points[index + 1] ?? points[0] + 1) - point < 0.005)) return null;
  }
  const config: VirtualCircuitConfig = {
    ...base, ...data, status: 'draft', terrain: { ...base.terrain, ...data.terrain }, vegetation: { ...base.vegetation, ...data.vegetation },
    sources: [...base.sources, { what: 'Manual layout edits', source: 'Track Studio', provenance: 'provisional' }],
  };
  // Optional layout fields omitted from the save must not come back from the built-in layout
  for (const key of ['pitRoad', 'secondaryPitRoad', 'banking', 'adjustments', 'extraCurbs', 'extraRunoff', 'extraBarriers', 'curbColors', 'dirtSections', 'jumps', 'rubberDetail', 'pitBoxes', 'builderSource'] as const) {
    if (data[key] == null) delete config[key];
  }
  if (data.builderSource) config.sources.push({ what: 'Generated camera and scenery proposals', source: data.builderSource === 'local' ? 'AI Track Builder · local AI' : 'Track Builder · geometry rules', provenance: 'provisional' });
  return validateConfig(config).length ? null : config;
}

export function checkStudioBuild(config: VirtualCircuitConfig, outline: OutlineInput) {
  for (const quality of GRAPHICS_QUALITIES) {
    const build = buildCircuit(config, outline, quality);
    if (!build) return 'Missing or invalid track outline';
    const problem = validateBuild(build)[0];
    if (problem) return `${quality}: ${problem.code} at ${problem.at}`;
    const skipped = build.skipped.find(item => ['outsideTerrain', 'overlapsTrack'].includes(item.reason) && config.objects.some(object => object.id === item.id));
    if (skipped) return `${quality}: ${skipped.id} — ${skipped.reason}`;
  }
  return null;
}
