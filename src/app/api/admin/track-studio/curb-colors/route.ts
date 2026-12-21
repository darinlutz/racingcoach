import { labJson, labServer, LabUnavailableError } from '@/lib/aiLab/gatewayClient';
import { throttled } from '@/lib/aiLab/routeHelpers';
import { localAiAdmin } from '@/lib/localAi/adminAuth';
import { readMapTrack } from '@/lib/liveMapTrack';
import { cornerPhotos, CurbDetectError, curbPrompt } from '@/lib/agentPlatform/curbDetect';
import { readJsonLimited } from '@/lib/requestBody';
import { ensureCatalog } from '@/lib/virtualCircuit/catalog';
import { CURB_VISION_MODEL, CURB_VISION_SYSTEM, parseCurbColorAnswer } from '@/lib/virtualCircuit/curbColors';
import { circuitById } from '@/lib/virtualCircuit/registry';

// Track Studio's Detect from satellite map (Admins only, 404 otherwise): the satellite tiles at the layout's tightest
// corners, at the provider's highest zoom, are shown to Qwen3-VL on the Mac through the signed AI Lab gateway
// (POST /lab/chat with images; LOCAL_AI_LAB on the Mac), which names the curbs' two paint colors. Body { id }; answers
// { colors, confidence, notes, images }. Nothing is saved: the page puts the colors in the draft for the Admin to check.

const fail = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(request: Request) {
  const { user, denied } = await localAiAdmin();
  if (denied) return denied;
  if (throttled(user.id, 'curbColors', 4)) return fail('Too many requests. Try again shortly.', 429);
  const body = (await readJsonLimited(request, 10_000).catch(() => null)) as Record<string, unknown> | null;
  await ensureCatalog();
  const base = circuitById(typeof body?.id === 'string' ? body.id : null);
  if (!base) return fail('Unknown circuit');
  const track = await readMapTrack(user, base.trackKeys[0], null);
  if (track?.approximate) return fail('An exact Track Data outline is required.');
  try {
    const images = await cornerPhotos(base, track?.outline, user.id);
    const server = await labServer();
    const answer = await labJson(server, 'POST /lab/chat', {
      model: CURB_VISION_MODEL,
      system: CURB_VISION_SYSTEM,
      prompt: curbPrompt(base.name, images.length),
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
    if (error instanceof CurbDetectError) return fail(error.message, error.status);
    if (error instanceof LabUnavailableError) return fail(`Local AI unavailable: ${error.message}`, 503);
    console.error('Curb color detection failed:', error);
    return fail('Curb color detection failed', 500);
  }
}
