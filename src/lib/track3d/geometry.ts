// 3D Track Analysis's lap geometry (docs/track-3d-analysis.md), pure: no Cesium, React or I/O, so Node tests it
// (scripts/track3d.test.mjs) and Live Racing or the TV can feed it later. Turns a lap's samples (src/lib/lapData.ts)
// into the line the viewer draws, downsampled for drawing only: the lap's own samples stay what every engineering
// figure is measured from. A sample is kept every MIN_STEP_M along the line, and wherever the brake, throttle or gear
// changes enough, so the braking and throttle transitions are never smoothed away.
//
// Positions are the lap file's Lat/Lon (iRacing's own; ACC and AC laps' world coordinates are placed on the earth by
// the server before the file reaches the page, src/lib/worldPositions.ts). Nothing here moves a lap's sample to fit
// imagery: a track's calibration (calibration.ts) is applied to a copy of the drawn line (`calibratedLine`).

import { transformer, type MapTransform } from './calibration.ts';

export type LapPoint3D = {
  // Index of the lap sample this point is, so a pick on the line finds the sample itself
  index: number;
  lat: number;
  lon: number;
  // The lap file's Alt (m), NaN when it has none (Garage 61 exports, laps before their .ibt was read)
  alt: number;
  pct: number;
  // Seconds into the lap
  t: number;
  speed: number;
  throttle: number;
  brake: number;
  gear: number;
};

// approximate: placed on the track's centerline by lap position (`approximateLine`), not the lap's own positions, so
// never shown as a precise line
export type LapLine3D = { points: LapPoint3D[]; hasAltitude: boolean; lengthMeters: number; approximate?: boolean };

// What the geometry needs of LapSamples (structural, so tests can pass plain arrays)
export type LapSamplesLike = {
  pcts: number[];
  lats: number[];
  lons: number[];
  alts: number[];
  speeds: number[];
  throttles: number[];
  brakes: number[];
  gears: number[];
};

// Kept at least this often along the line (m), plus every pedal or gear change past these
export const MIN_STEP_M = 3;
const PEDAL_STEP = 0.05;
// Most points one line is drawn with; the step grows past it
export const MAX_POINTS = 4000;

const EARTH_RADIUS_M = 6371008.8;

export function distanceMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

// A real position: iRacing writes 0, 0 before its .ibt is read in, and a missing cell is NaN
const placed = (lat: number, lon: number) =>
  Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

// The lap's drawable line, or null when it has too few track positions to draw (the viewer then says why)
export function lapLine3D(samples: LapSamplesLike, lapSeconds: number): LapLine3D | null {
  const n = samples.pcts.length;
  if (n < 2) return null;
  const sampleSeconds = Number.isFinite(lapSeconds) && lapSeconds > 0 ? lapSeconds / n : 1 / 60;
  const all: LapPoint3D[] = [];
  let lengthMeters = 0;
  for (let i = 0; i < n; i++) {
    const lat = samples.lats[i];
    const lon = samples.lons[i];
    if (!placed(lat, lon)) continue;
    const point: LapPoint3D = {
      index: i,
      lat,
      lon,
      alt: Number.isFinite(samples.alts[i]) ? samples.alts[i] : NaN,
      pct: samples.pcts[i],
      t: i * sampleSeconds,
      speed: samples.speeds[i],
      throttle: samples.throttles[i],
      brake: samples.brakes[i],
      gear: samples.gears[i],
    };
    if (all.length > 0) lengthMeters += distanceMeters(all[all.length - 1], point);
    all.push(point);
  }
  if (all.length < 10) return null;
  const step = Math.max(MIN_STEP_M, lengthMeters / MAX_POINTS);
  const points = simplify(all, step);
  return { points, hasAltitude: points.filter((p) => Number.isFinite(p.alt)).length > points.length * 0.9, lengthMeters };
}

// Keeps the first and last point, one every `step` meters, and each point where a pedal or the gear has changed
// since the last kept one
export function simplify(points: LapPoint3D[], step: number): LapPoint3D[] {
  if (points.length <= 2) return points.slice();
  const kept = [points[0]];
  let since = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const last = kept[kept.length - 1];
    since += distanceMeters(points[i - 1], points[i]);
    const pedals =
      Math.abs(points[i].brake - last.brake) >= PEDAL_STEP ||
      Math.abs(points[i].throttle - last.throttle) >= PEDAL_STEP ||
      (Number.isFinite(points[i].gear) && points[i].gear !== last.gear);
    if (since >= step || pedals) {
      kept.push(points[i]);
      since = 0;
    }
  }
  kept.push(points[points.length - 1]);
  return kept;
}

// How heights are drawn. With the laps' own altitude, every line is drawn at its altitude above the lowest point of
// all the lines shown (one reference, so two laps compare), times the exaggeration; terrain, when there is any, moves
// that reference to the ground (`groundOffset`, measured by the viewer). Without altitude, lines lie flat.
// Exaggeration only changes the drawing, never a figure.
export type HeightModel = { reference: number; hasAltitude: boolean };

export function heightModel(lines: LapLine3D[]): HeightModel {
  let reference = Infinity;
  for (const line of lines) {
    if (!line.hasAltitude) continue;
    for (const p of line.points) if (Number.isFinite(p.alt) && p.alt < reference) reference = p.alt;
  }
  return Number.isFinite(reference) ? { reference, hasAltitude: true } : { reference: 0, hasAltitude: false };
}

