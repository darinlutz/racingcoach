import type { VirtualCircuitConfig } from '../virtualCircuit/types.ts';

export const landscapeGoals = ['vegetation', 'terrain', 'visual', 'complete', 'buildings', 'trackside', 'surface', 'pit', 'cameras', 'performance'] as const;
export type LandscapeGoal = typeof landscapeGoals[number];

export function landscapeGoal(job: { agentId: string; circuit: string | null; payload: Record<string, unknown> }) {
  if (job.agentId !== 'circuit-supervisor' || !job.circuit || job.payload.pipeline !== 'circuit') return null;
  // A Rallycross layout's track surface is its dirt sections, read from the satellite map (dirtDetect.ts)
  if (job.payload.objective === 'surface' && job.payload.rallycross === true) return null;
  return landscapeGoals.find(goal => goal === job.payload.objective) ?? null;
}

export function landscapeInputs(config: VirtualCircuitConfig) {
  const { density, cover, clearance } = config.vegetation;
  return { density, cover, clearance, detail: config.terrain.detail ?? 0 };
}

type PitShape = 'straight' | 'contour' | 'unsure';
export type PitShapeReading = { revision: number; pitRoad: PitShape; secondaryPitRoad?: PitShape };

export function parsePitReading(value: unknown): PitShapeReading | undefined {
  if (!value || typeof value !== 'object') return;
  const { revision, pitRoad, secondaryPitRoad } = value as PitShapeReading;
  const shapes = ['straight', 'contour', 'unsure'];
  if (!Number.isSafeInteger(revision) || !shapes.includes(pitRoad) ||
      (secondaryPitRoad !== undefined && !shapes.includes(secondaryPitRoad))) return;
  return { revision, pitRoad, secondaryPitRoad };
}

export type LandscapeInputs = ReturnType<typeof landscapeInputs>;
export type LandscapePlan = { densityIncrease: number; coverIncrease: number; detailIncrease: number };

// Only bounded increments can cross the worker boundary. Clearance and measured road data stay fixed.
export function parseLandscapePlan(value: unknown): LandscapePlan | null {
  if (!value || typeof value !== 'object') return null;
  const { densityIncrease, coverIncrease, detailIncrease } = value as LandscapePlan;
  if (!Number.isInteger(densityIncrease) || densityIncrease < 15 || densityIncrease > 80 ||
      !Number.isInteger(coverIncrease) || coverIncrease < 5 || coverIncrease > 20 ||
      ![1, 2].includes(detailIncrease)) return null;
  return { densityIncrease, coverIncrease, detailIncrease };
}

export const fallbackPlan: LandscapePlan = { densityIncrease: 45, coverIncrease: 12, detailIncrease: 1 };
