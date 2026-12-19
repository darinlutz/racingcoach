// Built-in Track Studio layouts are matched by exact simulator key. TV requires a published revision.

import { DIRT_TRACKS } from './circuits/dirtTracks.ts';
import { LIME_ROCK_GP } from './circuits/limeRockGp.ts';
import { MONZA_GP } from './circuits/monzaGp.ts';
import { ROAD_COURSES } from './circuits/roadCourses.ts';
import { OVAL_TRACKS } from './circuits/ovalTracks.ts';
import { ROAD_ATLANTA } from './circuits/roadAtlanta.ts';
import { WATKINS_GLEN_BOOT } from './circuits/watkinsGlenBoot.ts';
import type { VirtualCircuitConfig } from './types.ts';

export const VIRTUAL_CIRCUITS: VirtualCircuitConfig[] = [ROAD_ATLANTA, WATKINS_GLEN_BOOT, LIME_ROCK_GP, MONZA_GP, ...ROAD_COURSES, ...DIRT_TRACKS, ...OVAL_TRACKS];

const extra: VirtualCircuitConfig[] = [];

// Layouts built in Track Studio (VirtualCircuitCatalog). `replace` drops previous catalog entries.
export function installCatalog(circuits: VirtualCircuitConfig[], replace = false) {
  if (replace) extra.length = 0;
  for (const circuit of circuits) {
    const index = extra.findIndex((item) => item.id === circuit.id);
    if (index >= 0) extra[index] = circuit;
    else extra.push(circuit);
  }
}

export const catalogCircuits = () => extra.slice();

export const allCircuits = (): VirtualCircuitConfig[] => extra.length ? [...VIRTUAL_CIRCUITS, ...extra] : VIRTUAL_CIRCUITS;

export const circuitById = (id: string | null | undefined): VirtualCircuitConfig | null =>
  VIRTUAL_CIRCUITS.find((c) => c.id === id) ?? extra.find((c) => c.id === id) ?? null;

export function circuitForTrackKey(trackKey: string | null | undefined): VirtualCircuitConfig | null {
  const key = trackKey?.trim().toLowerCase();
  if (!key) return null;
  return allCircuits().find((c) => c.trackKeys.some((k) => k.toLowerCase() === key)) ?? null;
}
