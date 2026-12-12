// The 3D Camera Manager's camera model (docs/broadcast-cameras.md): the Live Racing 3D map's four broadcast cameras,
// Cam 1-4, one per quarter of the lap (liveMap3d.ts' CAMERA_AREAS and cameraArea, unchanged), as the Admin page edits
// them and the Live Racing page draws them. Pure (no I/O, React or deck.gl), so scripts/broadcast-cameras.test.mjs
// runs it with node.
//
// Coordinates are the 3D map's own (liveMap3d.ts): meters east (x) and north (y) of the track outline's middle, and
// heights in meters above the outline's lowest point, the level the satellite imagery is drawn at (z). Angles are
// deck.gl MapView's: heading is the bearing, degrees clockwise from north (0 north, 90 east); tilt is the pitch,
// degrees from looking straight down (0 straight down, 80 nearly level, deck.gl's limit); the field of view is the
// vertical one, in degrees. MapView has no roll, so there is none.
//
// Two kinds of camera, resolved in this order (resolveCameras):
// 1. A track's custom camera: where the camera stands (latitude and longitude, so it doesn't move when the outline's
//    middle does), its altitude, heading, tilt and field of view. Nothing else is stored: the point it looks at, its
//    zoom and its coverage all follow from those, so they can never disagree.
// 2. The global default for that camera number: the existing camera (areaCamera: inside the circuit, on the line from
//    its middle toward the quarter, looking out at the track) with its tilt, framing share and field of view. It is
//    worked out from each track's own geometry, never a fixed position, so it fits every track.
// 3. The built-in default, the Live Racing page's camera before the manager existed (BUILT_IN_DEFAULTS), when the
//    global defaults are missing or invalid.

import {
  AREA_CAMERA_PITCH,
  AREA_CAMERA_SHARE,
  AREA_CAMERA_SHARE_RANGE,
  CAMERA_AREAS,
  DEFAULT_FOVY,
  altitudeOfFovy,
  areaCamera,
  headingAt,
  metersPerPixelAtZoom0,
  stretch,
  toLngLat,
  toLocal,
  type LatLon,
  type OutlineGeometry,
} from '../liveMap3d.ts';

export type CameraNumber = 1 | 2 | 3 | 4;
export const CAMERA_NUMBERS: CameraNumber[] = [1, 2, 3, 4];
// Blue, green, orange and purple, everywhere a camera is drawn
export const CAMERA_COLORS: Record<CameraNumber, string> = { 1: '#3b82f6', 2: '#22c55e', 3: '#f97316', 4: '#a855f7' };

// The Live Racing map's box is 4:3 (LiveRacing.tsx), so coverage is measured in a 4:3 view, 1200 × 900 px
export const REFERENCE_VIEW = { width: 1200, height: 900 };
export const REFERENCE_ASPECT = REFERENCE_VIEW.width / REFERENCE_VIEW.height;

// Each setting's range and the steps of its fine and coarse buttons
export const RANGES = {
  // meters east or north of the outline's middle
  position: { min: -20_000, max: 20_000, fine: 0.5, coarse: 10 },
  // meters above the outline's lowest point
  altitude: { min: 2, max: 3_000, fine: 0.5, coarse: 10 },
  heading: { min: 0, max: 360, fine: 0.5, coarse: 10 },
  tilt: { min: 0, max: 80, fine: 0.5, coarse: 5 },
  fov: { min: 10, max: 90, fine: 0.5, coarse: 5 },
  // the default cameras' framing: the share of the quarter's width the view takes in at the track
  share: { min: AREA_CAMERA_SHARE_RANGE.min, max: AREA_CAMERA_SHARE_RANGE.max, fine: 0.01, coarse: 0.05 },
  // percent of the camera's quarter of the track in view
  coverage: { min: 1, max: 100, fine: 1, coarse: 10 },
};

