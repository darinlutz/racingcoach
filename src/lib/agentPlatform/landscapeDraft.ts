import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readLiveTrack } from '../trackOutlines';
import { ROAD_ATLANTA } from '../virtualCircuit/circuits/roadAtlanta';
import { ensureCatalog } from '../virtualCircuit/catalog';
import { circuitById } from '../virtualCircuit/registry';
import { decodeLandscape, landscapes } from '../virtualCircuit/landscape';
import { readVersion } from '../virtualCircuit/studioStore';
import type { VirtualCircuitConfig } from '../virtualCircuit/types';
import { improveLandscape } from './landscapeBuild';
import { landscapeInputs, type LandscapeGoal, type LandscapePlan } from './landscapePlan';

// Any registered circuit: the built-in ones and Track Studio's built catalog.
async function baseCircuit(id: string): Promise<VirtualCircuitConfig> {
  await ensureCatalog();
  const base = circuitById(id);
  if (!base) throw new Error(`Unknown circuit ${id}.`);
  return base;
}

export async function landscapeContext(circuit: string) {
  const base = await baseCircuit(circuit);
  const current = await readVersion(base.id);
  return { circuit: base.id, name: base.name, revision: current?.version ?? 0, ...landscapeInputs(current ?? base) };
}

// The circuit's baked elevation and woodland grid when it has one. Road Atlanta's is required; other layouts
// build from the outline alone when theirs is missing, as Track Studio validates them.
export async function circuitLandscape(id: string) {
  const source = landscapes.get(id);
  if (!source) return null;
  try {
    const bytes = await readFile(join(process.cwd(), 'public', source.base, 'ground.bin'));
    const landscape = decodeLandscape(id, Uint8Array.from(bytes).buffer);
    if (landscape) return landscape;
  } catch {
    /* handled below */
  }
  if (id === ROAD_ATLANTA.id) throw new Error('Road Atlanta elevation and woodland data are unavailable.');
  return null;
}

export async function roadAtlantaLandscape() {
  const landscape = await circuitLandscape(ROAD_ATLANTA.id);
  if (!landscape) throw new Error('Road Atlanta elevation and woodland data are unavailable.');
  return landscape;
}

export async function landscapeDraft(circuit: string, goal: LandscapeGoal, plan: LandscapePlan) {
  const base = await baseCircuit(circuit);
  const [current, track, landscape] = await Promise.all([
    readVersion(base.id), readLiveTrack(base.trackKeys[0]), circuitLandscape(base.id),
  ]);
  const outline = track?.outline;
  if (outline?.kind !== 'latlon' || outline.alts?.length !== outline.points.length) {
    throw new Error(`${base.name} needs a measured outline with altitudes in Track Data.`);
  }
  const draft = improveLandscape(current ?? base, { ...outline, landscape }, goal, plan);
  const expected = current?.version ?? 0;
  return { ...draft, expected, summary: `Circuit Factory · ${goal} · from r${expected} · ${draft.note}` };
}
