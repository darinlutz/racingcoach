import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { labAdmin, unavailable } from '@/lib/aiLab/routeHelpers';
import { artifactPathLooksSafe } from '@/lib/agentPlatform/environment';
import { getArtifact } from '@/lib/agentPlatform/store';
import { PLATFORM_LIMITS } from '@/lib/agentPlatform/rules';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Admin-only Circuit Factory draft GLB (Phase 7). Never a signed URL. Track Studio remains the publish gate.
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { denied } = await labAdmin();
  if (denied) return denied;
  const { id } = await context.params;
  if (!UUID.test(id)) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  try {
    const artifact = await getArtifact(id);
    if (!artifact || artifact.kind !== 'glb') {
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    if (artifact.status !== 'completed' && artifact.status !== 'awaiting_approval') {
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    const stored = artifact.glb && artifact.glb.length > 0 ? artifact.glb : null;
    if (stored) {
      if (stored.length > PLATFORM_LIMITS.maxArtifactBytes.max) {
        return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
      }
      return new Response(new Uint8Array(stored), {
        headers: {
          'Content-Type': 'model/gltf-binary',
          'Content-Length': String(stored.length),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': 'inline',
        },
      });
    }
    if (!artifactPathLooksSafe(artifact.path, process.cwd(), tmpdir()) || !existsSync(artifact.path)) {
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    const resolved = realpathSync(artifact.path);
    if (!artifactPathLooksSafe(resolved, process.cwd(), tmpdir())) {
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    const stat = statSync(resolved);
    if (!stat.isFile() || stat.size <= 0 || stat.size > PLATFORM_LIMITS.maxArtifactBytes.max) {
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    return new Response(Readable.toWeb(createReadStream(resolved)) as ReadableStream, {
      headers: {
        'Content-Type': 'model/gltf-binary',
        'Content-Length': String(stat.size),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'inline',
      },
    });
  } catch (error) {
    return unavailable(error);
  }
}
