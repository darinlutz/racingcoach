import { mkdir, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { landscapes } from '../src/lib/virtualCircuit/landscape.ts';

const [, , circuit, photo, dem, region] = process.argv;
const { base, cols, rows } = landscapes.get(circuit);
const directory = `public${base}`;
const image = sharp(photo);
const metadata = await image.metadata();
if (metadata.width * rows !== metadata.height * cols) throw new Error('Photo extent ratio mismatch');
const raster = await sharp(dem).raw({ depth: 'float' }).toBuffer({ resolveWithObject: true });
if (raster.info.width !== cols || raster.info.height !== rows) throw new Error('DEM resolution mismatch');
const rgb = await image.clone().resize(cols, rows).removeAlpha().raw().toBuffer();
const packed = Buffer.alloc(cols * rows * 2);
for (let index = 0; index < cols * rows; index++) {
  const meters = raster.data.readFloatLE(index * raster.info.channels * 4);
  if (!Number.isFinite(meters) || meters < 0 || meters > 3276) throw new Error('Invalid elevation');
  const red = rgb[index * 3];
  const green = rgb[index * 3 + 1];
  const blue = rgb[index * 3 + 2];
  const forest = green > red * 1.055 && green > blue * 1.13 && green < 115;
  packed.writeUInt16LE(Math.round(meters * 10) | (forest ? 32768 : 0), index * 2);
}
await mkdir(directory, { recursive: true });
await writeFile(`${directory}/ground.bin`, packed);
await sharp(region).webp({ quality: 83 }).toFile(`${directory}/region.webp`);
for (const width of [1890, 3780]) {
  await image.clone().resize(width).webp({ quality: 88 }).toFile(`${directory}/aerial-${width}.webp`);
}
