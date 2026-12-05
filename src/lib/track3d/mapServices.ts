import { satelliteAttribution } from '@/lib/mapTiles';
import { meteredServicesOn } from '@/lib/meteredServices';

// The map services 3D Track Analysis may use (docs/track-3d-analysis.md, Providers), as the browser is told them by
// GET /api/track3d/config. Server only: it decides what's offered; the browser builds the providers
// (src/components/track3d/providers.ts).
//
// - Imagery: the site's own satellite tile proxy (/api/map-tiles, SATELLITE_TILE_URL: Esri World Imagery through the
//   ArcGIS key), so the key stays on the server and the per-user and daily tile budgets (src/lib/mapTileBudget.ts)
//   cover the 3D view too. No new imagery credentials.
// - Terrain: Cesium World Terrain, only when CESIUM_ION_TOKEN is set. That token is a browser token (Cesium ion
//   streams terrain to the browser itself), so it must be one restricted to the terrain asset and the site's
//   domains in Cesium ion; it is never an account's default token. Unset, the lines are drawn on the flat ellipsoid
//   with the laps' own altitude.
// The emergency stop (Site Settings' Paid AI, speech and map services) turns both off.

export type Track3dConfig = {
  imagery: { available: boolean; attribution: string | null };
  terrain: { ionToken: string | null };
};

// Cesium World Terrain's Cesium ion asset
export const CESIUM_WORLD_TERRAIN_ASSET = 1;

export async function track3dConfig(): Promise<Track3dConfig> {
  if (!(await meteredServicesOn())) return { imagery: { available: false, attribution: null }, terrain: { ionToken: null } };
  const attribution = satelliteAttribution();
  const ionToken = process.env.CESIUM_ION_TOKEN?.trim() || null;
  return { imagery: { available: attribution !== null, attribution }, terrain: { ionToken } };
}
