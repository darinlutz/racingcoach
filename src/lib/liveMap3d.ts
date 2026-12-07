// The Live Racing page's 3D map (src/components/LiveTrackMap3D.tsx), its geometry without React or deck.gl: the
// track's outline in meters around its middle, where a car at a LapDistPct sits on it and which way it points, which
// satellite tiles lie under the track, and how much larger than real the cars are drawn at a zoom. Pure, so
// scripts/live-map-3d.test.mjs runs it with node (npm run test:track-outlines).
//
// Live telemetry has no positions, heading or attitude for the cars, so each car is placed on the outline by its
// LapDistPct, like the 2D map, and points along the outline there, pitched with the road. The road's heights are the
// outline's altitudes (trackOutlines.ts' alts), above its lowest point; an outline without them is flat.

export type LatLon = [number, number];
export type Vec3 = [number, number, number];

const TILE_SIZE = 256;
const DEGREES = 180 / Math.PI;

// The outline in meters east and north of its middle (origin), point i at LapDistPct i / points.length, its length,
// and each point's height (m) above the outline's lowest point, lightly smoothed, or null when it has no altitudes
export type OutlineGeometry = { origin: LatLon; points: [number, number][]; length: number; heights: number[] | null };

// Points each way each height is averaged over, so the road's surface follows the hills rather than Alt's noise
const HEIGHT_SMOOTHING = 2;

// Meters east and north of origin (equirectangular, plenty accurate across a circuit); the same as lapModel3d.ts' toLocal
export function toLocal([lat0, lon0]: LatLon, [lat, lon]: LatLon): [number, number] {
  return [(lon - lon0) * 111_320 * Math.cos((lat0 * Math.PI) / 180), (lat - lat0) * 110_540];
}

// The reverse: [lon, lat], as deck.gl takes them
export function toLngLat([lat0, lon0]: LatLon, [east, north]: [number, number]): [number, number] {
  return [lon0 + east / (111_320 * Math.cos((lat0 * Math.PI) / 180)), lat0 + north / 110_540];
}

export function outlineGeometry(points: LatLon[], alts?: number[] | null): OutlineGeometry | null {
  const valid = points.filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));
  if (valid.length < 10 || valid.length !== points.length) return null;
  const origin: LatLon = [
    valid.reduce((sum, p) => sum + p[0], 0) / valid.length,
    valid.reduce((sum, p) => sum + p[1], 0) / valid.length,
  ];
  const local = valid.map((p) => toLocal(origin, p));
  let length = 0;
  for (let i = 0; i < local.length; i++) {
    const [a, b] = [local[i], local[(i + 1) % local.length]];
    length += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return { origin, points: local, length, heights: outlineHeights(alts, local.length) };
}

function outlineHeights(alts: number[] | null | undefined, count: number): number[] | null {
  if (!alts || alts.length !== count || !alts.every(Number.isFinite)) return null;
  const smoothed = alts.map((_, i) => {
    let sum = 0;
    for (let k = -HEIGHT_SMOOTHING; k <= HEIGHT_SMOOTHING; k++) sum += alts[(i + k + count) % count];
    return sum / (HEIGHT_SMOOTHING * 2 + 1);
  });
  const lowest = Math.min(...smoothed);
  return smoothed.map((h) => h - lowest);
}

// The road's height (m above its lowest point) at a share of the lap, between the outline's points; 0 when flat
export function heightAt(geometry: OutlineGeometry, pct: number): number {
  const { heights } = geometry;
  if (!heights) return 0;
  const f = wrap(pct) * heights.length;
  const i = Math.floor(f) % heights.length;
  return heights[i] + (heights[(i + 1) % heights.length] - heights[i]) * (f - Math.floor(f));
}

// The highest point's height (m above the lowest), 0 when flat
export const heightRange = (geometry: OutlineGeometry): number => (geometry.heights ? Math.max(...geometry.heights) : 0);

const wrap = (pct: number) => ((pct % 1) + 1) % 1;

