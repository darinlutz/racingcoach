import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readLiveTrack } from '../trackOutlines';
import { ROAD_ATLANTA } from '../virtualCircuit/circuits/roadAtlanta';
import { decodeLandscape, landscapes } from '../virtualCircuit/landscape';
import { readVersion } from '../virtualCircuit/studioStore';
import { improveLandscape } from './landscapeBuild';
import { landscapeInputs, type LandscapeGoal, type LandscapePlan } from './landscapePlan';

export async function landscapeContext() {
  const current = await readVersion(ROAD_ATLANTA.id);
  return { revision: current?.version ?? 0, ...landscapeInputs(current ?? ROAD_ATLANTA) };
}

export async function roadAtlantaLandscape() {
  const source = landscapes.get(ROAD_ATLANTA.id)!;
  const bytes = await readFile(join(process.cwd(), 'public', source.base, 'ground.bin'));
  const landscape = decodeLandscape(ROAD_ATLANTA.id, Uint8Array.from(bytes).buffer);
  if (!landscape) throw new Error('Road Atlanta elevation and woodland data are unavailable.');
  return landscape;
}

export async function landscapeDraft(goal: LandscapeGoal, plan: LandscapePlan) {
  const base = ROAD_ATLANTA;
  const [current, track, landscape] = await Promise.all([
    readVersion(base.id), readLiveTrack(base.trackKeys[0]), roadAtlantaLandscape(),
  ]);
  const outline = track?.outline;
  if (outline?.kind !== 'latlon' || outline.alts?.length !== outline.points.length) {
    throw new Error('Road Atlanta needs a measured outline with altitudes in Track Data.');
  }
  const draft = improveLandscape(current ?? base, { ...outline, landscape }, goal, plan);
  const expected = current?.version ?? 0;
  return { ...draft, expected, summary: `Circuit Factory · ${goal} · from r${expected} · ${draft.note}` };
}
