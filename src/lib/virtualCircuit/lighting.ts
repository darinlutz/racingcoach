// The 3D Virtual Circuit's daylight (docs/virtual-circuit.md): where the sun is for the toolbar's time of day, and how
// bright. Decorative, not an ephemeris: the sun rises in the east at 06:00, is highest at 13:00 at the configuration's
// elevation (LightingDef.sunElevation, a typical summer afternoon's for the circuit's latitude) and sets in the west
// at 20:00. A broadcast's real time and date aren't used, so the light is never claimed to match the session's. Pure;
// tested by scripts/virtual-circuit.test.mjs.

import type { Vec3 } from './centerline.ts';

export const SUNRISE = 6;
export const SUNSET = 20;
const RAD = Math.PI / 180;

export type Sun = {
  azimuth: number; // degrees clockwise from north
  elevation: number; // degrees above the horizon (negative: below it)
  direction: Vec3; // unit vector towards the sun, east/north/up
  intensity: number; // the sun's light, 0 at night
  ambient: number; // the sky's light
};

export function sunAt(hours: number, maxElevation = 60): Sun {
  const h = Math.min(24, Math.max(0, Number.isFinite(hours) ? hours : 13));
  const day = (h - SUNRISE) / (SUNSET - SUNRISE); // 0 sunrise, 1 sunset
  const elevation = Math.sin(Math.min(1, Math.max(0, day)) * Math.PI) * Math.min(85, Math.max(5, maxElevation)) - (day < 0 || day > 1 ? 8 : 0);
  // East (90°) at sunrise, south (180°) at midday, west (270°) at sunset; under the horizon it carries on round
  const azimuth = (((90 + day * 180) % 360) + 360) % 360;
  const e = elevation * RAD;
  const a = azimuth * RAD;
  const direction: Vec3 = [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)];
  const up = Math.max(0, Math.sin(e));
  return { azimuth, elevation, direction, intensity: 3.2 * Math.min(1, up * 2.2), ambient: 0.12 + 0.55 * Math.min(1, up * 2.5) };
}
