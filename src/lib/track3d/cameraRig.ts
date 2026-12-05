// 3D Track Analysis's cameras (docs/track-3d-analysis.md, phase 4), pure: where the camera is and what it looks at for
// each camera mode, in a local east-north-up frame (meters) the viewer converts to and from the globe. The viewer eases
// the camera towards what this gives every frame, so a change of mode, car or corner is a smooth move, never a jump.
// Free Look is the user's own: nothing here moves it.

export type CameraMode = 'free' | 'overhead' | 'chase' | 'helicopter' | 'trackside' | 'comparison' | 'driver' | 'corner';
export const CAMERA_MODES: CameraMode[] = ['free', 'overhead', 'chase', 'helicopter', 'trackside', 'comparison', 'driver', 'corner'];
export type CameraFollow = 'target' | 'compare' | 'both';
export const CAMERA_FOLLOWS: CameraFollow[] = ['target', 'compare', 'both'];

// The user's adjustments, the same for every mode: distance a multiple of the mode's own, height meters added, pitch
// degrees added (positive looks up), heading degrees added (turns the camera about what it looks at, or the driver's
// head)
export type CameraSettings = { mode: CameraMode; follow: CameraFollow; distance: number; height: number; pitch: number; heading: number };
export const DEFAULT_CAMERA: CameraSettings = { mode: 'free', follow: 'target', distance: 1, height: 0, pitch: 0, heading: 0 };
export const CAMERA_LIMITS = {
  distance: { min: 0.3, max: 3, step: 0.1 },
  height: { min: -20, max: 60, step: 1 },
  pitch: { min: -30, max: 30, step: 1 },
  heading: { min: -180, max: 180, step: 5 },
} as const;

export type Vec3 = [number, number, number];
// A car in the local frame: where it is (its drawn position), the way it points (degrees clockwise from north) and the
// slope it's on
export type RigCar = { at: Vec3; heading: number; slope: number };
// What the rig is told: the followed cars, the corner the clock is in (its stretch of the reference line, in the local
// frame) for Corner Focus and Trackside, and the cars' display scale (a chase camera stays outside a car drawn bigger)
export type RigInput = { target: RigCar | null; compare: RigCar | null; corner: Vec3[] | null; carScale?: number };
// up: the camera's up hint (straight down views need one that isn't vertical)
export type RigView = { eye: Vec3; look: Vec3; up: Vec3 };

const toRad = Math.PI / 180;
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const horizontal = (headingDeg: number): Vec3 => [Math.sin(headingDeg * toRad), Math.cos(headingDeg * toRad), 0];
const UP: Vec3 = [0, 0, 1];

export const clampSetting = <K extends keyof typeof CAMERA_LIMITS>(key: K, value: number) =>
  Number.isFinite(value) ? Math.min(CAMERA_LIMITS[key].max, Math.max(CAMERA_LIMITS[key].min, value)) : DEFAULT_CAMERA[key];

// The followed car, or the middle of both (facing the way the Target car does)
export function followed(input: RigInput, follow: CameraFollow): RigCar | null {
  const { target, compare } = input;
  if (follow === 'both' && target && compare) {
    return { at: scale(add(target.at, compare.at), 0.5), heading: target.heading, slope: (target.slope + compare.slope) / 2 };
  }
  if (follow === 'compare') return compare ?? target;
  return target ?? compare;
}

// A look point raised or lowered so the camera's pitch changes by `pitchDeg` as seen from the eye
function pitched(eye: Vec3, look: Vec3, pitchDeg: number): Vec3 {
  if (!pitchDeg) return look;
  const d = sub(look, eye);
  const flat = Math.hypot(d[0], d[1]);
  const angle = Math.atan2(d[2], flat) + pitchDeg * toRad;
  const clamped = Math.max(-89 * toRad, Math.min(80 * toRad, angle));
  return [look[0], look[1], eye[2] + Math.tan(clamped) * Math.max(flat, 1)];
}

// A corner's middle, its size (the farthest point from the middle) and the way the cars go through it
function cornerFrame(points: Vec3[]) {
  const n = points.length;
  const middle: Vec3 = scale(points.reduce((s, p) => add(s, p), [0, 0, 0] as Vec3), 1 / n);
  const radius = Math.max(20, ...points.map((p) => Math.hypot(p[0] - middle[0], p[1] - middle[1])));
  const through = sub(points[n - 1], points[0]);
  const heading = Math.hypot(through[0], through[1]) > 1 ? Math.atan2(through[0], through[1]) / toRad : 0;
  // Its outside: from the stretch's average towards the point halfway along it (a curve bulges outwards), else to the
  // right of the way through
  const apex = points[Math.floor(n / 2)];
  let out = sub(apex, middle);
  out[2] = 0;
  const len = Math.hypot(out[0], out[1]);
  out = len > 2 ? scale(out, 1 / len) : horizontal(heading + 90);
  return { middle, radius, heading, apex, out };
}

