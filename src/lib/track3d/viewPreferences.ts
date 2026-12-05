// 3D Track Analysis's preferred settings (docs/track-3d-analysis.md, phase 4): the camera, the cars' display, the
// playback speed and the sync mode, saved in this browser only when the user presses Save as my preferred settings
// (localStorage `track3d.preferences`, in the cookie inventory as strictly necessary: a setting the user asked to
// keep). Pure: what's read back is checked here, so a stale or hand-edited value falls back to the defaults.

import { DEFAULT_CAMERA, parseCameraSettings, type CameraSettings } from './cameraRig.ts';
import { PLAYBACK_SPEEDS, SYNC_MODES, type SyncMode } from './playback.ts';
import { GRAPHICS_PRESETS, type GraphicsPreset } from './mapAccess.ts';

export const PREFERENCES_KEY = 'track3d.preferences';

export type CarDisplay = { show: boolean; scale: number; labels: boolean; speeds: boolean; trails: boolean };
export const DEFAULT_CAR_DISPLAY: CarDisplay = { show: true, scale: 1, labels: true, speeds: false, trails: false };
// Display scales offered: 1 is true size
export const CAR_SCALES = [1, 2, 3, 5, 10, 20];

// graphics: the graphics preset (phase 7, mapAccess.ts' graphicsSettings), Automatic by default
export type Track3dPreferences = { camera: CameraSettings; cars: CarDisplay; speed: number; sync: SyncMode; graphics: GraphicsPreset };
export const DEFAULT_PREFERENCES: Track3dPreferences = { camera: DEFAULT_CAMERA, cars: DEFAULT_CAR_DISPLAY, speed: 1, sync: 'distance', graphics: 'auto' };

export function parsePreferences(text: string | null): Track3dPreferences {
  let raw: unknown = null;
  try {
    raw = text ? JSON.parse(text) : null;
  } catch {
    raw = null;
  }
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const c = (v.cars && typeof v.cars === 'object' ? v.cars : {}) as Record<string, unknown>;
  const flag = (x: unknown, fallback: boolean) => (typeof x === 'boolean' ? x : fallback);
  return {
    camera: parseCameraSettings(v.camera),
    cars: {
      show: flag(c.show, DEFAULT_CAR_DISPLAY.show),
      scale: CAR_SCALES.includes(Number(c.scale)) ? Number(c.scale) : DEFAULT_CAR_DISPLAY.scale,
      labels: flag(c.labels, DEFAULT_CAR_DISPLAY.labels),
      speeds: flag(c.speeds, DEFAULT_CAR_DISPLAY.speeds),
      trails: flag(c.trails, DEFAULT_CAR_DISPLAY.trails),
    },
    speed: (PLAYBACK_SPEEDS as readonly number[]).includes(Number(v.speed)) ? Number(v.speed) : DEFAULT_PREFERENCES.speed,
    sync: SYNC_MODES.includes(v.sync as SyncMode) ? (v.sync as SyncMode) : DEFAULT_PREFERENCES.sync,
    graphics: GRAPHICS_PRESETS.includes(v.graphics as GraphicsPreset) ? (v.graphics as GraphicsPreset) : DEFAULT_PREFERENCES.graphics,
  };
}
