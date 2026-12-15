// Bakes a 3D Virtual Circuit landscape (docs/virtual-circuit.md, "Baked landscapes"): the aerial photograph, a wider
// regional photograph and the ground heights with where the woods are, for one entry of src/lib/virtualCircuit/
// landscape.ts. Run it once per circuit (or again to refresh the imagery); the browser then loads only these local
// files. Copernicus and Esri Wayback downloads require Python 3 with rasterio.
//
//   node scripts/bake-circuit-landscape.mjs <circuit id> [--download] [--sources <folder>] [--season summer]
//
// --download   saves Esri imagery and the configured elevation grid in north-up EPSG:4326
//              in the sources folder (by default in the system temp folder).
// --season summer
//              grades leaf-off (winter) imagery towards summer foliage: bare woods and dormant fields are recoloured
//              green, keeping the photograph's own light and texture. Decorative, and recorded as such by the entry's
//              `graded` field, which the viewer credits.
//
// ground.bin: a 16-byte header, then cols × rows little-endian uint16, row-major north to south:
//   header  'RCL2', int16 floor (m), uint16 flags (1 = graded), deciduous canopy RGB, evergreen canopy RGB, 2 spare
//   value   bits 0-13 decimeters above the floor (to 1638 m of relief), bit 14 evergreen, bit 15 wooded
// Woods are estimated from the photograph's colour and texture (evergreen: green, dark and textured; bare hardwood: dark,
// brownish and coarse; both smoothed by a majority filter), not a tree survey.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { landscapes, LANDSCAPE_HEADER_BYTES, LANDSCAPE_MAGIC } from '../src/lib/virtualCircuit/landscape.ts';

const args = process.argv.slice(2);
const id = args[0];
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const entry = landscapes.get(id);
if (!entry) throw new Error(`No landscape entry "${id}" in src/lib/virtualCircuit/landscape.ts`);
const { base, west, south, east, north, cols, rows, regionSpan } = entry;
const season = option('--season');
if (season && season !== 'summer') throw new Error('--season takes "summer"');
if (Boolean(season) !== Boolean(entry.graded)) throw new Error(`The entry's graded field must say whether --season is used (graded: ${entry.graded ?? 'none'})`);
const archive = entry.historicalVenue ?? entry.wayback;
const sources = option('--sources') ?? path.join(tmpdir(), `rc-landscape-${id}${archive ? `-${archive}` : ''}`);
// Esri's export makes its pixels square in degrees, widening the box when they aren't: so must the grid's cells be
if (Math.abs((east - west) / cols - (north - south) / rows) > 1e-9) throw new Error(`Cells must be square in degrees: ${(east - west) / cols} × ${(north - south) / rows}`);
const PHOTO_WIDTH = 3780;
const photoHeight = Math.round((PHOTO_WIDTH * rows) / cols);
if (Math.abs((PHOTO_WIDTH * rows) / cols - photoHeight) > 1e-9) throw new Error(`cols × rows must give a whole photo height at ${PHOTO_WIDTH} px`);

