// Curb color detection from satellite imagery (docs/virtual-circuit.md's Curb colors), shared by Track Studio's
// Detect from satellite map button and Circuit Factory's Set Curb Colors agent. The satellite tiles at the layout's
// tightest corners, at the provider's highest zoom, are what Qwen3-VL is shown; its answer is read by
// parseCurbColorAnswer. The agent's answer becomes a draft the Admin approves, never a saved change by itself.

import { cachedTile, cacheTile, returnTileFetch, takeTileFetch } from '../mapTileBudget';
import { MAX_TILE_ZOOM, satelliteTileUrl } from '../mapTiles';
import { meteredServicesOn } from '../meteredServices';
import { readLiveTrack } from '../trackOutlines';
import type { TrackOutline } from '../trackOutlines';
import { ensureCatalog } from '../virtualCircuit/catalog';
import {
  CURB_PAINT,
  CURB_VISION_MODEL,
  CURB_VISION_SYSTEM,
  curbColorsFor,
  parseCurbColorAnswer,
  type CurbColors,
} from '../virtualCircuit/curbColors';
import { buildCircuit } from '../virtualCircuit/generate';
import { circuitById } from '../virtualCircuit/registry';
import { readVersion } from '../virtualCircuit/studioStore';
import type { VirtualCircuitConfig } from '../virtualCircuit/types';

const CORNER_PHOTOS = 4;
const ZOOM = Math.min(19, MAX_TILE_ZOOM);

export class CurbDetectError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function curbGoal(job: { agentId: string; circuit: string | null; payload: Record<string, unknown> }) {
  return job.agentId === 'circuit-supervisor' && Boolean(job.circuit) && job.payload.pipeline === 'circuit' && job.payload.objective === 'curbs';
}

export function tileAt(lat: number, lon: number, z: number) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return { x: Math.min(n - 1, Math.max(0, x)), y: Math.min(n - 1, Math.max(0, y)) };
}

export async function tileBase64(userId: number, z: number, x: number, y: number): Promise<string | null> {
  const key = `${z}/${x}/${y}`;
  const cached = cachedTile(key);
  if (cached) return Buffer.from(cached.body).toString('base64');
  const url = satelliteTileUrl(z, x, y);
  if (!url || takeTileFetch(userId, Date.now(), { exemptFromUserLimit: true }) !== 'ok') return null;
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!response?.ok) {
    returnTileFetch(userId);
    return null;
  }
  const body = await response.arrayBuffer();
  cacheTile(key, body, response.headers.get('content-type') ?? 'image/jpeg');
  return Buffer.from(body).toString('base64');
}

// The satellite photos of the layout's tightest corners, base64, at most CORNER_PHOTOS, one per tile
export async function cornerPhotos(base: VirtualCircuitConfig, outline: TrackOutline | null | undefined, userId: number): Promise<string[]> {
  if (!satelliteTileUrl(0, 0, 0)) throw new CurbDetectError('Satellite imagery is not set up (SATELLITE_TILE_URL).', 503);
  if (!(await meteredServicesOn())) throw new CurbDetectError('Satellite imagery is paused.', 503);
  if (outline?.kind !== 'latlon') throw new CurbDetectError('An exact Track Data outline is required.');
  const points = outline.points as [number, number][];
  const build = buildCircuit(base, outline, 'low');
  const corners = [...(build?.corners ?? [])].sort((a, b) => a.minRadius - b.minRadius).slice(0, CORNER_PHOTOS);
  if (!corners.length) throw new CurbDetectError('No corners found on this layout.');
  const seen = new Set<string>();
  const images: string[] = [];
  for (const corner of corners) {
    const span = (corner.to - corner.from + 1) % 1;
    const apex = (corner.from + span / 2) % 1;
    const [lat, lon] = points[Math.min(points.length - 1, Math.round(apex * points.length) % points.length)];
    const { x, y } = tileAt(lat, lon, ZOOM);
    if (seen.has(`${x}/${y}`)) continue;
    seen.add(`${x}/${y}`);
    const image = await tileBase64(userId, ZOOM, x, y);
    if (image) images.push(image);
  }
  if (!images.length) throw new CurbDetectError('No satellite tiles could be fetched (daily tile budget or provider).', 502);
  return images;
}

export const curbPrompt = (name: string, count: number) =>
  `These ${count} satellite photos show corners of ${name}. What two colors are its curbs painted?`;

async function circuitState(id: string) {
  await ensureCatalog();
  const base = circuitById(id);
  if (!base) throw new CurbDetectError(`Unknown circuit ${id}.`);
  const current = await readVersion(base.id);
  return { base, current, config: current ?? base, revision: current?.version ?? 0 };
}

// What the Mac worker needs to ask Qwen3-VL for a Set Curb Colors job: the photos and the exact request
export async function curbContext(circuit: string, userId: number) {
  const { base, config, revision } = await circuitState(circuit);
  const track = await readLiveTrack(base.trackKeys[0]);
  const images = await cornerPhotos(base, track?.outline, userId);
  return {
    name: base.name,
    revision,
    current: curbColorsFor(config),
    model: CURB_VISION_MODEL,
    system: CURB_VISION_SYSTEM,
    prompt: curbPrompt(base.name, images.length),
    images,
  };
}

const paintName = (hex: string) => Object.entries(CURB_PAINT).find(([, value]) => value === hex.toLowerCase())?.[0] ?? hex;
export const curbColorWords = (colors: CurbColors) => `${paintName(colors[0])} and ${paintName(colors[1])}`;
const sameColors = (a: CurbColors, b: CurbColors) => a[0].toLowerCase() === b[0].toLowerCase() && a[1].toLowerCase() === b[1].toLowerCase();

// Qwen3-VL's answer as a proposed change; refused when it can't be read or changes nothing
export async function curbProposal(circuit: string, answer: unknown) {
  const parsed = typeof answer === 'string' ? parseCurbColorAnswer(answer) : null;
  if (!parsed) throw new CurbDetectError('Qwen3-VL gave no usable answer. No draft created.');
  const { base, config, revision } = await circuitState(circuit);
  const before = curbColorsFor(config);
  if (sameColors(before, parsed.colors) || sameColors(before, [parsed.colors[1], parsed.colors[0]])) {
    throw new CurbDetectError(`${base.name}'s curbs are already ${curbColorWords(before)}. No draft created.`);
  }
  const summary = `Circuit Factory · curbs · from r${revision} · ${curbColorWords(before)} → ${curbColorWords(parsed.colors)} (${parsed.confidence} confidence)`;
  return { colors: parsed.colors, before, confidence: parsed.confidence, notes: parsed.notes, baseRevision: revision, summary };
}

// The approved proposal applied to the circuit's latest Studio revision. Refused when the curb colors changed
// since the draft was made; other changes to the layout are kept.
export async function curbApproval(circuit: string, result: Record<string, unknown> | null) {
  const colors = result?.colors as CurbColors | undefined;
  const before = result?.before as CurbColors | undefined;
  if (!Array.isArray(colors) || !Array.isArray(before)) throw new Error('This curb color proposal is incomplete. Reject it and run Set Curb Colors again.');
  const { config, revision } = await circuitState(circuit);
  if (!sameColors(curbColorsFor(config), before)) throw new Error('Curb colors changed since this draft. Reject it and run Set Curb Colors again.');
  const summary = String(result?.note ?? `Circuit Factory · curbs · ${curbColorWords(colors)}`);
  return { config: { ...config, curbColors: colors, factorySummary: summary } as VirtualCircuitConfig, expected: revision, summary };
}
