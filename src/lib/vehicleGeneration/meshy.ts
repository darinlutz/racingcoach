import { z } from 'zod';
import { readBodyLimited } from '../requestBody.ts';

const api = 'https://api.meshy.ai/openapi/v2';
const task = z.object({
  id: z.string().uuid(),
  status: z.enum(['PENDING', 'IN_PROGRESS', 'SUCCEEDED', 'FAILED', 'CANCELED']),
  progress: z.number().min(0).max(100),
  consumed_credits: z.number().nonnegative().nullish(),
  output: z.object({ model_urls: z.object({ glb: z.string().url() }).optional() }).nullish(),
  task_error: z.object({ code: z.string().nullish() }).nullish(),
});

export class MeshyError extends Error {
  constructor(readonly status: number, readonly retrySeconds: number) {
    super('Meshy returned HTTP ' + status);
  }
}

async function call(path: string, payload?: object) {
  const key = process.env.MESHY_API_KEY?.trim();
  if (!key) throw new Error('Configure MESHY_API_KEY');
  const response = await fetch(api + path, {
    method: payload ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: payload && JSON.stringify(payload), signal: AbortSignal.timeout(30_000),
  });
  const retrySeconds = Math.max(5, Number(response.headers.get('Retry-After')) || 5);
  if (!response.ok) throw new MeshyError(response.status, retrySeconds);
  return { data: await response.json(), retrySeconds };
}

export async function testMeshy() {
  await call('/tasks?page_size=1');
}

export async function submitMeshy(image: Buffer) {
  const { data } = await call('/image-to-3d', {
    image_url: 'data:image/jpeg;base64,' + image.toString('base64'),
    ai_model: 'meshy-7.5', texture_model: 'meshy-7', should_texture: true,
    enable_pbr: true, texture_resolution: '2k', should_remesh: true,
    topology: 'triangle', target_polycount: 100000, target_formats: ['glb'],
  });
  return task.pick({ id: true }).parse(data).id;
}

export async function pollMeshy(id: string) {
  const { data, retrySeconds } = await call('/tasks/' + z.string().uuid().parse(id));
  const result = task.parse(data);
  if (result.id !== id) throw new Error('Unexpected Meshy task identifier');
  return { result, retrySeconds };
}

export async function recoverMeshyReference(id: string) {
  const { data } = await call('/tasks/' + z.string().uuid().parse(id));
  const metadata = z.object({
    id: z.literal(id), type: z.literal('image-to-3d'), input: z.object({ image_url: z.string() }),
  }).parse(data);
  return downloadMeshy(metadata.input.image_url, 20 * 1024 * 1024);
}

export async function downloadMeshy(link: string, limit = 128 * 1024 * 1024) {
  const url = new URL(link);
  if (url.origin !== 'https://assets.meshy.ai' || url.username || url.password) {
    throw new Error('Unexpected Meshy download host');
  }
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new MeshyError(response.status, 60);
  return readBodyLimited(response, limit);
}