// The point at a share of the lap, between the outline's points
export function pointAt(points: [number, number][], pct: number): [number, number] {
  const f = wrap(pct) * points.length;
  const i = Math.floor(f) % points.length;
  const [a, b] = [points[i], points[(i + 1) % points.length]];
  const t = f - Math.floor(f);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

// Which way the track goes at a share of the lap: degrees counterclockwise from east (deck.gl's yaw), from the
// outline span meters behind to span meters ahead, so a corner turns the car smoothly rather than point by point
export function headingAt(geometry: OutlineGeometry, pct: number, span = 8): number {
  const step = geometry.length > 0 ? span / geometry.length : 0.002;
  const [a, b] = [pointAt(geometry.points, pct - step), pointAt(geometry.points, pct + step)];
  return Math.atan2(b[1] - a[1], b[0] - a[0]) * DEGREES;
}

// A car on the track: where it is (meters from the origin, on the road, heights times heightScale), which way it
// points, and its pitch with the road (degrees, positive nose down, as deck.gl's getOrientation and lapModel3d.ts')
export type CarPlacement = { position: Vec3; yaw: number; pitch: number };

export function placeCar(geometry: OutlineGeometry, pct: number, heightScale = 1, span = 8): CarPlacement {
  const [x, y] = pointAt(geometry.points, pct);
  const step = geometry.length > 0 ? span / geometry.length : 0.002;
  const slope = ((heightAt(geometry, pct + step) - heightAt(geometry, pct - step)) * heightScale) / (2 * span);
  return {
    position: [x, y, heightAt(geometry, pct) * heightScale],
    yaw: headingAt(geometry, pct),
    pitch: -Math.atan(slope) * DEGREES,
  };
}

// The stretch of the outline between two shares of the lap (round the start/finish line when end < start), for the
// focus areas drawn on the road
// with each point's height (times heightScale)
export function stretch(geometry: OutlineGeometry, start: number, end: number, heightScale = 1): Vec3[] {
  const n = geometry.points.length;
  const from = Math.floor(start * n);
  const to = Math.ceil((end < start ? end + 1 : end) * n);
  const out: Vec3[] = [];
  for (let i = from; i <= to; i++) {
    const k = ((i % n) + n) % n;
    out.push([geometry.points[k][0], geometry.points[k][1], (geometry.heights?.[k] ?? 0) * heightScale]);
  }
  return out;
}

// A satellite tile and the [west, south, east, north] it covers
export type ImageryTile = { z: number; x: number; y: number; bounds: [number, number, number, number] };

// Web Mercator pixels at zoom 0 for [lat, lon], and back
function mercator([lat, lon]: LatLon): [number, number] {
  const phi = (lat * Math.PI) / 180;
  return [((lon + 180) / 360) * TILE_SIZE, ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * TILE_SIZE];
}
function unmercator([x, y]: [number, number]): LatLon {
  const lon = (x / TILE_SIZE) * 360 - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / TILE_SIZE))) * DEGREES;
  return [lat, lon];
}

// The tiles under the track and a margin round it, at the deepest zoom (at most maxZoom) that needs no more than
// maxTiles: the provider bills per tile, so the 3D view asks for a fixed, small set once rather than following the
// camera. A track too large for maxTiles even at minZoom gets none
export function imageryTiles(points: LatLon[], { maxTiles = 64, maxZoom = 17, minZoom = 12, margin = 0.15 } = {}): ImageryTile[] {
  if (points.length === 0) return [];
  const projected = points.map(mercator);
  const xs = projected.map((p) => p[0]);
  const ys = projected.map((p) => p[1]);
  let [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const pad = Math.max(x1 - x0, y1 - y0) * margin;
  [x0, x1, y0, y1] = [x0 - pad, x1 + pad, y0 - pad, y1 + pad];
  for (let z = maxZoom; z >= minZoom; z--) {
    const scale = 2 ** z / TILE_SIZE;
    const [tx0, tx1, ty0, ty1] = [Math.floor(x0 * scale), Math.floor(x1 * scale), Math.floor(y0 * scale), Math.floor(y1 * scale)];
    if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > maxTiles) continue;
    const tiles: ImageryTile[] = [];
    for (let x = tx0; x <= tx1; x++) {
      for (let y = ty0; y <= ty1; y++) {
        const [north, west] = unmercator([x / scale, y / scale]);
        const [south, east] = unmercator([(x + 1) / scale, (y + 1) / scale]);
        tiles.push({ z, x, y, bounds: [west, south, east, north] });
      }
    }
    return tiles;
  }
  return [];
}

// How many times real size the cars are drawn at a map zoom and latitude: true size close up (a chase camera), larger
// further out so every car is at least MIN_CAR_PIXELS long on screen even on a whole circuit, in powers of 2 so the
// caption beside the map doesn't flicker as it zooms
export const CAR_LENGTH = 4.6; // m, a GT3 car
export const MIN_CAR_PIXELS = 22;
export const MAX_CAR_SCALE = 64;
const EARTH_CIRCUMFERENCE = 40_075_016.686; // m
export function pixelsPerMeter(zoom: number, latitude: number): number {
  return (512 * 2 ** zoom) / (EARTH_CIRCUMFERENCE * Math.cos((latitude * Math.PI) / 180));
}
export function carScaleAt(zoom: number, latitude: number): number {
  const ppm = pixelsPerMeter(zoom, latitude);
  if (!Number.isFinite(ppm) || ppm <= 0) return 1;
  const wanted = MIN_CAR_PIXELS / (CAR_LENGTH * ppm);
  if (wanted <= 1) return 1;
  return Math.min(MAX_CAR_SCALE, 2 ** Math.ceil(Math.log2(wanted) - 1e-9));
}

