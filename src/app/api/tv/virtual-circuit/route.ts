import { getTvSession } from '@/lib/tvAuth';
import { ensureCatalog } from '@/lib/virtualCircuit/catalog';
import { circuitById } from '@/lib/virtualCircuit/registry';
import { readVersion } from '@/lib/virtualCircuit/studioStore';

// TV Broadcast Mode's 3D Virtual Circuit layout: the last published version of a registered circuit.
// A null response means Track Unavailable, even for a circuit with a built-in layout. Paired TVs only.
export async function GET(request: Request) {
  if (!await getTvSession()) return new Response(null, { status: 401 });
  await ensureCatalog();
  const base = circuitById(new URL(request.url).searchParams.get('id'));
  if (!base) return new Response(null, { status: 404 });
  return Response.json(await readVersion(base.id, true), { headers: { 'Cache-Control': 'private, no-store' } });
}
