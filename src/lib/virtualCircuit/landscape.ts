// Baked landscapes (docs/virtual-circuit.md, "Baked landscapes"): per circuit, a box of local files under
// public/assets/circuits/ (the aerial photograph at two sizes, a wider regional photograph and ground.bin, the ground's
// heights and where the woods are), made once by scripts/bake-circuit-landscape.mjs from Esri World Imagery and USGS
// 3DEP. The browser never calls either service. A new circuit's landscape is one entry here, then the bake.

import { toLocal } from '../liveMap3d.ts';
import type { TrackLine } from './centerline.ts';

export type LandscapeSource = {
  base: string;
  // The box, degrees, north-up EPSG:4326; it should reach about 800 m past the track on every side
  west: number; south: number; east: number; north: number;
  // ground.bin's cells (0.00005° each way is about 5 m); cols × rows must keep the box's shape
  cols: number; rows: number;
  // The regional photograph's width and height, degrees, round the box's middle
  regionSpan: number;
  credit: string;
  // When the imagery was fetched (not when it was photographed)
  retrieved: string;
  // Leaf-off imagery graded towards summer foliage by the bake (decorative)
  graded?: 'summer';
};

export const landscapes = new Map<string, LandscapeSource>([
  ['road-atlanta-full', {
    base: '/assets/circuits/road-atlanta/v2',
    west: -83.828, south: 34.129, east: -83.801, north: 34.158,
    cols: 540, rows: 580,
    regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['lime-rock-gp', {
    base: '/assets/circuits/lime-rock/v1',
    west: -73.398, south: 41.918, east: -73.368, north: 41.937,
    cols: 600, rows: 380,
    regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
    graded: 'summer',
  }],
]);

export const LANDSCAPE_MAGIC = 'RCL2';
export const LANDSCAPE_HEADER_BYTES = 16;
const WOODED = 32768;
const EVERGREEN = 16384;
const HEIGHT = 16383;

export type Rgb = [number, number, number];

export function decodeLandscape(id: string, data: ArrayBuffer) {
  const source = landscapes.get(id);
  if (!source || data.byteLength !== LANDSCAPE_HEADER_BYTES + source.cols * source.rows * 2) return null;
  const header = new DataView(data, 0, LANDSCAPE_HEADER_BYTES);
  const magic = String.fromCharCode(...new Uint8Array(data, 0, 4));
  if (magic !== LANDSCAPE_MAGIC) return null;
  const floor = header.getInt16(4, true);
  const bytes = new Uint8Array(data, 8, 6);
  const canopy = { deciduous: [bytes[0], bytes[1], bytes[2]] as Rgb, evergreen: [bytes[3], bytes[4], bytes[5]] as Rgb };
  const pixels = new Uint16Array(data, LANDSCAPE_HEADER_BYTES);
  // Leaf-on imagery shows every tree green, so evergreens can't be told from hardwoods: the evergreen bit means
  // something only where both kinds were seen (at least 2% of the woods evergreen, and 10% not)
  let woods = 0;
  let evergreens = 0;
  for (const value of pixels) {
    if (value < WOODED) continue;
    woods++;
    if (value & EVERGREEN) evergreens++;
  }
  const kindsKnown = woods > 0 && evergreens > woods * 0.02 && evergreens < woods * 0.9;
  return { id, source, pixels, floor, canopy, kindsKnown, graded: (header.getUint16(6, true) & 1) === 1 };
}

export type Landscape = NonNullable<ReturnType<typeof decodeLandscape>>;

export function projectLandscape(line: TrackLine, landscape: Landscape) {
  const { source, pixels, floor } = landscape;
  const { cols, rows } = source;
  const [west, south] = toLocal(line.origin, [source.south, source.west]);
  const [east, north] = toLocal(line.origin, [source.north, source.east]);
  const regionWidth = (east - west) * source.regionSpan / (source.east - source.west);
  const regionHeight = (north - south) * source.regionSpan / (source.north - source.south);
  if (line.bounds.minX < west || line.bounds.maxX > east || line.bounds.minY < south || line.bounds.maxY > north) return null;
  const scaleX = cols / (east - west);
  const scaleY = rows / (north - south);
  const height = (index: number) => floor + (pixels[index] & HEIGHT) / 10;
  const elevation = (eastM: number, northM: number) => {
    const col = Math.min(cols - 1.00001, Math.max(0, (eastM - west) * scaleX - 0.5));
    const row = Math.min(rows - 1.00001, Math.max(0, (north - northM) * scaleY - 0.5));
    const index = Math.floor(row) * cols + Math.floor(col);
    const across = col % 1;
    const down = row % 1;
    const interpolate = (start: number) => height(start) * (1 - across) + height(start + 1) * across;
    return interpolate(index) * (1 - down) + interpolate(index + cols) * down;
  };
  const offsets = line.samples.map(({ position }) => elevation(position[0], position[1]) - position[2]).sort((first, second) => first - second);
  const datum = offsets[Math.floor(offsets.length / 2)];
  const cellAt = (eastM: number, northM: number) => {
    const col = Math.floor((eastM - west) * scaleX);
    const row = Math.floor((north - northM) * scaleY);
    return col >= 0 && col < cols && row >= 0 && row < rows ? pixels[row * cols + col] : 0;
  };
  return {
    source, west, south, east, north, regionWidth, regionHeight,
    canopy: landscape.canopy,
    kindsKnown: landscape.kindsKnown,
    graded: landscape.graded,
    heightAt: (eastM: number, northM: number) => elevation(eastM, northM) - datum,
    wooded: (eastM: number, northM: number) => cellAt(eastM, northM) >= WOODED,
    evergreen: (eastM: number, northM: number) => (cellAt(eastM, northM) & (WOODED | EVERGREEN)) === (WOODED | EVERGREEN),
  };
}

export type ProjectedLandscape = NonNullable<ReturnType<typeof projectLandscape>>;
