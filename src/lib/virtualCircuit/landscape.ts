// Baked landscapes (docs/virtual-circuit.md, "Baked landscapes"): per circuit, a box of local files under
// public/assets/circuits/ (the aerial photograph at two sizes, a wider regional photograph and ground.bin, the ground's
// heights and where the woods are), made once by scripts/bake-circuit-landscape.mjs from Esri World Imagery and USGS
// 3DEP (or, outside the US, a regional terrain model: `elevation`). The browser never calls any of them. A new circuit's landscape is one entry here, then the bake.

import { toLocal } from '../liveMap3d.ts';
import type { TrackLine } from './centerline.ts';

export type LandscapeSource = {
  base: string;
  // The box, degrees, north-up EPSG:4326; it should reach about 800 m past the track on every side
  west: number; south: number; east: number; north: number;
  // ground.bin's cells, 0.00005° each way (about 4-5 m), square in degrees: Esri's export widens a box to make its
  // pixels square in degrees, so any other shape misplaces the photograph (the bake refuses it)
  cols: number; rows: number;
  // The regional photograph's width and height, degrees, round the box's middle
  regionSpan: number;
  credit: string;
  // When the imagery was fetched (not when it was photographed)
  retrieved: string;
  // Leaf-off imagery graded towards summer foliage by the bake (decorative)
  graded?: 'summer';
  // Use an archived World Imagery release where the current photo is obscured.
  wayback?: number;
  // USGS 3DEP is the default. See docs/virtual-circuit.md for attribution.
  elevation?: 'usgs-3dep' | 'lombardia-dtm5' | 'copernicus-glo30';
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
  ['watkins-glen-boot', {
    base: '/assets/circuits/watkins-glen/v1',
    west: -76.939, south: 42.321, east: -76.911, north: 42.351,
    cols: 560, rows: 600,
    regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
    graded: 'summer',
  }],
  ['monza-gp', {
    base: '/assets/circuits/monza/v1',
    west: 9.27, south: 45.605, east: 9.3078, north: 45.639,
    cols: 756, rows: 680,
    regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · Regione Lombardia DTM 5x5',
    retrieved: '2026-12-14',
    elevation: 'lombardia-dtm5',
  }],
  ['road-america-full', {
    base: '/assets/circuits/road-america-full/v1',
    graded: 'summer',
    west: -88.01294, south: 43.7838, east: -87.97934, north: 43.8126,
    cols: 672, rows: 576, regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['paul-ricard-gp', {
    base: '/assets/circuits/paul-ricard-gp/v1',
    west: 5.76783, south: 43.23961, east: 5.81403, north: 43.26601,
    cols: 924, rows: 528, regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · Contains modified Copernicus DEM data (2021)',
    retrieved: '2026-12-14',
    elevation: 'copernicus-glo30',
  }],
  ['nurburgring-gp', {
    base: '/assets/circuits/nurburgring-gp/v1',
    west: 6.92239, south: 50.31616, east: 6.96159, north: 50.34556,
    cols: 784, rows: 588, regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · Contains modified Copernicus DEM data (2021)',
    retrieved: '2026-12-14',
    elevation: 'copernicus-glo30',
  }],
  ['daytona-road', {
    base: '/assets/circuits/daytona-road/v1',
    west: -81.08341, south: 29.17092, east: -81.05401, north: 29.19927,
    cols: 588, rows: 567, regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['silverstone-gp', {
    base: '/assets/circuits/silverstone-gp/v1',
    wayback: 20512, // 2025-10-23, before cloud cover obscured the north of the circuit
    west: -1.0395, south: 52.05587, east: -1.0003, north: 52.08667,
    cols: 784, rows: 616, regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · Contains modified Copernicus DEM data (2021)',
    retrieved: '2026-12-14',
    elevation: 'copernicus-glo30',
  }],
  ['spa-gp-pits', {
    base: '/assets/circuits/spa-gp-pits/v1',
    west: 5.94756, south: 50.41971, east: 5.98956, north: 50.45421,
    cols: 840, rows: 690, regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · Contains modified Copernicus DEM data (2021)',
    retrieved: '2026-12-14',
    elevation: 'copernicus-glo30',
  }],
  ['st-petersburg-gp', {
    base: '/assets/circuits/st-petersburg-gp/v1',
    west: -82.64256, south: 27.75633, east: -82.61736, north: 27.77883,
    cols: 504, rows: 450, regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['red-bull-ring-gp', {
    base: '/assets/circuits/red-bull-ring-gp/v1',
    west: 14.74274, south: 47.21163, east: 14.78194, north: 47.23403,
    cols: 784, rows: 448, regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · Contains modified Copernicus DEM data (2021)',
    retrieved: '2026-12-14',
    elevation: 'copernicus-glo30',
  }],
  ['mount-panorama', {
    base: '/assets/circuits/mount-panorama/v1',
    west: 149.53778, south: -33.46594, east: 149.56998, north: -33.43144,
    cols: 644, rows: 690, regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · Contains modified Copernicus DEM data (2021)',
    retrieved: '2026-12-14',
    elevation: 'copernicus-glo30',
  }],
]);

// The ground heights' source, as the viewer names it
export const ELEVATION_NAMES = { 'usgs-3dep': 'USGS 3DEP', 'lombardia-dtm5': 'Regione Lombardia DTM 5 m', 'copernicus-glo30': 'Copernicus DEM GLO-30' } as const;
export const elevationName = (source: LandscapeSource) => ELEVATION_NAMES[source.elevation ?? 'usgs-3dep'];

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
  // something only in leaf-off imagery (graded towards summer by the bake), and where both kinds were seen there
  // (at least 2% of the woods evergreen, and 10% not)
  let woods = 0;
  let evergreens = 0;
  for (const value of pixels) {
    if (value < WOODED) continue;
    woods++;
    if (value & EVERGREEN) evergreens++;
  }
  const graded = (header.getUint16(6, true) & 1) === 1;
  const kindsKnown = graded && woods > 0 && evergreens > woods * 0.02 && evergreens < woods * 0.9;
  return { id, source, pixels, floor, canopy, kindsKnown, graded };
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
