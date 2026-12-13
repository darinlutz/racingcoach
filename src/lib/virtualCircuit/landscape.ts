import { toLocal } from '../liveMap3d.ts';
import type { TrackLine } from './centerline.ts';

export const landscapes = new Map([
  ['road-atlanta-full', {
    base: '/assets/circuits/road-atlanta/v1',
    west: -83.828, south: 34.129, east: -83.801, north: 34.158,
    cols: 540, rows: 580,
    regionSpan: 0.14,
    credit: 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP',
  }],
]);

export function decodeLandscape(id: string, data: ArrayBuffer) {
  const source = landscapes.get(id);
  if (!source || data.byteLength !== source.cols * source.rows * 2) return null;
  const pixels = new Uint16Array(data);
  return { id, source, pixels };
}

export type Landscape = NonNullable<ReturnType<typeof decodeLandscape>>;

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
  const height = (index: number) => (pixels[index] & 32767) / 10;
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
  return {
    source, west, south, east, north, regionWidth, regionHeight,
    heightAt: (eastM: number, northM: number) => elevation(eastM, northM) - datum,
    wooded: (eastM: number, northM: number) => {
      const col = Math.floor((eastM - west) * scaleX);
      const row = Math.floor((north - northM) * scaleY);
      return col >= 0 && col < cols && row >= 0 && row < rows && pixels[row * cols + col] >= 32768;
    },
  };
}

export type ProjectedLandscape = NonNullable<ReturnType<typeof projectLandscape>>;
