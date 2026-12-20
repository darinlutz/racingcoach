// North-up EPSG:4326 box for a baked Virtual Circuit landscape (docs/virtual-circuit.md). Pure: cell size and
// photo height match scripts/bake-circuit-landscape.mjs so Esri's export keeps the photograph on the grid.

import type { LatLon } from '../liveMap3d.ts';
import type { LandscapeSource } from './landscape.ts';

export const LANDSCAPE_CELL_DEG = 0.00005;
export const PHOTO_WIDTH = 3780;
const MARGIN_M = 610;

export type LandscapeBox = Pick<LandscapeSource, 'west' | 'south' | 'east' | 'north' | 'cols' | 'rows' | 'regionSpan' | 'elevation'>;

const midLat = (south: number, north: number) => (south + north) / 2;
const metresEast = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

export function inUnitedStates(lat: number, lon: number) {
  return lat > 24.4 && lat < 49.4 && lon > -124.9 && lon < -66.9;
}

function regionSpanFor(west: number, south: number, east: number, north: number) {
  const span = Math.max(east - west, north - south);
  return span > 0.035 ? 0.14 : span > 0.018 ? 0.12 : 0.08;
}

// Whole photo height at PHOTO_WIDTH px, as the bake requires
export function photoHeight(cols: number, rows: number) {
  return (PHOTO_WIDTH * rows) / cols;
}

function snapBox(west: number, south: number, east: number, north: number): LandscapeBox {
  const cols = Math.max(120, Math.round((east - west) / LANDSCAPE_CELL_DEG));
  let rows = Math.max(120, Math.round((north - south) / LANDSCAPE_CELL_DEG));
  // Prefer a nearby row count so 3780 × rows / cols is an integer (the bake writes whole JPEG rows)
  let best = rows;
  let bestErr = Math.abs(photoHeight(cols, rows) - Math.round(photoHeight(cols, rows)));
  for (let delta = -12; delta <= 12; delta++) {
    const candidate = rows + delta;
    if (candidate < 120) continue;
    const err = Math.abs(photoHeight(cols, candidate) - Math.round(photoHeight(cols, candidate)));
    if (err < bestErr - 1e-12 || (err <= bestErr + 1e-12 && Math.abs(delta) < Math.abs(best - rows))) {
      best = candidate;
      bestErr = err;
    }
  }
  rows = best;
  const cell = (east - west) / cols;
  east = west + cols * cell;
  north = south + rows * cell;
  const lat = midLat(south, north);
  const lon = (west + east) / 2;
  return {
    west, south, east, north, cols, rows,
    regionSpan: regionSpanFor(west, south, east, north),
    elevation: inUnitedStates(lat, lon) ? 'usgs-3dep' : 'copernicus-glo30',
  };
}

export function landscapeBoxFromPoints(points: LatLon[], marginM = MARGIN_M): LandscapeBox | null {
  if (points.length < 10) return null;
  let south = Infinity, north = -Infinity, west = Infinity, east = -Infinity;
  for (const [lat, lon] of points) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  const lat = midLat(south, north);
  const dLat = marginM / 110_540;
  const dLon = marginM / metresEast(lat);
  return snapBox(west - dLon, south - dLat, east + dLon, north + dLat);
}

export function landscapeContains(source: Pick<LandscapeSource, 'west' | 'south' | 'east' | 'north'>, points: LatLon[], marginM = 80) {
  if (!points.length) return false;
  const lat = midLat(source.south, source.north);
  const padLat = marginM / 110_540;
  const padLon = marginM / metresEast(lat);
  return points.every(([pLat, pLon]) =>
    pLat >= source.south + padLat && pLat <= source.north - padLat &&
    pLon >= source.west + padLon && pLon <= source.east - padLon);
}

// Smallest existing venue photograph that still has margin around this outline
export function coveringLandscape(
  points: LatLon[],
  entries: Iterable<[string, LandscapeSource]>,
  marginM = 80,
): { id: string; source: LandscapeSource } | null {
  let best: { id: string; source: LandscapeSource; area: number } | null = null;
  const seen = new Set<string>();
  for (const [id, source] of entries) {
    if (seen.has(source.base) || !landscapeContains(source, points, marginM)) continue;
    seen.add(source.base);
    const area = (source.east - source.west) * (source.north - source.south);
    if (!best || area < best.area) best = { id, source, area };
  }
  return best ? { id: best.id, source: best.source } : null;
}
