import { getCurrentUser } from '@/lib/session';
import { ensureCatalog } from '@/lib/virtualCircuit/catalog';
import { circuitById } from '@/lib/virtualCircuit/registry';
import { readVersion } from '@/lib/virtualCircuit/studioStore';

export async function GET(request: Request) {
  if (!await getCurrentUser()) return new Response(null, { status: 401 });
  await ensureCatalog();
  const base = circuitById(new URL(request.url).searchParams.get('id'));
  if (!base) return new Response(null, { status: 404 });
  return Response.json(await readVersion(base.id, true), { headers: { 'Cache-Control': 'private, no-store' } });
}
