import type { CesiumModule } from './cesiumLoader';
import type { GeoBounds } from '@/lib/track3d/geometry';
import type { Track3dServices } from '@/lib/track3d/mapServices';

// The provider layer of 3D Track Analysis (docs/track-3d-analysis.md, Providers): the viewer asks for imagery,
// terrain and photorealistic tiles by what it needs, and this decides which service gives it, so a provider can change
// without touching the viewer. Every request it makes is counted for 3D Map Services' usage (phase 7), as the
// browser reports it: what was asked of each provider, never what a provider billed.

export type MapMode = 'satellite2d' | 'satellite3d' | 'photoreal' | 'engineering';

export const MAP_MODES: MapMode[] = ['satellite2d', 'satellite3d', 'photoreal', 'engineering'];

// The browser's running count of tiles asked for in this map session, per provider
export type TileCounts = { imagery: number; terrain: number; photoreal: number };
export const noTiles = (): TileCounts => ({ imagery: 0, terrain: 0, photoreal: 0 });

// Imagery is only fetched this far around the laps (degrees), so the view never spends the tile budget on the world
const IMAGERY_MARGIN_DEG = 0.03;

// Counts each request a provider actually sends (Cesium answers undefined when it throttles one, which isn't sent)
function counted<T extends object>(provider: T, method: string, onRequest: () => void): T {
  const original = (provider as Record<string, unknown>)[method];
  if (typeof original !== 'function') return provider;
  (provider as Record<string, unknown>)[method] = (...args: unknown[]) => {
    const result = (original as (...a: unknown[]) => unknown).apply(provider, args);
    if (result !== undefined) onRequest();
    return result;
  };
  return provider;
}

// The site's satellite tile proxy (/api/map-tiles), only around the track. null when imagery isn't set up
export function satelliteImagery(Cesium: CesiumModule, config: Track3dServices, bounds: GeoBounds | null, counts?: TileCounts) {
  if (!config.imagery.available) return null;
  const provider = new Cesium.UrlTemplateImageryProvider({
    url: '/api/map-tiles/{z}/{x}/{y}',
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    maximumLevel: 19,
    rectangle: bounds
      ? Cesium.Rectangle.fromDegrees(
          bounds.west - IMAGERY_MARGIN_DEG,
          bounds.south - IMAGERY_MARGIN_DEG,
          bounds.east + IMAGERY_MARGIN_DEG,
          bounds.north + IMAGERY_MARGIN_DEG
        )
      : undefined,
    credit: config.imagery.attribution ? new Cesium.Credit(config.imagery.attribution, true) : undefined,
  });
  return counts ? counted(provider, 'requestImage', () => counts.imagery++) : provider;
}

export type TerrainResult = { provider: InstanceType<CesiumModule['TerrainProvider']> | InstanceType<CesiumModule['EllipsoidTerrainProvider']>; state: 'on' | 'off' | 'failed' };

// Cesium World Terrain when a restricted ion token is configured, else the flat ellipsoid. Never throws: a terrain
// failure leaves the ground flat and says so
export async function terrainFor(Cesium: CesiumModule, config: Track3dServices, mode: MapMode, counts?: TileCounts): Promise<TerrainResult> {
  const flat = new Cesium.EllipsoidTerrainProvider();
  // Engineering mode, 2D and photorealistic tiles (which carry their own ground) draw without it
  if (mode !== 'satellite3d' || !config.terrain.ionToken) return { provider: flat, state: 'off' };
  try {
    Cesium.Ion.defaultAccessToken = config.terrain.ionToken;
    const provider = await Cesium.CesiumTerrainProvider.fromIonAssetId(1);
    return { provider: counts ? counted(provider, 'requestTileGeometry', () => counts.terrain++) : provider, state: 'on' };
  } catch (error) {
    console.warn('3D Track Analysis: terrain unavailable:', error);
    return { provider: flat, state: 'failed' };
  }
}

// Google Photorealistic 3D Tiles (only with the key the server sent, which it sends only while this viewer may use
// them). The browser fetches them from Google itself: they're never proxied, cached by the site or stored. Google's
// logo and data credits come with the tileset and are shown in the viewer's credits. screenSpaceError is the graphics
// preset's level of detail. Throws when the tileset can't be created; the viewer then falls back
export async function googleTileset(Cesium: CesiumModule, config: Track3dServices, screenSpaceError: number, counts?: TileCounts) {
  if (!config.photoreal.key) throw new Error('Photorealistic 3D Tiles are not available');
  const tileset = await Cesium.createGooglePhotorealistic3DTileset(
    // No other geocoder is used (the viewer has none), as Google's terms require
    { key: config.photoreal.key, onlyUsingWithGoogleGeocoder: true },
    { maximumScreenSpaceError: screenSpaceError, showCreditsOnScreen: true }
  );
  if (counts) tileset.tileLoad.addEventListener(() => counts.photoreal++);
  return tileset;
}
