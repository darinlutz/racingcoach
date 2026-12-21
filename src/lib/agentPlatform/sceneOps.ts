// Structured Circuit Factory scene ops (docs/agent-platform/). The worker turns these into a JSON file that the
// approved Blender script `scene_ops.py` reads. No model-generated Python. The road centerline must be measured
// Track Data; AI may only add labelled provisional or decorative environment.

import { outlineGeometry } from '../liveMap3d.ts';
import { ROAD_ATLANTA } from '../virtualCircuit/circuits/roadAtlanta.ts';
import { CURB_PAINT, curbColorsFor, validCurbColors, type CurbColors } from '../virtualCircuit/curbColors.ts';

export const FIRST_CIRCUIT_ID = 'road-atlanta-full';
export const FIRST_CIRCUIT_TRACK_KEY = 'roadatlanta full';

export const CIRCUIT_OBJECTIVES = [
  'buildInitial',
  'visual',
  'vegetation',
  'terrain',
  'buildings',
  'surface',
  'pit',
  'trackside',
  'curbs',
  'performance',
  'validate',
  'cameras',
  'complete',
] as const;
export type CircuitObjective = (typeof CIRCUIT_OBJECTIVES)[number];
export const isCircuitObjective = (value: unknown): value is CircuitObjective =>
  typeof value === 'string' && (CIRCUIT_OBJECTIVES as readonly string[]).includes(value);

export type Provenance = 'measured' | 'provisional' | 'decorative';

export type SceneOp =
  | { op: 'set_width'; meters: number; provenance: Provenance }
  | { op: 'kerbs'; enabled: boolean; provenance: Provenance }
  | { op: 'runoff'; enabled: boolean; provenance: Provenance }
  | { op: 'barriers'; enabled: boolean; provenance: Provenance }
  | { op: 'pit_road'; enabled: boolean; provenance: Provenance }
  | { op: 'terrain_banks'; enabled: boolean; provenance: Provenance }
  | { op: 'views'; kind: 'circuit' | 'cameras' };

export type CenterlinePoint = { x: number; y: number; z: number; pct: number };

export type ScenePlan = {
  circuit: string;
  trackKey: string;
  draft: true;
  objective: CircuitObjective;
  centerline: {
    provenance: 'measured';
    source: string;
    sampleCount: number;
    points: CenterlinePoint[];
  };
  widthMeters: number;
  ops: SceneOp[];
  notes: { text: string; provenance: Provenance }[];
  // The painted kerbs' two colors, '#rrggbb': the layout's own (Track Studio), else the track's known ones
  curbColors: CurbColors;
  qa: string;
  skipBlender: boolean;
};

export type MeasuredOutline = {
  trackKey?: string;
  points: [number, number][];
  alts?: number[];
};

const WIDTH = 12;
const FULL_OPS: SceneOp[] = [
  { op: 'set_width', meters: WIDTH, provenance: 'provisional' },
  { op: 'kerbs', enabled: true, provenance: 'provisional' },
  { op: 'runoff', enabled: true, provenance: 'provisional' },
  { op: 'barriers', enabled: true, provenance: 'provisional' },
  { op: 'pit_road', enabled: true, provenance: 'provisional' },
  { op: 'terrain_banks', enabled: true, provenance: 'decorative' },
  { op: 'views', kind: 'circuit' },
];

