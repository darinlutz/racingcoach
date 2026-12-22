// Improve Track Surface on a Rallycross layout (docs/virtual-circuit.md's Rallycross): rallycross mixes pavement and
// dirt, so the agent photographs the track from the satellite map at evenly spaced points round the lap, each photo
// centred on the track with a red ring, and Qwen3-VL on the Mac says whether the surface in the ring is paved or dirt
// (local-ai/agent-worker.ts). The readings become dirt sections (rallycross.ts) in a Track Studio draft for review,
// never a saved change by itself. Lap positions come from Track Data's outline, never from the model.

import sharp, { type OverlayOptions } from 'sharp';
import { query } from '../db';
import { meteredServicesOn } from '../meteredServices';
import { satelliteTileUrl } from '../mapTiles';
import { readLiveTrack } from '../trackOutlines';
import { ensureCatalog } from '../virtualCircuit/catalog';
import { CURB_VISION_MODEL } from '../virtualCircuit/curbColors';
import {
  describeSections,
  DIRT_VISION_SYSTEM,
  dirtPrompt,
  dirtSectionsProblem,
  parseSurfaceAnswer,
  readingPositions,
  sectionsFromReadings,
  type DirtSection,
} from '../virtualCircuit/rallycross';
import { circuitById } from '../virtualCircuit/registry';
import { readVersion } from '../virtualCircuit/studioStore';
import type { VirtualCircuitConfig } from '../virtualCircuit/types';
import { CurbDetectError, tileBase64 } from './curbDetect';

export const DIRT_READINGS = 20;
// The fewest readings the worker must bring back for a proposal
export const MIN_DIRT_READINGS = 12;
// About 150 m across at mid latitudes: enough to see where the dirt starts and ends around the ring
const ZOOM = 18;
const PHOTO = 256;
const RING_RADIUS = 16;

export function dirtGoal(job: { agentId: string; circuit: string | null; payload: Record<string, unknown> }) {
  return (
    job.agentId === 'circuit-supervisor' && Boolean(job.circuit) && job.payload.pipeline === 'circuit' &&
    job.payload.objective === 'surface' && job.payload.rallycross === true
  );
}

// Whether a circuit is a Rallycross layout, by its Track Data track's Track Type
export async function isRallycrossCircuit(config: VirtualCircuitConfig): Promise<boolean> {
  const [row] = await query<{ track_category: string | null }>(
    `SELECT track_category FROM racingcoach."Tracks" WHERE lower(track_key) = lower($1) LIMIT 1`,
    [config.trackKeys[0]]
  );
  return row?.track_category === 'Rallycross';
}

function worldPixel(lat: number, lon: number, z: number) {
  const scale = 2 ** z * PHOTO;
  const rad = (lat * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * scale,
    y: ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * scale,
  };
}

const RING = Buffer.from(
  `<svg width="${PHOTO}" height="${PHOTO}" xmlns="http://www.w3.org/2000/svg"><circle cx="${PHOTO / 2}" cy="${PHOTO / 2}" r="${RING_RADIUS}" fill="none" stroke="#ff1a1a" stroke-width="3"/></svg>`
);

// One satellite photo centred on a point, with a red ring on it, as base64 JPEG; null when its tiles can't be had
async function ringPhoto(userId: number, lat: number, lon: number): Promise<string | null> {
  const centre = worldPixel(lat, lon, ZOOM);
  const left = Math.floor(centre.x - PHOTO / 2);
  const top = Math.floor(centre.y - PHOTO / 2);
  const tx0 = Math.floor(left / PHOTO);
  const ty0 = Math.floor(top / PHOTO);
  const tx1 = Math.floor((left + PHOTO - 1) / PHOTO);
  const ty1 = Math.floor((top + PHOTO - 1) / PHOTO);
  const tiles: OverlayOptions[] = [];
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let ty = ty0; ty <= ty1; ty++) {
      const tile = await tileBase64(userId, ZOOM, tx, ty);
      if (!tile) return null;
      tiles.push({ input: await sharp(Buffer.from(tile, 'base64')).resize(PHOTO, PHOTO).png().toBuffer(), left: (tx - tx0) * PHOTO, top: (ty - ty0) * PHOTO });
    }
  }
  const mosaic = await sharp({ create: { width: (tx1 - tx0 + 1) * PHOTO, height: (ty1 - ty0 + 1) * PHOTO, channels: 3, background: '#000' } })
    .composite(tiles)
    .png()
    .toBuffer();
  const crop = await sharp(mosaic).extract({ left: left - tx0 * PHOTO, top: top - ty0 * PHOTO, width: PHOTO, height: PHOTO }).png().toBuffer();
  const photo = await sharp(crop).composite([{ input: RING }]).jpeg({ quality: 85 }).toBuffer();
  return photo.toString('base64');
}

async function circuitState(id: string) {
  await ensureCatalog();
  const base = circuitById(id);
  if (!base) throw new CurbDetectError(`Unknown circuit ${id}.`);
  const current = await readVersion(base.id);
  return { base, config: current ?? base, revision: current?.version ?? 0 };
}

