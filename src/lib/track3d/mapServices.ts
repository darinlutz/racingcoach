import { satelliteAttribution } from '@/lib/mapTiles';
import { meteredServicesOn } from '@/lib/meteredServices';
import { DEFAULT_MAP_SERVICES, mapFeaturesFor, photorealAllowed, sessionAllowed, type Blocked, type MapFeature, type MapServicesSettings } from './mapAccess';
import { getMapServices, monthCost, monthUsage } from './mapServicesStore';

// The map services 3D Track Analysis may use (docs/track-3d-analysis.md, Providers and 3D Map Services), as the
// browser is told them by GET /api/track3d/config. Server only: it decides what's offered; the browser builds the
// providers (src/components/track3d/providers.ts).
//
// - Imagery: the site's own satellite tile proxy (/api/map-tiles, SATELLITE_TILE_URL: Esri World Imagery through the
//   ArcGIS key), so the key stays on the server and the per-user and daily tile budgets (src/lib/mapTileBudget.ts)
//   cover the 3D view too. No new imagery credentials.
// - Terrain: Cesium World Terrain, only when CESIUM_ION_TOKEN is set. That token is a browser token (Cesium ion
//   streams terrain to the browser itself), so it must be one restricted to the terrain asset and the site's
//   domains in Cesium ion; it is never an account's default token. Unset, the lines are drawn on the flat ellipsoid
//   with the laps' own altitude.
// - Photorealistic 3D Tiles: Google's Map Tiles API, only with GOOGLE_MAP_TILES_API_KEY, the Admin page's Google
//   switch, the viewer's level allowed Photorealistic 3D, and every safeguard (mapAccess.ts' photorealAllowed) clear.
//   Google's tiles are fetched by the browser itself (they may not be proxied, cached or stored), so the key is a
//   browser key: restricted in Google Cloud to the Map Tiles API and the site's referrers, with a daily quota. It is
//   only sent to a viewer who may use it right now.
// Each provider can be switched off on the Admin page, and the emergency stop (Site Settings' Paid AI, speech and
// map services) turns all of them off.

// What the viewer draws with (the Track Map Manager's preview takes these alone)
export type Track3dServices = {
  imagery: { available: boolean; attribution: string | null };
  terrain: { ionToken: string | null };
  photoreal: { key: string | null; blocked: Blocked | null };
};
export type Track3dConfig = Track3dServices & {
  features: MapFeature[];
  defaults: MapServicesSettings['defaults'];
  fallback: MapServicesSettings['fallback'];
  // Set when this viewer may not open another map session this month
  sessionBlocked: Blocked | null;
};

// Cesium World Terrain's Cesium ion asset
export const CESIUM_WORLD_TERRAIN_ASSET = 1;

export const googleTilesKey = () => process.env.GOOGLE_MAP_TILES_API_KEY?.trim() || null;

type Viewer = { id: number; role: string; membershipLevel: string };

// Whether the viewer may use 3D Track Analysis at all (an empty list: not at all), and which parts
export async function mapFeaturesOf(user: { role: string; membershipLevel: string } | null | undefined): Promise<MapFeature[]> {
  if (!user) return [];
  return mapFeaturesFor(user, (await getMapServicesSafe()).settings);
}

// A database failure leaves the feature as it was before phase 7 (Admins only), never open to everyone
async function getMapServicesSafe() {
  try {
    return await getMapServices();
  } catch (error) {
    console.error('Failed to read 3D Map Services settings:', error);
    return { settings: DEFAULT_MAP_SERVICES, updatedAt: null };
  }
}

export async function track3dConfig(user: Viewer): Promise<Track3dConfig> {
  const { settings } = await getMapServicesSafe();
  const features = mapFeaturesFor(user, settings);
  const base = { features, defaults: settings.defaults, fallback: settings.fallback };
  if (!(await meteredServicesOn())) {
    return { ...base, imagery: { available: false, attribution: null }, terrain: { ionToken: null }, photoreal: { key: null, blocked: 'off' }, sessionBlocked: null };
  }
  const attribution = settings.providers.esri ? satelliteAttribution() : null;
  const ionToken = settings.providers.cesiumIon ? process.env.CESIUM_ION_TOKEN?.trim() || null : null;
  const usage = await monthUsage(user.id);
  const cost = await monthCost(settings, usage);
  const key = googleTilesKey();
  const blocked = photorealAllowed(settings, features, usage, cost.total, key !== null);
  return {
    ...base,
    imagery: { available: attribution !== null, attribution },
    terrain: { ionToken },
    photoreal: { key: blocked ? null : key, blocked },
    sessionBlocked: user.role === 'Admin' ? null : sessionAllowed(settings, usage),
  };
}