// A track's own camera
export type CustomCamera = { lat: number; lon: number; altitudeM: number; headingDeg: number; tiltDeg: number; fovDeg: number };
// A global default: how the existing camera is set up for that camera number
export type DefaultCamera = { tiltDeg: number; share: number; fovDeg: number };
// The Live Racing page's cameras before the 3D Camera Manager, the same for all four
export const BUILT_IN_DEFAULT: DefaultCamera = { tiltDeg: AREA_CAMERA_PITCH, share: AREA_CAMERA_SHARE, fovDeg: round(DEFAULT_FOVY, 2) };
export const BUILT_IN_DEFAULTS: DefaultCamera[] = CAMERA_NUMBERS.map(() => ({ ...BUILT_IN_DEFAULT }));

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}
const inRange = (value: unknown, { min, max }: { min: number; max: number }) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
export const clamp = (value: number, { min, max }: { min: number; max: number }) => Math.min(max, Math.max(min, value));
export const normalizeHeading = (deg: number) => ((deg % 360) + 360) % 360;

export function validCustom(c: unknown): c is CustomCamera {
  const v = c as CustomCamera | null;
  return (
    !!v &&
    inRange(v.lat, { min: -90, max: 90 }) &&
    inRange(v.lon, { min: -180, max: 180 }) &&
    inRange(v.altitudeM, RANGES.altitude) &&
    inRange(v.headingDeg, { min: 0, max: 360 }) &&
    inRange(v.tiltDeg, RANGES.tilt) &&
    inRange(v.fovDeg, RANGES.fov)
  );
}

export function validDefault(d: unknown): d is DefaultCamera {
  const v = d as DefaultCamera | null;
  return !!v && inRange(v.tiltDeg, RANGES.tilt) && inRange(v.share, RANGES.share) && inRange(v.fovDeg, RANGES.fov);
}

// Reasons a custom camera can't be saved for this track (none: it can): beyond the position range from the track's
// middle, or outside the other ranges
export type CameraProblem = 'outOfRange' | 'tooFar';
export function customProblems(geometry: OutlineGeometry, c: CustomCamera): CameraProblem[] {
  if (!validCustom(c)) return ['outOfRange'];
  const [x, y] = toLocal(geometry.origin, [c.lat, c.lon]);
  return inRange(x, RANGES.position) && inRange(y, RANGES.position) ? [] : ['tooFar'];
}

// ---------------------------------------------------------------------------------------------------------------
// A camera in the map's meters

export type Vec3 = [number, number, number];
export type LocalCamera = { eye: [number, number]; altitude: number; heading: number; tilt: number; fov: number };

export function toLocalCamera(geometry: OutlineGeometry, c: CustomCamera): LocalCamera {
  return { eye: toLocal(geometry.origin, [c.lat, c.lon]), altitude: c.altitudeM, heading: c.headingDeg, tilt: c.tiltDeg, fov: c.fovDeg };
}

// Back to what is stored, every setting within its range
export function fromLocalCamera(geometry: OutlineGeometry, c: LocalCamera): CustomCamera {
  const [x, y] = [clamp(c.eye[0], RANGES.position), clamp(c.eye[1], RANGES.position)];
  const [lon, lat] = toLngLat(geometry.origin, [x, y]);
  return {
    lat: round(lat, 8),
    lon: round(lon, 8),
    altitudeM: round(clamp(c.altitude, RANGES.altitude), 2),
    headingDeg: round(normalizeHeading(c.heading), 2),
    tiltDeg: round(clamp(c.tilt, RANGES.tilt), 2),
    fovDeg: round(clamp(c.fov, RANGES.fov), 2),
  };
}

const RAD = Math.PI / 180;
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);

// The quarter of the lap a camera covers (Cam n: (n - 1) / 4 to n / 4 of the way round), its points at heightScale
export const areaPath = (geometry: OutlineGeometry, n: CameraNumber, heightScale = 1): Vec3[] =>
  stretch(geometry, (n - 1) / CAMERA_AREAS, n / CAMERA_AREAS, heightScale);

