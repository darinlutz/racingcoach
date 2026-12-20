// Downloads Esri World Imagery and elevation, then writes the four landscape files the 3D circuit loads
// (docs/virtual-circuit.md). Same grid rules as scripts/bake-circuit-landscape.mjs.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { LANDSCAPE_HEADER_BYTES, LANDSCAPE_MAGIC, type LandscapeSource } from './landscape.ts';
import { PHOTO_WIDTH } from './landscapeBox.ts';

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export';
const ELEVATION = {
  'usgs-3dep': 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage',
  'lombardia-dtm5': 'https://www.cartografia.servizirl.it/arcgis2/rest/services/BaseMap/DTM5_RL_img/ImageServer/exportImage',
} as const;
const STRIP = 1024;
const BARE = 1, EVERGREEN = 2, FIELD = 3;

async function fetchFile(file: string, url: string) {
  if (existsSync(file)) return;
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) }).catch((error: { name?: string }) => ({
      ok: false, status: error.name, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0),
    }));
    if (response.ok && /image/.test(response.headers.get('content-type') ?? '')) {
      await writeFile(file, Buffer.from(await response.arrayBuffer()));
      return;
    }
    if (attempt === 5) throw new Error(`${path.basename(file)}: ${response.status}`);
    await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
  }
}

function classify(rgb: Buffer, width: number, height: number, radius: number) {
  const stride = width + 1;
  const sums = [new Float64Array(stride * (height + 1)), new Float64Array(stride * (height + 1)), new Float64Array(stride * (height + 1)), new Float64Array(stride * (height + 1))];
  for (let y = 0; y < height; y++) {
    const row = [0, 0, 0, 0];
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const lum = 0.3 * rgb[i] + 0.59 * rgb[i + 1] + 0.11 * rgb[i + 2];
      const values = [rgb[i], rgb[i + 1], lum, lum * lum];
      for (let k = 0; k < 4; k++) {
        row[k] += values[k];
        sums[k][(y + 1) * stride + x + 1] = sums[k][y * stride + x + 1] + row[k];
      }
    }
  }
  const blueSum = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += rgb[(y * width + x) * 3 + 2];
      blueSum[(y + 1) * stride + x + 1] = blueSum[y * stride + x + 1] + row;
    }
  }
  const box = (table: Float64Array, x0: number, y0: number, x1: number, y1: number) =>
    table[y1 * stride + x1] - table[y0 * stride + x1] - table[y1 * stride + x0] + table[y0 * stride + x0];
  const classes = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(width, x + radius + 1);
      const n = (x1 - x0) * (y1 - y0);
      const red = box(sums[0], x0, y0, x1, y1) / n;
      const green = box(sums[1], x0, y0, x1, y1) / n;
      const blue = box(blueSum, x0, y0, x1, y1) / n;
      const lum = box(sums[2], x0, y0, x1, y1) / n;
      const spread = Math.sqrt(Math.max(0, box(sums[3], x0, y0, x1, y1) / n - lum * lum));
      const saturation = Math.max(red, green, blue) - Math.min(red, green, blue);
      if (green > red * 1.055 && green > blue * 1.13 && green < 115 && spread > 7) classes[y * width + x] = EVERGREEN;
      else if (spread > 13 && lum < 105 && saturation > 10 && red >= blue) classes[y * width + x] = BARE;
      else if (spread < 12 && lum > 90 && lum < 200 && red > green * 1.025 && green > blue * 1.08 && saturation > 24 && saturation < 95) classes[y * width + x] = FIELD;
    }
  }
  return classes;
}

