// Baked landscapes (docs/virtual-circuit.md, "Baked landscapes"): per circuit, a box of local files under
// public/assets/circuits/ (the aerial photograph at two sizes, a wider regional photograph and ground.bin, the ground's
// heights and where the woods are), made once by scripts/bake-circuit-landscape.mjs from Esri World Imagery and USGS
// 3DEP (or, outside the US, a regional terrain model: `elevation`). The browser never calls any of them. A new circuit's landscape is one entry here, then the bake.

import { OVAL_LANDSCAPES, OVAL_SHARED_LANDSCAPES } from './ovalLandscapes.ts';
import { toLocal } from '../liveMap3d.ts';
import type { TrackLine } from './centerline.ts';
import { ROAD_COURSE_LANDSCAPES, ROAD_COURSE_SHARED_LANDSCAPES, ROAD_VENUE_REFERENCES } from './roadCourseLandscapes.ts';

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
  historicalVenue?: 'nsw-2005';
  // USGS 3DEP is the default. See docs/virtual-circuit.md for attribution.
  elevation?: 'usgs-3dep' | 'lombardia-dtm5' | 'copernicus-glo30';
};

const DAYTONA = {
  west: -81.08341, south: 29.17092, east: -81.05401, north: 29.19927,
  cols: 588, rows: 567, regionSpan: 0.14,
  credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
  retrieved: '2026-12-14',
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
  ['daytona-road', { base: '/assets/circuits/daytona-road/v1', ...DAYTONA }],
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
  // Dirt ovals and rallycross (dirtTracks.ts); layouts at one venue share its files
  ['bristol-dirt-2021', {
    base: '/assets/circuits/bristol-dirt/v1',
    west: -82.26552, south: 36.50782, east: -82.24732, north: 36.52277,
    cols: 364, rows: 299, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['cedar-lake', {
    base: '/assets/circuits/cedar-lake/v1',
    west: -92.5971, south: 45.18386, east: -92.5789, north: 45.19686,
    cols: 364, rows: 260, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['charlotte-rallycross', {
    base: '/assets/circuits/charlotte-dirt/v1',
    west: -80.69235, south: 35.34258, east: -80.67415, north: 35.36533,
    cols: 364, rows: 455, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['charlotte-dirt', {
    base: '/assets/circuits/charlotte-dirt/v1',
    west: -80.69235, south: 35.34258, east: -80.67415, north: 35.36533,
    cols: 364, rows: 455, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['chili-bowl', {
    base: '/assets/circuits/chili-bowl/v1',
    west: -95.93726, south: 36.12848, east: -95.92186, north: 36.14058,
    cols: 308, rows: 242, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['barcelona-rallycross', {
    base: '/assets/circuits/barcelona-rallycross/v1',
    west: 2.2512, south: 41.56686, east: 2.2694, north: 41.58051,
    cols: 364, rows: 273, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · Contains modified Copernicus DEM data (2021)',
    retrieved: '2026-12-14',
    elevation: 'copernicus-glo30',
  }],
  ['crandon-short', {
    base: '/assets/circuits/crandon/v1',
    west: -88.94958, south: 45.56617, east: -88.92998, north: 45.58017,
    cols: 392, rows: 280, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['atlanta-rallycross-long', {
    base: '/assets/circuits/atlanta-rallycross/v1',
    west: -84.32833, south: 33.3763, east: -84.30873, north: 33.3917,
    cols: 392, rows: 308, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['eldora', {
    base: '/assets/circuits/eldora/v1',
    west: -84.64223, south: 40.3117, east: -84.62543, north: 40.3255,
    cols: 336, rows: 276, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['fairbury', {
    base: '/assets/circuits/fairbury/v1',
    west: -88.52314, south: 40.73395, east: -88.50634, north: 40.74595,
    cols: 336, rows: 240, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['pevely', {
    base: '/assets/circuits/pevely/v1',
    west: -90.4094, south: 38.26327, east: -90.394, north: 38.27592,
    cols: 308, rows: 253, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['husets', {
    base: '/assets/circuits/husets/v1',
    west: -96.59255, south: 43.56404, east: -96.57435, north: 43.57704,
    cols: 364, rows: 260, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['iowa-rallycross', {
    base: '/assets/circuits/iowa-rallycross/v1',
    west: -93.02336, south: 41.66944, east: -93.00516, north: 41.68244,
    cols: 364, rows: 260, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['kern-dirt-mini', {
    base: '/assets/circuits/kern/v1',
    west: -119.26525, south: 35.28948, east: -119.24845, north: 35.30148,
    cols: 336, rows: 240, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['kern-dirt', {
    base: '/assets/circuits/kern/v1',
    west: -119.26525, south: 35.28948, east: -119.24845, north: 35.30148,
    cols: 336, rows: 240, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['knockhill-rallycross', {
    base: '/assets/circuits/knockhill-rallycross/v1',
    west: -3.52034, south: 56.1232, east: -3.49094, north: 56.13685,
    cols: 588, rows: 273, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · Contains modified Copernicus DEM data (2021)',
    retrieved: '2026-12-14',
    elevation: 'copernicus-glo30',
  }],
  ['knoxville', {
    base: '/assets/circuits/knoxville/v1',
    west: -93.12157, south: 41.3199, east: -93.10197, north: 41.3332,
    cols: 392, rows: 266, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['kokomo', {
    base: '/assets/circuits/kokomo/v1',
    west: -86.15175, south: 40.5049, east: -86.13495, north: 40.5175,
    cols: 336, rows: 252, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['kokomo-tires-out', {
    base: '/assets/circuits/kokomo/v1',
    west: -86.15175, south: 40.5049, east: -86.13495, north: 40.5175,
    cols: 336, rows: 252, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['lanier-dirt', {
    base: '/assets/circuits/lanier/v1',
    west: -83.82051, south: 34.14686, east: -83.80511, north: 34.16006,
    cols: 308, rows: 264, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['lernerville', {
    base: '/assets/circuits/lernerville/v1',
    west: -79.76784, south: 40.732, east: -79.75104, north: 40.7452,
    cols: 336, rows: 264, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['limaland', {
    base: '/assets/circuits/limaland/v1',
    west: -84.20019, south: 40.75321, east: -84.18339, north: 40.76581,
    cols: 336, rows: 252, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['lincoln', {
    base: '/assets/circuits/lincoln/v1',
    west: -77.00312, south: 39.86418, east: -76.98632, north: 39.87678,
    cols: 336, rows: 252, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['lucas-oil-dirt', {
    base: '/assets/circuits/lucas-oil/v1',
    west: -93.40538, south: 37.93375, east: -93.38998, north: 37.94695,
    cols: 308, rows: 264, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['millbridge', {
    base: '/assets/circuits/millbridge/v1',
    west: -80.61591, south: 35.64726, east: -80.60051, north: 35.65936,
    cols: 308, rows: 242, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['port-royal', {
    base: '/assets/circuits/port-royal/v1',
    west: -77.39858, south: 40.52852, east: -77.38038, north: 40.54282,
    cols: 364, rows: 286, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['sonoma-rallycross', {
    base: '/assets/circuits/sonoma-rallycross/v1',
    west: -122.47158, south: 38.15699, east: -122.45058, north: 38.17199,
    cols: 420, rows: 300, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['lakeland-dirt', {
    base: '/assets/circuits/lakeland/v1',
    wayback: 10, // 2014-02-20: the speedway has since been demolished
    west: -81.8982, south: 28.1441, east: -81.8828, north: 28.15895,
    cols: 308, rows: 297, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['volusia', {
    base: '/assets/circuits/volusia/v1',
    west: -81.35191, south: 29.20948, east: -81.33651, north: 29.22213,
    cols: 308, rows: 253, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['weedsport', {
    base: '/assets/circuits/weedsport/v1',
    west: -76.55591, south: 43.05333, east: -76.53771, north: 43.06568,
    cols: 364, rows: 247, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['williams-grove', {
    base: '/assets/circuits/williams-grove/v1',
    west: -77.04271, south: 40.14854, east: -77.02451, north: 40.16219,
    cols: 364, rows: 273, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
    retrieved: '2026-12-14',
  }],
  ['winton-rallycross', {
    base: '/assets/circuits/winton/v1',
    west: 146.07638, south: -36.52405, east: 146.09458, north: -36.50975,
    cols: 364, rows: 286, regionSpan: 0.08,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · Contains modified Copernicus DEM data (2021)',
    retrieved: '2026-12-14',
    elevation: 'copernicus-glo30',
  }],
  // Daytona's rallycross layouts lie inside the road course's landscape
  ...['daytona-rallycross-long', 'daytona-rallycross-short'].map(id => [id, { base: '/assets/circuits/daytona-road/v1', ...DAYTONA }] as const),
  ...ROAD_COURSE_LANDSCAPES,
  ...ROAD_VENUE_REFERENCES,
  ...OVAL_LANDSCAPES,
]);
for (const [id, from] of [...ROAD_COURSE_SHARED_LANDSCAPES, ...OVAL_SHARED_LANDSCAPES]) landscapes.set(id, landscapes.get(from)!);

export function registerLandscape(id: string, source: LandscapeSource) {
  landscapes.set(id, source);
}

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

export function groundElevation(landscape: Landscape, index: number) {
  return landscape.floor + (landscape.pixels[index] & HEIGHT) / 10;
}

export function projectLandscape(line: TrackLine, landscape: Landscape) {
  const { source, pixels } = landscape;
  const { cols, rows } = source;
  const [west, south] = toLocal(line.origin, [source.south, source.west]);
  const [east, north] = toLocal(line.origin, [source.north, source.east]);
  const regionWidth = (east - west) * source.regionSpan / (source.east - source.west);
  const regionHeight = (north - south) * source.regionSpan / (source.north - source.south);
  if (line.bounds.minX < west || line.bounds.maxX > east || line.bounds.minY < south || line.bounds.maxY > north) return null;
  const scaleX = cols / (east - west);
  const scaleY = rows / (north - south);
  const height = (index: number) => groundElevation(landscape, index);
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