// The height of the ground a camera looks at: its quarter's mean road height (as areaCamera's)
export const areaHeight = (geometry: OutlineGeometry, n: CameraNumber, heightScale = 1): number => mean(areaPath(geometry, n, heightScale).map((p) => p[2]));

// The way a camera looks (unit vector), to its right and up on its screen
export function cameraBasis(c: Pick<LocalCamera, 'heading' | 'tilt'>): { forward: Vec3; right: Vec3; up: Vec3 } {
  const [h, t] = [c.heading * RAD, c.tilt * RAD];
  const forward: Vec3 = [Math.sin(t) * Math.sin(h), Math.sin(t) * Math.cos(h), -Math.cos(t)];
  const right: Vec3 = [Math.cos(h), -Math.sin(h), 0];
  const up: Vec3 = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  return { forward, right, up };
}

// The point on the ground (at planeZ) the camera looks at, and how far it is from the camera. A camera at or below
// that ground looks at a point 1 m below it, so it always has one
export function cameraTarget(c: LocalCamera, planeZ: number): { target: Vec3; distance: number } {
  const clearance = Math.max(1, c.altitude - planeZ);
  const t = Math.min(c.tilt, RANGES.tilt.max) * RAD;
  const ground = clearance * Math.tan(t);
  const h = c.heading * RAD;
  return { target: [c.eye[0] + Math.sin(h) * ground, c.eye[1] + Math.cos(h) * ground, c.altitude - clearance], distance: clearance / Math.cos(t) };
}

// A view as deck.gl's MapView takes it, in the map's meters: the point it looks at and that point's height, its
// bearing, pitch, zoom (for a view viewHeight px high) and vertical field of view
export type MapCameraView = { center: [number, number]; height: number; bearing: number; pitch: number; zoom: number; fovy: number };

// Where deck.gl must look for the camera to stand at c: MapView puts the camera altitudeOfFovy(fovy) view heights
// from the point it looks at, a view height being viewHeight × meters per pixel at that zoom
export function viewOfCamera(geometry: OutlineGeometry, c: LocalCamera, planeZ: number, viewHeight: number): MapCameraView {
  const { target, distance } = cameraTarget(c, planeZ);
  const metersPerPixel = distance / (altitudeOfFovy(c.fov) * Math.max(1, viewHeight));
  return {
    center: [target[0], target[1]],
    height: target[2],
    bearing: normalizeHeading(c.heading),
    pitch: Math.min(c.tilt, RANGES.tilt.max),
    zoom: Math.log2(metersPerPixelAtZoom0(geometry) / metersPerPixel),
    fovy: c.fov,
  };
}

// The reverse: where the camera of a deck.gl view stands (the 3D preview's controller moves the view; this turns it
// back into the camera's settings)
export function cameraOfView(geometry: OutlineGeometry, v: MapCameraView, viewHeight: number): LocalCamera {
  const distance = altitudeOfFovy(v.fovy) * Math.max(1, viewHeight) * (metersPerPixelAtZoom0(geometry) / 2 ** v.zoom);
  const [h, t] = [v.bearing * RAD, v.pitch * RAD];
  const ground = distance * Math.sin(t);
  return {
    eye: [v.center[0] - Math.sin(h) * ground, v.center[1] - Math.cos(h) * ground],
    altitude: v.height + distance * Math.cos(t),
    heading: normalizeHeading(v.bearing),
    tilt: v.pitch,
    fov: v.fovy,
  };
}

// A default camera as it stands on this track, in a view width × height px (the existing areaCamera, unchanged)
export function defaultView(
  geometry: OutlineGeometry,
  n: CameraNumber,
  d: DefaultCamera,
  { width, height, heightScale = 1 }: { width: number; height: number; heightScale?: number }
): MapCameraView {
  const cam = areaCamera(geometry, n - 1, { width, height, heightScale, pitch: d.tiltDeg, share: d.share, fovy: d.fovDeg });
  return { center: cam.center, height: cam.height, bearing: cam.bearing, pitch: cam.pitch, zoom: cam.zoom, fovy: cam.fovy };
}

