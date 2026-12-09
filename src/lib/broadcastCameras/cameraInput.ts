// Parsing cameras from outside (docs/broadcast-cameras.md): the Admin routes' request bodies on the server, and the
// Live Racing page's GET /api/live/cameras answer in the browser. No zod, as the browser uses it too (zod's eval test
// trips the Content-Security-Policy). Only the known settings are kept; anything out of range is refused, never
// clamped, so a mistaken value is never saved as a different one.

import { CAMERA_NUMBERS, RANGES, validCustom, validDefault, type CameraNumber, type CameraSet, type CustomCamera, type DefaultCamera } from './cameraRules.ts';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function parseCustomCamera(raw: unknown): CustomCamera | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const c = {
    lat: num(r.lat),
    lon: num(r.lon),
    altitudeM: num(r.altitudeM),
    headingDeg: num(r.headingDeg),
    tiltDeg: num(r.tiltDeg),
    fovDeg: num(r.fovDeg),
  };
  // 360 is 0: one heading, one value
  if (c.headingDeg !== null && c.headingDeg >= RANGES.heading.max) return null;
  return validCustom(c) ? c : null;
}

export function parseDefaultCamera(raw: unknown): DefaultCamera | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const d = { tiltDeg: num(r.tiltDeg), share: num(r.share), fovDeg: num(r.fovDeg) };
  return validDefault(d) ? d : null;
}

// All four cameras' defaults, or null when any is missing or invalid
export function parseCameraDefaults(raw: unknown): DefaultCamera[] | null {
  if (!Array.isArray(raw) || raw.length !== CAMERA_NUMBERS.length) return null;
  const parsed = raw.map(parseDefaultCamera);
  return parsed.every((d): d is DefaultCamera => d !== null) ? parsed : null;
}

export const parseCameraNumber = (raw: unknown): CameraNumber | null =>
  CAMERA_NUMBERS.includes(raw as CameraNumber) ? (raw as CameraNumber) : null;

// The Live Racing page's camera set as the server sent it: each camera checked on its own, so one bad camera falls
// back to its default without taking the others with it
export function sanitizeCameraSet(raw: unknown): CameraSet | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.revision !== 'string') return null;
  const defaults = Array.isArray(r.defaults) && r.defaults.length === CAMERA_NUMBERS.length ? r.defaults.map(parseDefaultCamera) : null;
  const custom = CAMERA_NUMBERS.map((_, i) => (Array.isArray(r.custom) ? parseCustomCamera(r.custom[i]) : null));
  return { revision: r.revision, defaults, custom };
}