function opsFor(objective: CircuitObjective): { ops: SceneOp[]; skipBlender: boolean } {
  if (objective === 'validate') return { ops: [{ op: 'set_width', meters: WIDTH, provenance: 'provisional' }], skipBlender: true };
  if (objective === 'surface') return { ops: [{ op: 'set_width', meters: WIDTH, provenance: 'provisional' }, { op: 'views', kind: 'circuit' }], skipBlender: false };
  if (objective === 'cameras') return { ops: [{ op: 'set_width', meters: WIDTH, provenance: 'provisional' }, { op: 'views', kind: 'cameras' }], skipBlender: false };
  if (objective === 'pit') {
    return { ops: [{ op: 'set_width', meters: WIDTH, provenance: 'provisional' }, { op: 'pit_road', enabled: true, provenance: 'provisional' }, { op: 'views', kind: 'circuit' }], skipBlender: false };
  }
  if (objective === 'trackside') {
    return {
      ops: [
        { op: 'set_width', meters: WIDTH, provenance: 'provisional' },
        { op: 'kerbs', enabled: true, provenance: 'provisional' },
        { op: 'barriers', enabled: true, provenance: 'provisional' },
        { op: 'views', kind: 'circuit' },
      ],
      skipBlender: false,
    };
  }
  if (objective === 'terrain' || objective === 'visual' || objective === 'vegetation') {
    return { ops: FULL_OPS, skipBlender: false };
  }
  if (objective === 'buildings') {
    return { ops: [{ op: 'set_width', meters: WIDTH, provenance: 'provisional' }, { op: 'views', kind: 'circuit' }], skipBlender: false };
  }
  if (objective === 'performance') {
    return { ops: [{ op: 'set_width', meters: WIDTH, provenance: 'provisional' }, { op: 'kerbs', enabled: true, provenance: 'provisional' }, { op: 'views', kind: 'circuit' }], skipBlender: false };
  }
  if (objective === 'buildInitial') {
    return {
      ops: [{ op: 'set_width', meters: WIDTH, provenance: 'provisional' }, { op: 'kerbs', enabled: true, provenance: 'provisional' }, { op: 'views', kind: 'circuit' }],
      skipBlender: false,
    };
  }
  return { ops: FULL_OPS, skipBlender: false };
}

function subsample<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items;
  const out: T[] = [];
  for (let i = 0; i < count; i++) out.push(items[Math.floor((i * items.length) / count)]);
  return out;
}

export function measuredCenterline(outline: MeasuredOutline, sampleCount = 160): ScenePlan['centerline'] | { error: string } {
  if (outline.trackKey && outline.trackKey !== FIRST_CIRCUIT_TRACK_KEY) {
    return { error: `Phase 5 only uses ${FIRST_CIRCUIT_TRACK_KEY}` };
  }
  const geo = outlineGeometry(outline.points, outline.alts ?? null);
  if (!geo) return { error: 'Outline is not a usable measured Track Data line' };
  const n = geo.points.length;
  const heights = geo.heights ?? geo.points.map(() => 0);
  const picked = subsample(
    geo.points.map((xy, i) => ({ x: xy[0], y: xy[1], z: heights[i] ?? 0, pct: i / n })),
    sampleCount
  );
  return {
    provenance: 'measured',
    source: ROAD_ATLANTA.sources[0]?.source ?? 'Track Data outline',
    sampleCount: picked.length,
    points: picked,
  };
}

// A paint's name when it is one Qwen3-VL names, else its hex
const paintName = (hex: string) => Object.entries(CURB_PAINT).find(([, value]) => value === hex.toLowerCase())?.[0] ?? hex;

export function planSceneOps(
  objective: CircuitObjective,
  outline: MeasuredOutline,
  curbColors: CurbColors = curbColorsFor(ROAD_ATLANTA)
): ScenePlan | { error: string } {
  const kerbs = validCurbColors(curbColors) ? curbColors : curbColorsFor(ROAD_ATLANTA);
  const centerline = measuredCenterline(outline, objective === 'performance' ? 96 : 160);
  if ('error' in centerline) return centerline;
  const { ops, skipBlender } = opsFor(objective);
  const notes: ScenePlan['notes'] = ROAD_ATLANTA.sources.map((row) => ({
    text: `${row.what}: ${row.source}`,
    provenance: row.provenance,
  }));
  if (objective === 'buildings' || objective === 'vegetation') {
    notes.push({
      text: 'Buildings, grandstands and trees stay procedural Track Studio objects. This Blender draft does not invent their geometry.',
      provenance: 'provisional',
    });
  }
  return {
    circuit: FIRST_CIRCUIT_ID,
    trackKey: FIRST_CIRCUIT_TRACK_KEY,
    draft: true,
    objective,
    centerline,
    widthMeters: WIDTH,
    ops,
    notes,
    skipBlender,
    curbColors: kerbs,
    qa: `This is a draft of Michelin Raceway Road Atlanta from a measured driven line, not a survey. Check that a closed road is visible, materials are assigned, and kerbs (if present) are ${paintName(kerbs[0])} and ${paintName(kerbs[1])}, this circuit's real kerb colors. Do not invent missing buildings, trees or extra corners. Label uncertainty; empty frames and black materials are defects.`,
  };
}

