import { getCurrentUser } from '@/lib/session';
import { isAdmin } from '@/lib/roles';
import { ensureCatalog } from '@/lib/virtualCircuit/catalog';
import { circuitById } from '@/lib/virtualCircuit/registry';
import { liveEnvironmentChoice, rankCircuitGlb } from '@/lib/agentPlatform/environment';
import { listCircuitGlbCandidates } from '@/lib/agentPlatform/store';
import type { GraphicsQuality } from '@/lib/virtualCircuit/types';

// Live Racing environment source (Phase 7). Signed-in viewers get procedural EnvironmentAssets. Admins may get a
// Circuit Factory draft GLB URL. TV never calls this. A missing file still draws the procedural scene.

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 401 });
  await ensureCatalog();
  const url = new URL(request.url);
  const base = circuitById(url.searchParams.get('id'));
  if (!base) return new Response(null, { status: 404 });
  const qualityRaw = url.searchParams.get('quality');
  const quality: GraphicsQuality =
    qualityRaw === 'low' || qualityRaw === 'medium' || qualityRaw === 'high' || qualityRaw === 'ultra' ? qualityRaw : 'medium';
  if (!user || !isAdmin(user.role)) {
    return Response.json({ source: 'procedural' }, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  try {
    const ranked = rankCircuitGlb(await listCircuitGlbCandidates(base.id));
    return Response.json(liveEnvironmentChoice({ admin: true, quality, ranked }), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch {
    return Response.json({ source: 'procedural' }, { headers: { 'Cache-Control': 'private, no-store' } });
  }
}
