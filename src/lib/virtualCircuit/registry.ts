// The 3D Virtual Circuit's layouts (docs/virtual-circuit.md). Phase 1 keeps them in the repository as data; Track
// Studio will keep them in Postgres (the planned "VirtualCircuits" tables in the docs) behind the same lookups, so the
// renderer never changes. A layout is drawn for exactly the iRacing track keys it lists, never a similar name.

import { LIME_ROCK_GP } from './circuits/limeRockGp.ts';
import { MONZA_GP } from './circuits/monzaGp.ts';
import { ROAD_ATLANTA } from './circuits/roadAtlanta.ts';
import { WATKINS_GLEN_BOOT } from './circuits/watkinsGlenBoot.ts';
import type { VirtualCircuitConfig } from './types.ts';

export const VIRTUAL_CIRCUITS: VirtualCircuitConfig[] = [ROAD_ATLANTA, WATKINS_GLEN_BOOT, LIME_ROCK_GP, MONZA_GP];

export const circuitById = (id: string | null | undefined): VirtualCircuitConfig | null =>
  VIRTUAL_CIRCUITS.find((c) => c.id === id) ?? null;

export function circuitForTrackKey(trackKey: string | null | undefined): VirtualCircuitConfig | null {
  const key = trackKey?.trim().toLowerCase();
  if (!key) return null;
  return VIRTUAL_CIRCUITS.find((c) => c.trackKeys.some((k) => k.toLowerCase() === key)) ?? null;
}
