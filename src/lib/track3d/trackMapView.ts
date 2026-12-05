import type { MapTransform, TrackMapStatus } from './calibration';
import type { Track3dConfig } from './mapServices';

// Client-safe types and rules of a track's map configuration (no server imports, unlike mapServices.ts)

// GET /api/track3d/config's answer with a track: the services, the track's map configuration (the Track Map
// Manager's, trackMapStore.ts) and whether the viewer gets precise lines (calibration.ts' preciseLinesAllowed)
export type TrackMapView = {
  simulator: string;
  status: TrackMapStatus;
  transform: MapTransform;
  camera: { heading: number; pitch: number; rangeM: number } | null;
  imagery: 'esri' | 'none';
  terrain: 'cesiumWorldTerrain' | 'none';
  rmsM: number | null;
  maxM: number | null;
  calibrationVersion: number;
  isVerified: boolean;
  isEnabled: boolean;
};
export type Track3dTrackConfig = Track3dConfig & { trackMap: TrackMapView | null; precise: boolean };

// The services as a track's configuration narrows them: imagery or terrain turned off for that track
export function servicesForTrack(config: Track3dConfig, trackMap: Pick<TrackMapView, 'imagery' | 'terrain'> | null): Track3dConfig {
  if (!trackMap) return config;
  return {
    imagery: trackMap.imagery === 'none' ? { available: false, attribution: null } : config.imagery,
    terrain: trackMap.terrain === 'none' ? { ionToken: null } : config.terrain,
  };
}