// Overview's four cameras (Cam 1-4): the lap cut into CAMERA_AREAS equal shares from the start/finish line (Cam 1 the
// first quarter, the start/finish line to 25%), each seen from outside the circuit looking in across its quarter,
// tilted and zoomed to fill the view, so the rest of the track is the backdrop. Auto Switch picks the camera of the
// quarter the session's leader is in.
export const CAMERA_AREAS = 4;

// The camera (0 to CAMERA_AREAS - 1) whose quarter of the lap a car at a LapDistPct is in
export function cameraArea(pct: number): number {
  return Math.min(CAMERA_AREAS - 1, Math.floor(wrap(pct) * CAMERA_AREAS));
}

export const AREA_CAMERA_PITCH = 55;
// The quarter fills this share of the view each way, the rest a margin
const AREA_CAMERA_FILL = 0.8;
const AREA_CAMERA_ZOOM = { min: 12, max: 19 };

// A camera's view of its quarter: the point it looks at (meters east and north of the origin, and its height), the way
// it faces (deck.gl's bearing: degrees clockwise from north), its tilt and its map zoom for a view width × height px
export type AreaCamera = { center: [number, number]; height: number; bearing: number; pitch: number; zoom: number };

export function areaCamera(
  geometry: OutlineGeometry,
  area: number,
  { width, height, heightScale = 0, pitch = AREA_CAMERA_PITCH }: { width: number; height: number; heightScale?: number; pitch?: number }
): AreaCamera {
  const quarter = Math.min(CAMERA_AREAS - 1, Math.max(0, Math.floor(area)));
  const path = stretch(geometry, quarter / CAMERA_AREAS, (quarter + 1) / CAMERA_AREAS, heightScale);
  const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);
  const q: [number, number] = [mean(path.map((p) => p[0])), mean(path.map((p) => p[1]))];
  const middle: [number, number] = [mean(geometry.points.map((p) => p[0])), mean(geometry.points.map((p) => p[1]))];
  // Facing from the quarter toward the circuit's middle, i.e. standing outside it looking in; a quarter around the
  // middle itself (a figure eight's crossing) faces across the track there instead
  let [fx, fy] = [middle[0] - q[0], middle[1] - q[1]];
  if (Math.hypot(fx, fy) < Math.max(10, geometry.length * 0.01)) {
    const yaw = (headingAt(geometry, (quarter + 0.5) / CAMERA_AREAS, 40) * Math.PI) / 180;
    [fx, fy] = [-Math.sin(yaw), Math.cos(yaw)];
  }
  const norm = Math.hypot(fx, fy) || 1;
  [fx, fy] = [fx / norm, fy / norm];
  const [rx, ry] = [fy, -fx]; // to the camera's right
  const us = path.map((p) => (p[0] - q[0]) * rx + (p[1] - q[1]) * ry);
  const vs = path.map((p) => (p[0] - q[0]) * fx + (p[1] - q[1]) * fy);
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  const [cu, cv] = [(u0 + u1) / 2, (v0 + v1) / 2];
  const center: [number, number] = [q[0] + rx * cu + fx * cv, q[1] + ry * cu + fy * cv];
  // Tilted, the ground's depth takes about cos(pitch) of its length on screen
  const across = Math.max(u1 - u0, 50);
  const deep = Math.max((v1 - v0) * Math.cos((pitch * Math.PI) / 180), 30);
  const ppm = Math.min((width * AREA_CAMERA_FILL) / across, (height * AREA_CAMERA_FILL) / deep);
  const metersPerPixelAtZoom0 = (EARTH_CIRCUMFERENCE * Math.cos((geometry.origin[0] * Math.PI) / 180)) / 512;
  const zoom = Math.log2(ppm * metersPerPixelAtZoom0);
  return {
    center,
    height: mean(path.map((p) => p[2])),
    bearing: (Math.atan2(fx, fy) * DEGREES + 360) % 360,
    pitch,
    zoom: Number.isFinite(zoom) ? Math.min(AREA_CAMERA_ZOOM.max, Math.max(AREA_CAMERA_ZOOM.min, zoom)) : AREA_CAMERA_ZOOM.min,
  };
}
