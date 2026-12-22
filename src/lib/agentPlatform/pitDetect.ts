import { join } from 'node:path';
import sharp from 'sharp';
import { query } from '../db';
import { readLiveTrack } from '../trackOutlines';
import { landscapes, type LandscapeSource } from '../virtualCircuit/landscape';
import { CURB_VISION_MODEL } from '../virtualCircuit/curbColors';
import { rangeSpan, wrapPct } from '../virtualCircuit/pitRoad';
import type { PitRoadDef, VirtualCircuitConfig } from '../virtualCircuit/types';

export async function ovalLayout(config: VirtualCircuitConfig) {
  const [row] = await query<{ track_category: string }>(
    'SELECT track_category FROM racingcoach."Tracks" WHERE lower(track_key) = lower($1) LIMIT 1', [config.trackKeys[0]]);
  return row?.track_category === 'Oval';
}

// Crop the photographed frontstretch (or backstretch) with enough room on either side for the pit apron.
async function pitPhoto(source: LandscapeSource, points: [number, number][], pit: PitRoadDef) {
  const photo = sharp(join(process.cwd(), 'public', source.base, 'aerial-3780.webp'));
  const { width, height } = await photo.metadata();
  if (!width || !height) throw new Error('Missing satellite photo dimensions.');
  const pixels = Array.from({ length: 33 }, (_, i) => {
    const pct = wrapPct(pit.from + rangeSpan(pit) * i / 32);
    const [lat, lon] = points[Math.round(pct * points.length) % points.length];
    return [(lon - source.west) / (source.east - source.west) * width,
      (source.north - lat) / (source.north - source.south) * height];
  });
  if (pixels.some(([x, y]) => x < 0 || x >= width || y < 0 || y >= height)) throw new Error('Pit road lies outside the satellite photo.');
  const xs = pixels.map(p => p[0]), ys = pixels.map(p => p[1]);
  const pad = Math.max(60, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 0.25);
  const left = Math.max(0, Math.floor(Math.min(...xs) - pad)), top = Math.max(0, Math.floor(Math.min(...ys) - pad));
  const right = Math.min(width, Math.ceil(Math.max(...xs) + pad)), bottom = Math.min(height, Math.ceil(Math.max(...ys) + pad));
  return (await photo.extract({ left, top, width: right - left, height: bottom - top })
    .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true }).jpeg().toBuffer()).toString('base64');
}

export async function pitVisionContext(config: VirtualCircuitConfig, revision: number) {
  if (!config.pitRoad || !await ovalLayout(config)) return null;
  const source = landscapes.get(config.id);
  const track = await readLiveTrack(config.trackKeys[0]);
  if (!source || track?.outline?.kind !== 'latlon') throw new Error('Oval pit inspection needs a venue satellite photo and measured outline.');
  return inspectPitPhotos(config, revision, source, track.outline.points);
}

export async function inspectPitPhotos(config: VirtualCircuitConfig, revision: number, source: LandscapeSource, points: [number, number][]) {
  const keys = (['pitRoad', 'secondaryPitRoad'] as const).filter(key => config[key]);
  const images = await Promise.all(keys.map(key => pitPhoto(source, points, config[key]!)));
  return { model: CURB_VISION_MODEL, revision, images,
    system: `Analyze the shape of the row of pit stalls ${keys.every(key => config[key]?.side === 'inside') ? 'on the infield side of the oval' : 'beside the oval'}. First locate the grass or apron separating pit stalls from the racing surface beside the grandstand. Inspect both edges of this divider. A wedge that widens in the middle, with a straight pit-side edge and a bowed grandstand-side edge, indicates a straight pit. A uniformly spaced divider with matching curvature on both edges indicates contour. Ignore short merge ramps at the ends. Use unsure if the pit stalls are obscured. Return JSON.`,
    prompt: keys.length === 1 ? 'Describe the divider and pit stall alignment in the evidence field first, then set pitRoad to straight, contour or unsure.'
      : 'The first photo shows pitRoad and the second secondaryPitRoad. Describe the dividers and pit stall alignment first, then set each key independently to straight, contour or unsure.' };
}