const bbox = `${west},${south},${east},${north}`;
const middle = [(west + east) / 2, (south + north) / 2];
const regionBox = `${middle[0] - regionSpan / 2},${middle[1] - regionSpan / 2},${middle[0] + regionSpan / 2},${middle[1] + regionSpan / 2}`;
const esri = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export';
const ELEVATION = {
  'usgs-3dep': 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage',
  'lombardia-dtm5': 'https://www.cartografia.servizirl.it/arcgis2/rest/services/BaseMap/DTM5_RL_img/ImageServer/exportImage',
};
const elevation = ELEVATION[entry.elevation ?? 'usgs-3dep'];
const copernicus = entry.elevation === 'copernicus-glo30';
if (!copernicus && !elevation) throw new Error(`Unknown elevation source ${entry.elevation}`);
// The venue photograph comes in strips of at most STRIP rows, as Esri's export times out on the whole of it
const STRIP = 1024;
const rowDegrees = (north - south) / photoHeight;
const strips = [];
for (let top = 0; top < photoHeight; top += STRIP) {
  const bottom = Math.min(photoHeight, top + STRIP);
  strips.push({ top, height: bottom - top, name: `venue-${top}.jpg`, box: `${west},${north - bottom * rowDegrees},${east},${north - top * rowDegrees}` });
}
const urls = {
  ...Object.fromEntries(strips.map((strip) => [strip.name, `${esri}?bbox=${strip.box}&bboxSR=4326&imageSR=4326&size=${PHOTO_WIDTH},${strip.height}&format=jpg&f=image`])),
  'region.jpg': `${esri}?bbox=${regionBox}&bboxSR=4326&imageSR=4326&size=2048,2048&format=jpg&f=image`,
  'ground.tif': `${elevation}?bbox=${bbox}&bboxSR=4326&imageSR=4326&size=${cols},${rows}&format=tiff&pixelType=F32&interpolation=RSP_BilinearInterpolation&adjustAspectRatio=false&f=image`,
};
await mkdir(sources, { recursive: true });
const venueFile = path.join(sources, 'venue.jpg');
if (archive) {
  for (const [file, box, zoom, width, height] of [
    [venueFile, bbox, 17, PHOTO_WIDTH, photoHeight],
    [path.join(sources, 'region.jpg'), regionBox, 14, 2048, 2048],
  ]) {
    if (existsSync(file)) continue;
    if (!flag('--download')) throw new Error(`Missing ${file}; run with --download`);
    execFileSync('python3', [fileURLToPath(new URL('./circuit-wayback.py', import.meta.url)), file + '.part',
      String(archive), String(zoom), box, String(width), String(height)], { stdio: 'inherit' });
    await rename(file + '.part', file);
  }
}
for (const [name, url] of Object.entries(urls)) {
  const file = path.join(sources, name);
  // Already fetched (a strip, or the whole venue photograph from an earlier run): kept, so a failed run resumes
  if (existsSync(file) || (name.startsWith('venue-') && existsSync(venueFile))) continue;
  if (!flag('--download')) throw new Error(`Missing ${file}; run with --download`);
  if (name === 'ground.tif' && copernicus) {
    execFileSync('python3', [fileURLToPath(new URL('./circuit-copernicus.py', import.meta.url)),
      file + '.part', bbox, String(cols), String(rows)], { stdio: 'inherit' });
    await rename(file + '.part', file);
    continue;
  }
  // Both services time out now and then on large exports
  for (let attempt = 1; ; attempt++) {
    console.log(`Fetching ${name}${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) }).catch((error) => ({ ok: false, status: error.name, headers: new Headers() }));
    if (response.ok && /image/.test(response.headers.get('content-type') ?? '')) {
      await writeFile(file, Buffer.from(await response.arrayBuffer()));
      break;
    }
    if (attempt === 5) throw new Error(`${name}: ${response.status} ${response.headers.get('content-type')}`);
    await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
  }
}
if (!existsSync(venueFile)) {
  await sharp({ create: { width: PHOTO_WIDTH, height: photoHeight, channels: 3, background: '#000' } })
    .composite(strips.map((strip) => ({ input: path.join(sources, strip.name), top: strip.top, left: 0 })))
    .jpeg({ quality: 95 })
    .toFile(venueFile);
}

// Per-pixel class from the local mean and spread of colour over a window about `radius` pixels round it
const BARE = 1, EVERGREEN = 2, FIELD = 3;
function classify(rgb, width, height, radius) {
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
  const box = (table, x0, y0, x1, y1) => table[y1 * stride + x1] - table[y0 * stride + x1] - table[y1 * stride + x0] + table[y0 * stride + x0];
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
      // Canopy is textured; mown grass (fairways, lawns) is as green and dark but smooth
      if (green > red * 1.055 && green > blue * 1.13 && green < 115 && spread > 7) classes[y * width + x] = EVERGREEN;
      else if (spread > 13 && lum < 105 && saturation > 10 && red >= blue) classes[y * width + x] = BARE;
      else if (spread < 12 && lum > 90 && lum < 200 && red > green * 1.025 && green > blue * 1.08 && saturation > 24 && saturation < 95) classes[y * width + x] = FIELD;
    }
  }
  return classes;
}

// 0..1 weight of one class, softened so graded edges don't show
async function weight(classes, width, height, wanted, sigma) {
  const mask = Buffer.alloc(width * height);
  for (let i = 0; i < mask.length; i++) mask[i] = wanted.includes(classes[i]) ? 255 : 0;
  return sharp(mask, { raw: { width, height, channels: 1 } }).blur(sigma).extractChannel(0).raw().toBuffer();
}

// Summer: recolour towards a canopy or pasture green at the pixel's own brightness
const SUMMER_WOODS = [46, 66, 34];
const SUMMER_FIELD = [94, 121, 58];
async function grade(rgb, width, height, classes, metresPerPixel) {
  const sigma = Math.max(0.6, 4 / metresPerPixel);
  const woods = await weight(classes, width, height, [BARE], sigma);
  const fields = await weight(classes, width, height, [FIELD], sigma);
  const out = Buffer.from(rgb);
  const lumOf = ([r, g, b]) => 0.3 * r + 0.59 * g + 0.11 * b;
  const woodsLum = lumOf(SUMMER_WOODS);
  const fieldLum = lumOf(SUMMER_FIELD);
  for (let p = 0; p < width * height; p++) {
    const i = p * 3;
    const lum = 0.3 * rgb[i] + 0.59 * rgb[i + 1] + 0.11 * rgb[i + 2];
    const w = (woods[p] / 255) * 0.88;
    const f = (fields[p] / 255) * 0.62;
    for (let k = 0; k < 3; k++) {
      const wood = SUMMER_WOODS[k] * Math.min(1.9, (lum / 70) * (70 / woodsLum) * 0.92 + 0.08);
      const field = SUMMER_FIELD[k] * Math.min(1.6, lum / fieldLum);
      let value = rgb[i + k];
      value = value + (wood - value) * w;
      value = value + (field - value) * f * (1 - w);
      out[i + k] = Math.max(0, Math.min(255, Math.round(value)));
    }
  }
  return out;
}

const venue = await sharp(path.join(sources, 'venue.jpg')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
if (venue.info.width * rows !== venue.info.height * cols) throw new Error('Photo extent ratio mismatch');
const metresPerPixel = ((east - west) * 111320 * Math.cos(((south + north) / 2) * (Math.PI / 180))) / venue.info.width;
const venueClasses = classify(venue.data, venue.info.width, venue.info.height, Math.max(1, Math.round(3 / metresPerPixel)));
const photo = season ? await grade(venue.data, venue.info.width, venue.info.height, venueClasses, metresPerPixel) : venue.data;

const regionImage = await sharp(path.join(sources, 'region.jpg')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const regionMetres = (regionSpan * 111320 * Math.cos(middle[1] * (Math.PI / 180))) / regionImage.info.width;
const regionPhoto = season
  ? await grade(regionImage.data, regionImage.info.width, regionImage.info.height, classify(regionImage.data, regionImage.info.width, regionImage.info.height, 1), regionMetres)
  : regionImage.data;

// Ground: heights per cell, and the woods by majority of the photograph's pixels in the cell, smoothed by a 3 × 3 vote
const raster = await sharp(path.join(sources, 'ground.tif')).raw({ depth: 'float' }).toBuffer({ resolveWithObject: true });
if (raster.info.width !== cols || raster.info.height !== rows) throw new Error('DEM resolution mismatch');
const heights = new Float64Array(cols * rows);
for (let index = 0; index < cols * rows; index++) {
  const meters = raster.data.readFloatLE(index * raster.info.channels * 4);
  if (!Number.isFinite(meters) || meters < -400 || meters > 9000) throw new Error('Invalid elevation');
  heights[index] = meters;
}
const floor = Math.floor(heights.reduce((a, b) => Math.min(a, b), Infinity));
if (heights.reduce((a, b) => Math.max(a, b), -Infinity) - floor > 1638) throw new Error('More than 1638 m of relief');
const wooded = new Float32Array(cols * rows);
const evergreen = new Float32Array(cols * rows);
const { width, height } = venue.info;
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
const vote = (field, at) => {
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
  // The canopy's colour where it's seen, so the 3D trees match the photograph
  const row = Math.floor(index / cols), col = index % cols;
  const x = Math.floor(((col + 0.5) * width) / cols), y = Math.floor(((row + 0.5) * height) / rows);
  const target = isEvergreen ? canopy.evergreen : canopy.deciduous;
  for (let k = 0; k < 3; k++) target[k] += photo[(y * width + x) * 3 + k];
  target[3]++;
}
const mean = ([r, g, b, n], fallback) => (n > 50 ? [r / n, g / n, b / n].map(Math.round) : fallback);
const deciduous = mean(canopy.deciduous, [70, 86, 48]);
const pine = mean(canopy.evergreen, [44, 62, 40]);
packed.write(LANDSCAPE_MAGIC, 0, 'latin1');
packed.writeInt16LE(floor, 4);
packed.writeUInt16LE(season ? 1 : 0, 6);
packed.set([...deciduous, ...pine], 8);

const directory = `public${base}`;
await mkdir(directory, { recursive: true });
await writeFile(`${directory}/ground.bin`, packed);
await sharp(regionPhoto, { raw: { width: regionImage.info.width, height: regionImage.info.height, channels: 3 } }).webp({ quality: 83 }).toFile(`${directory}/region.webp`);
for (const size of [1890, 3780]) {
  await sharp(photo, { raw: { width, height, channels: 3 } }).resize(size).webp({ quality: 88 }).toFile(`${directory}/aerial-${size}.webp`);
}
const woodedShare = [...wooded].filter((_, i) => packed.readUInt16LE(LANDSCAPE_HEADER_BYTES + i * 2) >= 32768).length / (cols * rows);
console.log(JSON.stringify({ id, directory, floor, relief: Math.round(heights.reduce((a, b) => Math.max(a, b), -Infinity) - floor), wooded: Math.round(woodedShare * 100) + '%', deciduous, evergreen: pine, graded: season ?? null }));