// Where the camera goes for a mode: null for Free Look, or when there's nothing to look at
export function rigView(settings: CameraSettings, input: RigInput): RigView | null {
  const { mode, distance, height, pitch, heading } = settings;
  if (mode === 'free') return null;
  const k = Math.max(CAMERA_LIMITS.distance.min, distance);
  const car = followed(input, mode === 'comparison' ? 'both' : settings.follow);

  if (mode === 'corner' || (mode === 'trackside' && input.corner && input.corner.length > 1)) {
    if (!input.corner || input.corner.length < 2) return null;
    const c = cornerFrame(input.corner);
    if (mode === 'corner') {
      const back = horizontal(c.heading + heading);
      const eye = add(sub(c.middle, scale(back, c.radius * 1.5 * k)), [0, 0, c.radius * 1.1 * k + height]);
      return { eye, look: pitched(eye, c.middle, pitch), up: UP };
    }
    // Trackside: a spot outside the corner, looking at the car as it goes by
    if (!car) return null;
    const spot = add(add(c.apex, scale(horizontal(Math.atan2(c.out[0], c.out[1]) / toRad + heading), 30 * k)), [0, 0, 6 + height]);
    const look = add(car.at, [0, 0, 1]);
    return { eye: spot, look: pitched(spot, look, pitch), up: UP };
  }
  if (!car) return null;
  const forward = horizontal(car.heading + heading);
  const s = Math.max(1, input.carScale ?? 1);

  switch (mode) {
    case 'overhead': {
      const look = car.at;
      const eye = add(look, [0, 0, 90 * k + height]);
      // North up, turned by the heading setting
      return { eye, look, up: horizontal(heading) };
    }
    case 'chase': {
      const eye = add(sub(car.at, scale(forward, 10 * k * s)), [0, 0, 3 * s + height]);
      const look = add(add(car.at, scale(forward, 4 * s)), [0, 0, s]);
      return { eye, look: pitched(eye, look, pitch), up: UP };
    }
    case 'helicopter': {
      const eye = add(sub(car.at, scale(forward, 60 * k)), [0, 0, 70 * k + height]);
      return { eye, look: pitched(eye, car.at, pitch), up: UP };
    }
    case 'comparison': {
      const { target, compare } = input;
      const apart = target && compare ? Math.hypot(target.at[0] - compare.at[0], target.at[1] - compare.at[1], target.at[2] - compare.at[2]) : 0;
      const range = Math.max(25 * s, apart * 1.3 + 15 * s) * k;
      const eye = add(sub(car.at, scale(forward, range * 0.8)), [0, 0, range * 0.6 + height]);
      return { eye, look: pitched(eye, car.at, pitch), up: UP };
    }
    case 'driver': {
      // In the seat, looking where the car points (and up or down its slope); the heading turns the driver's head
      const eye = add(add(car.at, scale(horizontal(car.heading), 0.2)), [0, 0, 1.05 + Math.max(0, height) * 0.1]);
      const ahead = add(eye, add(scale(forward, 40), [0, 0, 40 * car.slope]));
      return { eye, look: pitched(eye, ahead, pitch), up: UP };
    }
    case 'trackside': {
      // No corner to stand at: beside the track ahead of the car
      const side = horizontal(car.heading + 90 + heading);
      const eye = add(add(add(car.at, scale(horizontal(car.heading), 40 * k)), scale(side, 15 * k)), [0, 0, 5 + height]);
      return { eye, look: pitched(eye, add(car.at, [0, 0, 1]), pitch), up: UP };
    }
    default:
      return null;
  }
}

// One frame of easing towards a view: a share of the way that makes any move take about `seconds` whatever the frame
// rate (the driver's seat follows at once, as lag there reads as the car sliding)
export function easeShare(dt: number, mode: CameraMode): number {
  const seconds = mode === 'driver' ? 0.04 : mode === 'chase' ? 0.18 : 0.35;
  return 1 - Math.exp(-Math.max(0, dt) / seconds);
}

export function easeView(from: RigView, to: RigView, share: number): RigView {
  const mix = (a: Vec3, b: Vec3): Vec3 => [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share];
  return { eye: mix(from.eye, to.eye), look: mix(from.look, to.look), up: mix(from.up, to.up) };
}

// Saved camera settings read back: anything unknown or out of range falls back to the default
export function parseCameraSettings(raw: unknown): CameraSettings {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    mode: CAMERA_MODES.includes(v.mode as CameraMode) ? (v.mode as CameraMode) : DEFAULT_CAMERA.mode,
    follow: CAMERA_FOLLOWS.includes(v.follow as CameraFollow) ? (v.follow as CameraFollow) : DEFAULT_CAMERA.follow,
    distance: clampSetting('distance', Number(v.distance ?? DEFAULT_CAMERA.distance)),
    height: clampSetting('height', Number(v.height ?? DEFAULT_CAMERA.height)),
    pitch: clampSetting('pitch', Number(v.pitch ?? DEFAULT_CAMERA.pitch)),
    heading: clampSetting('heading', Number(v.heading ?? DEFAULT_CAMERA.heading)),
  };
}
