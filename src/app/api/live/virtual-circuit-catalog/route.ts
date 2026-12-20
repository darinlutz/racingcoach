import { getCurrentUser } from '@/lib/session';
import { listCatalog } from '@/lib/virtualCircuit/catalog';

// Built Track Studio circuits (not in the static registry) so Live Racing can find them by track key.

export async function GET() {
  if (!await getCurrentUser()) return new Response(null, { status: 401 });
  const rows = await listCatalog();
  return Response.json({
    circuits: rows.map(row => row.config),
    landscapes: Object.fromEntries(rows.map(row => [row.circuit, row.landscape])),
  }, { headers: { 'Cache-Control': 'private, max-age=30' } });
}