export function validateScenePlan(plan: unknown): { ok: true; plan: ScenePlan } | { ok: false; blockers: string[] } {
  const blockers: string[] = [];
  if (!plan || typeof plan !== 'object') return { ok: false, blockers: ['Scene plan is missing'] };
  const value = plan as ScenePlan;
  if (value.circuit !== FIRST_CIRCUIT_ID) blockers.push('Only road-atlanta-full is allowed in Phase 5');
  if (value.draft !== true) blockers.push('Agent assets must stay drafts');
  if (value.centerline?.provenance !== 'measured') blockers.push('Centerline must be measured Track Data, not invented');
  if (!Array.isArray(value.centerline?.points) || value.centerline.points.length < 32) blockers.push('Centerline is too short');
  const width = value.ops.find((op): op is Extract<SceneOp, { op: 'set_width' }> => op.op === 'set_width')?.meters ?? value.widthMeters;
  if (!(width >= 8 && width <= 20)) blockers.push('Track width must stay between 8 m and 20 m');
  if (value.curbColors !== undefined && !validCurbColors(value.curbColors)) blockers.push('Kerb colors must be two #rrggbb colors');
  if (value.centerline?.points?.some((p) => ![p.x, p.y, p.z].every(Number.isFinite))) blockers.push('Centerline has non-finite points');
  if (blockers.length) return { ok: false, blockers };
  return { ok: true, plan: value };
}

function qaIssueText(issue: unknown): string {
  if (typeof issue === 'string') return issue;
  if (issue && typeof issue === 'object' && 'issue' in issue && typeof (issue as { issue: unknown }).issue === 'string') {
    return (issue as { issue: string }).issue;
  }
  try {
    return JSON.stringify(issue);
  } catch {
    return 'qa issue';
  }
}

export function validateCircuitBuild(
  plan: ScenePlan,
  blender: Record<string, unknown> | null
): { ok: boolean; blockers: string[]; warnings: string[] } {
  const checked = validateScenePlan(plan);
  const blockers = checked.ok ? [] : [...checked.blockers];
  const warnings: string[] = [];
  if (plan.skipBlender) return { ok: blockers.length === 0, blockers, warnings };
  if (!blender || blender.ok !== true) blockers.push(typeof blender?.error === 'string' ? blender.error : 'Blender did not finish');
  const triangles = typeof blender?.triangles === 'number' ? blender.triangles : null;
  if (triangles != null && triangles > 200_000) blockers.push('Triangle budget exceeded');
  if (triangles != null && triangles < 100) blockers.push('Mesh is too small to be a circuit');
  const qa = blender?.qa && typeof blender.qa === 'object' ? (blender.qa as { issues?: unknown }) : null;
  if (Array.isArray(qa?.issues) && qa.issues.length) warnings.push(...qa.issues.map((issue) => qaIssueText(issue).slice(0, 240)));
  return { ok: blockers.length === 0, blockers, warnings };
}

export function objectiveFromJob(objective: string, payload: Record<string, unknown>): CircuitObjective {
  if (isCircuitObjective(payload.objective)) return payload.objective;
  if (isCircuitObjective(objective)) return objective;
  const match = (CIRCUIT_OBJECTIVES as readonly string[]).find((key) => objective.toLowerCase().includes(key.toLowerCase()));
  if (match) return match as CircuitObjective;
  const labels: Record<CircuitObjective, string> = {
    buildInitial: 'build initial',
    visual: 'visual',
    vegetation: 'vegetation',
    terrain: 'terrain',
    buildings: 'building',
    surface: 'surface',
    pit: 'pit',
    trackside: 'trackside',
    curbs: 'curb',
    performance: 'performance',
    validate: 'validate',
    cameras: 'camera',
    complete: 'complete',
  };
  const found = (Object.keys(labels) as CircuitObjective[]).find((key) => objective.toLowerCase().includes(labels[key]));
  return found ?? 'complete';
}
