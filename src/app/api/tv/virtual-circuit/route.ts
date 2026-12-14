import { getTvSession } from '@/lib/tvAuth';
import { circuitById } from '@/lib/virtualCircuit/registry';
import { readVersion } from '@/lib/virtualCircuit/studioStore';

// TV Broadcast Mode's 3D Virtual Circuit layout: the last published version of a registered circuit (or null, when the
// TV draws the built-in layout), as GET /api/live/virtual-circuit gives the Live Racing page. Paired TVs only.
export async function GET(request: Request) {
  if (!await getTvSession()) return new Response(null, { status: 401 });
  const base = circuitById(new URL(request.url).searchParams.get('id'));
  if (!base) return new Response(null, { status: 404 });
  return Response.json(await readVersion(base.id, true), { headers: { 'Cache-Control': 'private, no-store' } });
}