export function defaultCamera(geometry: OutlineGeometry, n: CameraNumber, d: DefaultCamera, view = REFERENCE_VIEW, heightScale = 1): LocalCamera {
  return cameraOfView(geometry, defaultView(geometry, n, d, { ...view, heightScale }), view.height);
}

// ---------------------------------------------------------------------------------------------------------------
// What a camera sees

// Where a point appears on the camera's screen: x and y from -1 to 1 across and up the view when it's in view, and
// its depth (meters along the view); null behind the camera
export function projectPoint(c: LocalCamera, p: Vec3, aspect = REFERENCE_ASPECT): { x: number; y: number; depth: number } | null {
  const { forward, right, up } = cameraBasis(c);
  const v: Vec3 = [p[0] - c.eye[0], p[1] - c.eye[1], p[2] - c.altitude];
  const depth = v[0] * forward[0] + v[1] * forward[1] + v[2] * forward[2];
  if (depth <= 0.5) return null;
  const tanV = Math.tan((c.fov / 2) * RAD);
  const x = (v[0] * right[0] + v[1] * right[1] + v[2] * right[2]) / (depth * tanV * aspect);
  const y = (v[0] * up[0] + v[1] * up[1] + v[2] * up[2]) / (depth * tanV);
  return { x, y, depth };
}

export function inView(c: LocalCamera, p: Vec3, aspect = REFERENCE_ASPECT): boolean {
  const s = projectPoint(c, p, aspect);
  return s !== null && Math.abs(s.x) <= 1 && Math.abs(s.y) <= 1;
}

// Camera coverage: the percentage of the camera's own quarter of the track in view (its outline points, evenly
// spaced along the track, drawn at heightScale and seen through the camera's real perspective in the 4:3 reference
// view). Not the share of the lap the camera is on air for: that is always a quarter.
export function coveragePercent(geometry: OutlineGeometry, n: CameraNumber, c: LocalCamera, heightScale = 1, aspect = REFERENCE_ASPECT): number {
  const path = areaPath(geometry, n, heightScale);
  if (path.length === 0) return 0;
  return (100 * path.filter((p) => inView(c, p, aspect)).length) / path.length;
}

// Which cameras see each of the outline's points (a bit per camera: Cam 1 is 1, Cam 2 is 2, ...): 0 is a gap in the
// coverage, more than one bit an overlap
export function visibilityByPoint(geometry: OutlineGeometry, cameras: LocalCamera[], heightScale = 1, aspect = REFERENCE_ASPECT): number[] {
  const all = stretch(geometry, 0, 0.9999, heightScale).slice(0, geometry.points.length);
  return all.map((p) => cameras.reduce((mask, c, i) => (inView(c, p, aspect) ? mask | (1 << i) : mask), 0));
}
export const cameraCount = (mask: number) => (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1) + ((mask >> 3) & 1);

