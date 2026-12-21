import { labJson, labServer, LabUnavailableError } from '@/lib/aiLab/gatewayClient';
import { throttled } from '@/lib/aiLab/routeHelpers';
import { localAiAdmin } from '@/lib/localAi/adminAuth';
import { readMapTrack } from '@/lib/liveMapTrack';
import { cachedTile, cacheTile, returnTileFetch, takeTileFetch } from '@/lib/mapTileBudget';
import { MAX_TILE_ZOOM, satelliteTileUrl } from '@/lib/mapTiles';
import { meteredServicesOn } from '@/lib/meteredServices';
import { readJsonLimited } from '@/lib/requestBody';
import { ensureCatalog } from '@/lib/virtualCircuit/catalog';
import { CURB_VISION_MODEL, CURB_VISION_SYSTEM, parseCurbColorAnswer } from '@/lib/virtualCircuit/curbColors';
import { buildCircuit } from '@/lib/virtualCircuit/generate';
import { circuitById } from '@/lib/virtualCircuit/registry';

// Track Studio's Detect from satellite map (Admins only, 404 otherwise): the satellite tiles at the layout's tightest
// corners, at the provider's highest zoom, are shown to Qwen3-VL on the Mac through the signed AI Lab gateway
// (POST /lab/chat with images; LOCAL_AI_LAB on the Mac), which names the curbs' two paint colors. Body { id }; answers
// { colors, confidence, notes, images }. Nothing is saved: the page puts the colors in the draft for the Admin to check.

const fail = (error: string, status = 400) => Response.json({ error }, { status });
const CORNER_PHOTOS = 4;
const ZOOM = Math.min(19, MAX_TILE_ZOOM);

function tileAt(lat: number, lon: number, z: number) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return { x: Math.min(n - 1, Math.max(0, x)), y: Math.min(n - 1, Math.max(0, y)) };
}

async function tileBase64(userId: number, z: number, x: number, y: number): Promise<string | null> {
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

export async function POST(request: Request) {
  const { user, denied } = await localAiAdmin();
  if (denied) return denied;
  if (throttled(user.id, 'curbColors', 4)) return fail('Too many requests. Try again shortly.', 429);
  const body = (await readJsonLimited(request, 10_000).catch(() => null)) as Record<string, unknown> | null;
  await ensureCatalog();
  const base = circuitById(typeof body?.id === 'string' ? body.id : null);
  if (!base) return fail('Unknown circuit');
  if (!satelliteTileUrl(0, 0, 0)) return fail('Satellite imagery is not set up (SATELLITE_TILE_URL).', 503);
  if (!(await meteredServicesOn())) return fail('Satellite imagery is paused.', 503);
  const track = await readMapTrack(user, base.trackKeys[0], null);
  if (track?.outline?.kind !== 'latlon' || track.approximate) return fail('An exact Track Data outline is required.');
  const points = track.outline.points as [number, number][];
  try {
    const build = buildCircuit(base, track.outline, 'low');
    const corners = [...(build?.corners ?? [])].sort((a, b) => a.minRadius - b.minRadius).slice(0, CORNER_PHOTOS);
    if (!corners.length) return fail('No corners found on this layout.');
    const seen = new Set<string>();
    const images: string[] = [];
    for (const corner of corners) {
      const span = (corner.to - corner.from + 1) % 1;
      const apex = (corner.from + span / 2) % 1;
      const [lat, lon] = points[Math.min(points.length - 1, Math.round(apex * points.length) % points.length)];
      const { x, y } = tileAt(lat, lon, ZOOM);
      if (seen.has(`${x}/${y}`)) continue;
      seen.add(`${x}/${y}`);
      const image = await tileBase64(user.id, ZOOM, x, y);
      if (image) images.push(image);
    }
    if (!images.length) return fail('No satellite tiles could be fetched (daily tile budget or provider).', 502);
    const server = await labServer();
    const answer = await labJson(server, 'POST /lab/chat', {
      model: CURB_VISION_MODEL,
      system: CURB_VISION_SYSTEM,
      prompt: `These ${images.length} satellite photos show corners of ${base.name}. What two colors are its curbs painted?`,
      images,
      params: { temperature: 0.1, maxTokens: 200 },
      stream: false,
    }, 180_000);
    if (answer.status !== 200 || typeof answer.body.text !== 'string') {
      const reason = String(answer.body.error ?? answer.status);
      return fail(reason === 'modelNotInstalled' ? `${CURB_VISION_MODEL} isn't installed on the Mac.` : `Local AI unavailable (${reason}). Check AI Lab.`, 503);
    }
    const parsed = parseCurbColorAnswer(answer.body.text);
    if (!parsed) return fail('Qwen3-VL gave no usable answer. Pick the colors by hand.', 422);
    return Response.json({ ...parsed, images: images.length });
  } catch (error) {
    if (error instanceof LabUnavailableError) return fail(`Local AI unavailable: ${error.message}`, 503);
    console.error('Curb color detection failed:', error);
    return fail('Curb color detection failed', 500);
  }
}