// A point's drawn height (m above the ellipsoid): `base` is where the lowest point goes (the ground under it with
// terrain, else 0), `lift` keeps the line above the surface it's drawn on
export function drawnHeight(alt: number, model: HeightModel, exaggeration: number, base: number, lift: number): number {
  const above = model.hasAltitude && Number.isFinite(alt) ? (alt - model.reference) * clampExaggeration(exaggeration) : 0;
  return base + above + lift;
}

export const clampExaggeration = (x: number) => (Number.isFinite(x) ? Math.min(3, Math.max(1, x)) : 1);

// The ground under the lines from terrain heights sampled along them: the offset that puts the laps' altitude on the
// terrain is the median of (terrain - (alt - reference)), so a few bad terrain samples (bridges, tunnels, the
// provider's coarse cells) don't lift or sink the whole track. NaN when nothing was sampled.
export function groundOffset(samples: { terrain: number; alt: number }[], model: HeightModel): number {
  const diffs = samples
    .filter((s) => Number.isFinite(s.terrain))
    .map((s) => s.terrain - (model.hasAltitude && Number.isFinite(s.alt) ? s.alt - model.reference : 0))
    .sort((a, b) => a - b);
  if (diffs.length === 0) return NaN;
  const mid = Math.floor(diffs.length / 2);
  return diffs.length % 2 ? diffs[mid] : (diffs[mid - 1] + diffs[mid]) / 2;
}

// Every few points, for sampling the terrain under the line (cheap: terrain requests are the provider's)
export function samplePoints(line: LapLine3D, count = 60): LapPoint3D[] {
  const step = Math.max(1, Math.floor(line.points.length / count));
  return line.points.filter((_, i) => i % step === 0);
}

// A focus area's stretch of a line by lap position (an area over the start/finish line ends before it starts)
export function stretch(line: LapLine3D, start: number, end: number): LapPoint3D[] {
  const inArea = (pct: number) => (end >= start ? pct >= start && pct <= end : pct >= start || pct <= end);
  return line.points.filter((p) => inArea(p.pct));
}

export type GeoBounds = { south: number; west: number; north: number; east: number };

export function boundsOf(points: { lat: number; lon: number }[]): GeoBounds | null {
  if (points.length === 0) return null;
  const b = { south: Infinity, west: Infinity, north: -Infinity, east: -Infinity };
  for (const p of points) {
    b.south = Math.min(b.south, p.lat);
    b.north = Math.max(b.north, p.lat);
    b.west = Math.min(b.west, p.lon);
    b.east = Math.max(b.east, p.lon);
  }
  return b;
}

// The drawn copy of a line moved by a track's calibration (display only: the line's samples, and the lap's, are
// unchanged). Identity gives the line itself
export function calibratedLine(line: LapLine3D, t: MapTransform | null): LapLine3D {
  if (!t) return line;
  const tr = transformer(t);
  return {
    ...line,
    points: line.points.map((p) => {
      const [lat, lon] = tr.apply(p.lat, p.lon);
      return { ...p, lat, lon, alt: tr.altitude(p.alt) };
    }),
  };
}

// A track's outline ([lat, lon], point i at lap position i / n) as a line the viewer draws, flat
export function outlineLine(outline: [number, number][]): LapLine3D | null {
  if (outline.length < 10) return null;
  const n = outline.length;
  const points: LapPoint3D[] = outline.map(([lat, lon], i) => ({
    index: i, lat, lon, alt: NaN, pct: i / n, t: 0, speed: NaN, throttle: NaN, brake: NaN, gear: NaN,
  }));
  let lengthMeters = 0;
  for (let i = 1; i < n; i++) lengthMeters += distanceMeters(points[i - 1], points[i]);
  return { points, hasAltitude: false, lengthMeters };
}

// Where a lap position falls on an outline (point i at i / n, closing back to the first), interpolated
export function onOutline(outline: [number, number][], pct: number): { lat: number; lon: number } {
  const n = outline.length;
  const x = (((pct % 1) + 1) % 1) * n;
  const i = Math.floor(x) % n;
  const f = x - Math.floor(x);
  const a = outline[i], b = outline[(i + 1) % n];
  return { lat: a[0] + (b[0] - a[0]) * f, lon: a[1] + (b[1] - a[1]) * f };
}

// The labelled approximate visualization: each sample placed on the track's centerline by its lap position, for a lap
// without track positions or a viewer the track's calibration isn't verified for. Both laps then share one line, so it
// shows where along the lap things happen, never a driving line. Flat; null without an outline
export function approximateLine(samples: LapSamplesLike, lapSeconds: number, outline: [number, number][] | null): LapLine3D | null {
  const n = samples.pcts.length;
  if (!outline || outline.length < 10 || n < 10) return null;
  const sampleSeconds = Number.isFinite(lapSeconds) && lapSeconds > 0 ? lapSeconds / n : 1 / 60;
  const all: LapPoint3D[] = [];
  let lengthMeters = 0;
  for (let i = 0; i < n; i++) {
    const pct = samples.pcts[i];
    if (!Number.isFinite(pct)) continue;
    const at = onOutline(outline, pct);
    const point: LapPoint3D = {
      index: i, lat: at.lat, lon: at.lon, alt: NaN, pct, t: i * sampleSeconds,
      speed: samples.speeds[i], throttle: samples.throttles[i], brake: samples.brakes[i], gear: samples.gears[i],
    };
    if (all.length > 0) lengthMeters += distanceMeters(all[all.length - 1], point);
    all.push(point);
  }
  if (all.length < 10) return null;
  const points = simplify(all, Math.max(MIN_STEP_M, lengthMeters / MAX_POINTS));
  return { points, hasAltitude: false, lengthMeters, approximate: true };
}