export async function bakeLandscape(id: string, source: LandscapeSource, destDir: string) {
  const { west, south, east, north, cols, rows, regionSpan } = source;
  if (Math.abs((east - west) / cols - (north - south) / rows) > 1e-9) {
    throw new Error(`Cells must be square in degrees`);
  }
  const photoH = Math.round((PHOTO_WIDTH * rows) / cols);
  if (Math.abs((PHOTO_WIDTH * rows) / cols - photoH) > 1e-9) throw new Error('Photo height must be whole pixels');
  const bbox = `${west},${south},${east},${north}`;
  const middle = [(west + east) / 2, (south + north) / 2];
  const regionBox = `${middle[0] - regionSpan / 2},${middle[1] - regionSpan / 2},${middle[0] + regionSpan / 2},${middle[1] + regionSpan / 2}`;
  const elevationUrl = ELEVATION[source.elevation === 'lombardia-dtm5' ? 'lombardia-dtm5' : 'usgs-3dep'];
  const copernicus = source.elevation === 'copernicus-glo30';
  const tmp = path.join(tmpdir(), `rc-landscape-${id}`);
  await mkdir(tmp, { recursive: true });
  const rowDegrees = (north - south) / photoH;
  const strips = [];
  for (let top = 0; top < photoH; top += STRIP) {
    const bottom = Math.min(photoH, top + STRIP);
    strips.push({
      top, height: bottom - top, name: `venue-${top}.jpg`,
      box: `${west},${north - bottom * rowDegrees},${east},${north - top * rowDegrees}`,
    });
  }
  const venueFile = path.join(tmp, 'venue.jpg');
  for (const strip of strips) {
    await fetchFile(path.join(tmp, strip.name),
      `${ESRI}?bbox=${strip.box}&bboxSR=4326&imageSR=4326&size=${PHOTO_WIDTH},${strip.height}&format=jpg&f=image`);
  }
  await fetchFile(path.join(tmp, 'region.jpg'),
    `${ESRI}?bbox=${regionBox}&bboxSR=4326&imageSR=4326&size=2048,2048&format=jpg&f=image`);
  const groundFile = path.join(tmp, 'ground.tif');
  if (!existsSync(groundFile)) {
    if (copernicus) {
      const script = fileURLToPath(new URL('../../../scripts/circuit-copernicus.py', import.meta.url));
      execFileSync('python3', [script, groundFile + '.part', bbox, String(cols), String(rows)], { stdio: 'inherit' });
      await rename(groundFile + '.part', groundFile);
    } else {
      await fetchFile(groundFile,
        `${elevationUrl}?bbox=${bbox}&bboxSR=4326&imageSR=4326&size=${cols},${rows}&format=tiff&pixelType=F32&interpolation=RSP_BilinearInterpolation&adjustAspectRatio=false&f=image`);
    }
  }
  if (!existsSync(venueFile)) {
    await sharp({ create: { width: PHOTO_WIDTH, height: photoH, channels: 3, background: '#000' } })
      .composite(strips.map((strip) => ({ input: path.join(tmp, strip.name), top: strip.top, left: 0 })))
      .jpeg({ quality: 95 })
      .toFile(venueFile);
  }
  const venue = await sharp(venueFile).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const metresPerPixel = ((east - west) * 111320 * Math.cos(((south + north) / 2) * (Math.PI / 180))) / venue.info.width;
  const venueClasses = classify(venue.data, venue.info.width, venue.info.height, Math.max(1, Math.round(3 / metresPerPixel)));
  const regionImage = await sharp(path.join(tmp, 'region.jpg')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const raster = await sharp(groundFile).raw({ depth: 'float' }).toBuffer({ resolveWithObject: true });
  if (raster.info.width !== cols || raster.info.height !== rows) throw new Error('DEM resolution mismatch');
  const heights = new Float64Array(cols * rows);
  for (let index = 0; index < cols * rows; index++) {
    const meters = raster.data.readFloatLE(index * raster.info.channels * 4);
    if (!Number.isFinite(meters) || meters < -400 || meters > 9000) throw new Error('Invalid elevation');
    heights[index] = meters;
  }
  const floor = Math.floor(heights.reduce((a, b) => Math.min(a, b), Infinity));
  if (heights.reduce((a, b) => Math.max(a, b), -Infinity) - floor > 1638) throw new Error('More than 1638 m of relief');
  const { width, height } = venue.info;
  const wooded = new Float32Array(cols * rows);
  const evergreen = new Float32Array(cols * rows);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      let all = 0, trees = 0, pines = 0;
      for (let y = Math.floor((row * height) / rows); y < Math.floor(((row + 1) * height) / rows); y++) {
        for (let x = Math.floor((col * width) / cols); x < Math.floor(((col + 1) * width) / cols); x++) {
          const c = venueClasses[y * width + x];
          all++;
          if (c === BARE || c === EVERGREEN) trees++;
          if (c === EVERGREEN) pines++;
        }
      }
      wooded[row * cols + col] = trees / all;
      evergreen[row * cols + col] = trees ? pines / trees : 0;
    }
  }
  const vote = (field: Float32Array, at: number) => {
    const row = Math.floor(at / cols), col = at % cols;
    let sum = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const r = row + dy, c = col + dx;
      if (r < 0 || c < 0 || r >= rows || c >= cols) continue;
      sum += field[r * cols + c];
      n++;
    }
    return sum / n;
  };
  const canopy = { deciduous: [0, 0, 0, 0], evergreen: [0, 0, 0, 0] };
  const packed = Buffer.alloc(LANDSCAPE_HEADER_BYTES + cols * rows * 2);
  for (let index = 0; index < cols * rows; index++) {
    const isWooded = vote(wooded, index) > 0.45;
    const isEvergreen = isWooded && vote(evergreen, index) > 0.5;
    packed.writeUInt16LE(Math.round((heights[index] - floor) * 10) | (isEvergreen ? 16384 : 0) | (isWooded ? 32768 : 0), LANDSCAPE_HEADER_BYTES + index * 2);
    if (!isWooded) continue;
    const row = Math.floor(index / cols), col = index % cols;
    const x = Math.floor(((col + 0.5) * width) / cols), y = Math.floor(((row + 0.5) * height) / rows);
    const target = isEvergreen ? canopy.evergreen : canopy.deciduous;
    for (let k = 0; k < 3; k++) target[k] += venue.data[(y * width + x) * 3 + k];
    target[3]++;
  }
  const mean = (rgb: number[], fallback: number[]) => (rgb[3] > 50 ? [rgb[0] / rgb[3], rgb[1] / rgb[3], rgb[2] / rgb[3]].map(Math.round) : fallback);
  const deciduous = mean(canopy.deciduous, [70, 86, 48]);
  const pine = mean(canopy.evergreen, [44, 62, 40]);
  packed.write(LANDSCAPE_MAGIC, 0, 'latin1');
  packed.writeInt16LE(floor, 4);
  packed.writeUInt16LE(0, 6);
  packed.set([...deciduous, ...pine], 8);
  await mkdir(destDir, { recursive: true });
  await writeFile(path.join(destDir, 'ground.bin'), packed);
  await sharp(regionImage.data, { raw: { width: regionImage.info.width, height: regionImage.info.height, channels: 3 } })
    .webp({ quality: 83 }).toFile(path.join(destDir, 'region.webp'));
  for (const size of [1890, 3780] as const) {
    await sharp(venue.data, { raw: { width, height, channels: 3 } }).resize(size).webp({ quality: 88 })
      .toFile(path.join(destDir, `aerial-${size}.webp`));
  }
}
