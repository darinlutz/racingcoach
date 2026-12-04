import type { CesiumModule } from './cesiumLoader';
import type { GeoBounds } from '@/lib/track3d/geometry';
import type { Track3dConfig } from '@/lib/track3d/mapServices';

// The provider layer of 3D Track Analysis (docs/track-3d-analysis.md, Providers): the viewer asks for imagery and
// terrain by what it needs, and this decides which service gives it, so a provider can change without touching the
// viewer. Google Photorealistic 3D Tiles join here in a later phase.

export type MapMode = 'satellite2d' | 'satellite3d' | 'photoreal' | 'engineering';

export const MAP_MODES: MapMode[] = ['satellite2d', 'satellite3d', 'photoreal', 'engineering'];

// Modes this phase can draw (photorealistic tiles need Google's Map Tiles API, a later phase)
export const AVAILABLE_MODES: ReadonlySet<MapMode> = new Set(['satellite2d', 'satellite3d', 'engineering']);

// Imagery is only fetched this far around the laps (degrees), so the view never spends the tile budget on the world
const IMAGERY_MARGIN_DEG = 0.03;

// The site's satellite tile proxy (/api/map-tiles), only around the track. null when imagery isn't set up
export function satelliteImagery(Cesium: CesiumModule, config: Track3dConfig, bounds: GeoBounds | null) {
  if (!config.imagery.available) return null;
  return new Cesium.UrlTemplateImageryProvider({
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
}

export type TerrainResult = { provider: InstanceType<CesiumModule['TerrainProvider']> | InstanceType<CesiumModule['EllipsoidTerrainProvider']>; state: 'on' | 'off' | 'failed' };

// Cesium World Terrain when a restricted ion token is configured, else the flat ellipsoid. Never throws: a terrain
// failure leaves the ground flat and says so
export async function terrainFor(Cesium: CesiumModule, config: Track3dConfig, mode: MapMode): Promise<TerrainResult> {
  const flat = new Cesium.EllipsoidTerrainProvider();
  // Engineering mode and 2D draw from the laps' own altitude alone
  if (mode !== 'satellite3d' || !config.terrain.ionToken) return { provider: flat, state: 'off' };
  try {
    Cesium.Ion.defaultAccessToken = config.terrain.ionToken;
    const provider = await Cesium.CesiumTerrainProvider.fromIonAssetId(1);
    return { provider, state: 'on' };
  } catch (error) {
    console.warn('3D Track Analysis: terrain unavailable:', error);
    return { provider: flat, state: 'failed' };
  }
}