// What the Mac worker needs: the ringed photos at their lap positions and the exact request for Qwen3-VL
export async function dirtContext(circuit: string, userId: number) {
  const { base, config, revision } = await circuitState(circuit);
  if (!satelliteTileUrl(0, 0, 0)) throw new CurbDetectError('Satellite imagery is not set up (SATELLITE_TILE_URL).', 503);
  if (!(await meteredServicesOn())) throw new CurbDetectError('Satellite imagery is paused.', 503);
  const track = await readLiveTrack(base.trackKeys[0]);
  const outline = track?.outline;
  if (outline?.kind !== 'latlon') throw new CurbDetectError('An exact Track Data outline is required.');
  const points = outline.points as [number, number][];
  // A few at a time: the worker waits for this answer, and neighbouring photos share tiles from the cache
  const positions = readingPositions(DIRT_READINGS);
  const photos: { pct: number; image: string }[] = [];
  for (let i = 0; i < positions.length; i += 5) {
    const batch = await Promise.all(positions.slice(i, i + 5).map(async (pct) => {
      const [lat, lon] = points[Math.min(points.length - 1, Math.round(pct * points.length) % points.length)];
      const image = await ringPhoto(userId, lat, lon).catch(() => null);
      return image ? { pct, image } : null;
    }));
    photos.push(...batch.filter((photo): photo is { pct: number; image: string } => photo != null));
  }
  if (photos.length < MIN_DIRT_READINGS) throw new CurbDetectError('Too few satellite photos could be fetched (daily tile budget or provider).', 502);
  return {
    name: base.name,
    revision,
    current: config.dirtSections ?? [],
    model: CURB_VISION_MODEL,
    system: DIRT_VISION_SYSTEM,
    prompt: dirtPrompt(base.name),
    photos,
  };
}

const sameSections = (a: readonly DirtSection[], b: readonly DirtSection[]) =>
  a.length === b.length && a.every((s, i) => Math.abs(s.from - b[i].from) < 1e-4 && Math.abs(s.to - b[i].to) < 1e-4);

// The worker's readings as a proposed change; refused when too few, when they don't show both pavement and dirt, or
// when they change nothing
export async function dirtProposal(circuit: string, answers: unknown) {
  const readings = (Array.isArray(answers) ? answers : [])
    .filter((item): item is { pct: number; answer: unknown } => !!item && typeof item === 'object' && typeof (item as { pct?: unknown }).pct === 'number')
    .map((item) => ({ pct: item.pct, surface: parseSurfaceAnswer(item.answer) }));
  if (readings.length < MIN_DIRT_READINGS) throw new CurbDetectError(`Only ${readings.length} surface readings came back. No draft created.`);
  const counts = { dirt: readings.filter((r) => r.surface === 'dirt').length, paved: readings.filter((r) => r.surface === 'paved').length };
  const sections = sectionsFromReadings(readings);
  if (!sections) {
    throw new CurbDetectError(
      `Rallycross tracks have both dirt and pavement, but the satellite readings found ${counts.dirt} dirt and ${counts.paved} paved points. No draft created; draw the dirt sections in Track Studio.`
    );
  }
  const problem = dirtSectionsProblem(sections);
  if (problem) throw new CurbDetectError(`${problem}. No draft created.`);
  const { base, config, revision } = await circuitState(circuit);
  const before = config.dirtSections ?? [];
  if (sameSections(before, sections)) throw new CurbDetectError(`${base.name}'s dirt sections are already ${describeSections(before)}. No draft created.`);
  const confidence = counts.dirt + counts.paved >= readings.length * 0.8 ? 'high' : counts.dirt + counts.paved >= readings.length * 0.6 ? 'medium' : 'low';
  const summary = `Circuit Factory · surface · from r${revision} · dirt ${describeSections(sections)} (${counts.dirt} dirt, ${counts.paved} paved of ${readings.length} readings)`;
  return { sections, before, readings, counts, confidence, baseRevision: revision, summary };
}

// The approved proposal applied to the circuit's latest Studio revision. Refused when the dirt sections changed
// since the draft was made; other changes to the layout are kept.
export async function dirtApproval(circuit: string, result: Record<string, unknown> | null) {
  const sections = result?.sections as DirtSection[] | undefined;
  const before = result?.before as DirtSection[] | undefined;
  if (!Array.isArray(sections) || !Array.isArray(before)) throw new Error('This dirt surface proposal is incomplete. Reject it and run Improve Track Surface again.');
  const { config, revision } = await circuitState(circuit);
  if (!sameSections(config.dirtSections ?? [], before)) throw new Error('Dirt sections changed since this draft. Reject it and run Improve Track Surface again.');
  const summary = String(result?.note ?? `Circuit Factory · surface · dirt ${describeSections(sections)}`);
  return { config: { ...config, dirtSections: sections, status: 'draft', factorySummary: summary } as VirtualCircuitConfig, expected: revision, summary };
}
