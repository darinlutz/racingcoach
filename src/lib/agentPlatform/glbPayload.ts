// Circuit Factory draft GLBs the Mac worker POSTs with HMAC complete/artifact. Pure enough for unit tests.
import { createHash } from 'node:crypto';

export const WORKER_GLB_MAX_BYTES = 8_000_000;

export function decodeWorkerGlb(input: { glbBase64?: unknown; sha256?: unknown }): { ok: true; buffer: Buffer; sha256: string } | { ok: false } {
  if (typeof input.glbBase64 !== 'string' || input.glbBase64.length > 12_000_000) return { ok: false };
  let buffer: Buffer;
  try {
    buffer = Buffer.from(input.glbBase64, 'base64');
  } catch {
    return { ok: false };
  }
  if (buffer.length < 12 || buffer.length > WORKER_GLB_MAX_BYTES) return { ok: false };
  if (buffer.subarray(0, 4).toString() !== 'glTF') return { ok: false };
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  if (typeof input.sha256 === 'string' && input.sha256.length === 64 && input.sha256 !== sha256) return { ok: false };
  return { ok: true, buffer, sha256 };
}