// The ground the camera's view takes in, at planeZ: its four corners (bottom left, bottom right, top right, top left
// of the screen), where the corner rays meet the ground; a ray at or above the horizon, or meeting the ground beyond
// maxRange, is cut off at maxRange
export function footprint(c: LocalCamera, planeZ: number, maxRange: number, aspect = REFERENCE_ASPECT): [number, number][] {
  const { forward, right, up } = cameraBasis(c);
  const tanV = Math.tan((c.fov / 2) * RAD);
  const tanH = tanV * aspect;
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx, sy]) => {
    const d: Vec3 = [0, 1, 2].map((k) => forward[k] + right[k] * sx * tanH + up[k] * sy * tanV) as Vec3;
    const flat = Math.hypot(d[0], d[1]) || 1;
    if (d[2] < -1e-6) {
      const t = (planeZ - c.altitude) / d[2];
      if (t > 0 && t * flat <= maxRange) return [c.eye[0] + d[0] * t, c.eye[1] + d[1] * t];
    }
    return [c.eye[0] + (d[0] / flat) * maxRange, c.eye[1] + (d[1] / flat) * maxRange];
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Coverage as a control: it moves the camera rather than being stored, so it never competes with the other settings

// Bisection on a setting whose coverage rises with it: the value in [lo, hi] (searched on a log scale when log) that
// comes nearest the wanted coverage
function solveRising(cover: (v: number) => number, wanted: number, lo: number, hi: number, log: boolean): number {
  const f = (v: number) => cover(v) - wanted;
  if (f(lo) >= 0) return lo;
  if (f(hi) <= 0) return hi;
  let [a, b] = log ? [Math.log(lo), Math.log(hi)] : [lo, hi];
  const real = (v: number) => (log ? Math.exp(v) : v);
  for (let i = 0; i < 40; i++) {
    const m = (a + b) / 2;
    if (f(real(m)) < 0) a = m;
    else b = m;
  }
  return real(b);
}

// A custom camera moved along its line of sight, nearer or further from the point it looks at, until the wanted
// percentage of its quarter is in view (or as near as its altitude range allows). Heading, tilt and field of view
// stay as they are
export function dollyToCoverage(geometry: OutlineGeometry, n: CameraNumber, c: LocalCamera, wantedPercent: number, heightScale = 1): LocalCamera {
  const planeZ = areaHeight(geometry, n, heightScale);
  const { target } = cameraTarget(c, planeZ);
  const { forward } = cameraBasis(c);
  const cosT = Math.max(1e-3, -forward[2]);
  const at = (d: number): LocalCamera => ({ ...c, eye: [target[0] - forward[0] * d, target[1] - forward[1] * d], altitude: target[2] + d * cosT });
  const lo = Math.max(1, (RANGES.altitude.min - target[2]) / cosT);
  const hi = Math.max(lo + 1, (RANGES.altitude.max - target[2]) / cosT);
  const d = solveRising((v) => coveragePercent(geometry, n, at(v), heightScale), clamp(wantedPercent, RANGES.coverage), lo, hi, true);
  return at(d);
}

// A default camera's framing share that gives the wanted coverage (on this track, in the reference view)
export function shareForCoverage(geometry: OutlineGeometry, n: CameraNumber, d: DefaultCamera, wantedPercent: number, heightScale = 1): number {
  const cover = (share: number) => coveragePercent(geometry, n, defaultCamera(geometry, n, { ...d, share }, REFERENCE_VIEW, heightScale), heightScale);
  return round(solveRising(cover, clamp(wantedPercent, RANGES.coverage), RANGES.share.min, RANGES.share.max, false), 3);
}

// A custom camera turned to look at a point on the ground, standing where it is: heading and tilt change
export function lookAt(c: LocalCamera, target: Vec3): LocalCamera {
  const [dx, dy, dz] = [target[0] - c.eye[0], target[1] - c.eye[1], target[2] - c.altitude];
  const ground = Math.hypot(dx, dy);
  if (ground < 0.01) return { ...c, tilt: 0 };
  const tilt = dz < 0 ? Math.atan2(ground, -dz) / RAD : RANGES.tilt.max;
  return { ...c, heading: normalizeHeading(Math.atan2(dx, dy) / RAD), tilt: clamp(tilt, RANGES.tilt) };
}

// ---------------------------------------------------------------------------------------------------------------
// Copying between cameras and tracks: relative to each camera's quarter, so a camera copied to a larger track or
// another quarter stands in the same place relative to its own stretch of track, not at the same meters

// A quarter's frame: its middle, the way from the circuit's middle out to it, and its size (the furthest of its
// points from its middle, at least 50 m)
export type AreaFrame = { origin: [number, number]; forward: [number, number]; scale: number };

export function areaFrame(geometry: OutlineGeometry, n: CameraNumber): AreaFrame {
  const path = areaPath(geometry, n, 0);
  const middle: [number, number] = [mean(geometry.points.map((p) => p[0])), mean(geometry.points.map((p) => p[1]))];
  const origin: [number, number] = [mean(path.map((p) => p[0])), mean(path.map((p) => p[1]))];
  let [fx, fy] = [origin[0] - middle[0], origin[1] - middle[1]];
  if (Math.hypot(fx, fy) < Math.max(10, geometry.length * 0.01)) {
    const yaw = headingAt(geometry, (n - 0.5) / CAMERA_AREAS, 40) * RAD;
    [fx, fy] = [-Math.sin(yaw), Math.cos(yaw)];
  }
  const norm = Math.hypot(fx, fy) || 1;
  const scale = Math.max(50, ...path.map((p) => Math.hypot(p[0] - origin[0], p[1] - origin[1])));
  return { origin, forward: [fx / norm, fy / norm], scale };
}

export function cameraStart(geometry: OutlineGeometry, number: CameraNumber, heightScale = 1): CustomCamera {
  const path = areaPath(geometry, number, heightScale);
  const frame = areaFrame(geometry, number);
  const inward = Math.atan2(-frame.forward[0], -frame.forward[1]) / RAD;
  const highest = Math.max(...path.map((point) => point[2]));
  const preferredTilt = clamp(56 - 8 * Math.log2(frame.scale / 450), { min: 45, max: 64 });
  let bestScore = Infinity;
  let best = defaultCamera(geometry, number, BUILT_IN_DEFAULT, REFERENCE_VIEW, heightScale);
  for (const fov of [BUILT_IN_DEFAULT.fovDeg, 50, 65, 85]) {
    const vertical = Math.tan(fov * RAD / 2) * 0.9;
    const horizontal = vertical * REFERENCE_ASPECT;
    for (let offset = -180; offset < 180; offset += 10) {
      const heading = normalizeHeading(inward + offset);
      for (const tilt of [42, 50, 56, 60, 66]) {
        const { right, up, forward } = cameraBasis({ heading, tilt });
        let leftEdge = Infinity, rightEdge = -Infinity, bottomEdge = Infinity, topEdge = -Infinity;
        for (const [east, north, height] of path) {
          const across = east * right[0] + north * right[1];
          const rise = east * up[0] + north * up[1] + height * up[2];
          const depth = east * forward[0] + north * forward[1] + height * forward[2];
          leftEdge = Math.min(leftEdge, across + horizontal * depth);
          rightEdge = Math.max(rightEdge, across - horizontal * depth);
          bottomEdge = Math.min(bottomEdge, rise + vertical * depth);
          topEdge = Math.max(topEdge, rise - vertical * depth);
        }
        const across = (leftEdge + rightEdge) / 2;
        const rise = (bottomEdge + topEdge) / 2;
        const depth = Math.min(
          (leftEdge - rightEdge) / (2 * horizontal),
          (bottomEdge - topEdge) / (2 * vertical),
          (highest + 15 - rise * up[2]) / forward[2]
        );
        const coordinate = (axis: number) => across * right[axis] + rise * up[axis] + depth * forward[axis];
        const altitude = coordinate(2);
        if (altitude > RANGES.altitude.max) continue;
        const eye: [number, number] = [coordinate(0), coordinate(1)];
        const distance = Math.hypot(eye[0] - frame.origin[0], eye[1] - frame.origin[1]);
        const score = Math.hypot(distance, altitude - highest) / frame.scale + Math.abs(offset) / 240 + Math.abs(tilt - preferredTilt) / 35;
        if (score < bestScore) {
          bestScore = score;
          best = { eye, altitude, heading, tilt, fov };
        }
      }
    }
    if (bestScore < Infinity) break;
  }
  return fromLocalCamera(geometry, best);
}

// A camera in its quarter's frame: along and across it and its altitude, in the quarter's size; its heading from the
// frame's; tilt and field of view as they are
export type RelativeCamera = { along: number; across: number; altitude: number; heading: number; tilt: number; fov: number };

const frameBearing = (f: AreaFrame) => Math.atan2(f.forward[0], f.forward[1]) / RAD;

export function toRelative(geometry: OutlineGeometry, n: CameraNumber, c: CustomCamera): RelativeCamera {
  const f = areaFrame(geometry, n);
  const local = toLocalCamera(geometry, c);
  const [dx, dy] = [local.eye[0] - f.origin[0], local.eye[1] - f.origin[1]];
  const [rx, ry] = [f.forward[1], -f.forward[0]];
  return {
    along: (dx * f.forward[0] + dy * f.forward[1]) / f.scale,
    across: (dx * rx + dy * ry) / f.scale,
    altitude: local.altitude / f.scale,
    heading: normalizeHeading(local.heading - frameBearing(f)),
    tilt: local.tilt,
    fov: local.fov,
  };
}

export function fromRelative(geometry: OutlineGeometry, n: CameraNumber, r: RelativeCamera): CustomCamera {
  const f = areaFrame(geometry, n);
  const [rx, ry] = [f.forward[1], -f.forward[0]];
  return fromLocalCamera(geometry, {
    eye: [f.origin[0] + (f.forward[0] * r.along + rx * r.across) * f.scale, f.origin[1] + (f.forward[1] * r.along + ry * r.across) * f.scale],
    altitude: r.altitude * f.scale,
    heading: r.heading + frameBearing(f),
    tilt: r.tilt,
    fov: r.fov,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Resolving a track's four cameras

export type CameraSource = 'custom' | 'default' | 'builtIn';
// What the server sends: the global defaults (null when none are saved) and the track's custom cameras (index 0 is
// Cam 1, null where it inherits), and a revision that changes whenever either does
export type CameraSet = { revision: string; defaults: (DefaultCamera | null)[] | null; custom: (CustomCamera | null)[] };
export type ResolvedCamera = { number: CameraNumber; source: CameraSource; custom: CustomCamera | null; defaults: DefaultCamera };

// 1. the track's custom camera, 2. the global default for that camera, 3. the built-in default. Anything invalid is
// skipped, never used
export function resolveCameras(set: CameraSet | null | undefined): ResolvedCamera[] {
  return CAMERA_NUMBERS.map((number, i) => {
    const custom = set?.custom?.[i];
    const def = set?.defaults?.[i];
    const defaults = validDefault(def) ? def : BUILT_IN_DEFAULTS[i];
    if (validCustom(custom)) return { number, source: 'custom', custom, defaults };
    return { number, source: validDefault(def) ? 'default' : 'builtIn', custom: null, defaults };
  });
}

// The view a resolved camera gives on this track, in a view width × height px with the hills at heightScale
export function resolvedView(
  geometry: OutlineGeometry,
  cam: ResolvedCamera,
  { width, height, heightScale = 1 }: { width: number; height: number; heightScale?: number }
): MapCameraView {
  if (cam.custom) return viewOfCamera(geometry, toLocalCamera(geometry, cam.custom), areaHeight(geometry, cam.number, heightScale), height);
  return defaultView(geometry, cam.number, cam.defaults, { width, height, heightScale });
}

// The camera a resolved camera is, where it stands, in the reference view
export function resolvedCamera(geometry: OutlineGeometry, cam: ResolvedCamera, heightScale = 1): LocalCamera {
  return cam.custom ? toLocalCamera(geometry, cam.custom) : defaultCamera(geometry, cam.number, cam.defaults, REFERENCE_VIEW, heightScale);
}

// How many of a track's cameras are its own: Default (none), Partial (some) or Custom (all four)
export type ConfigStatus = 'default' | 'partial' | 'custom';
export const configStatus = (customCount: number): ConfigStatus => (customCount <= 0 ? 'default' : customCount >= CAMERA_NUMBERS.length ? 'custom' : 'partial');

export type { LatLon };
