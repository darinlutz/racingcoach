import { getTvSession } from '@/lib/tvAuth';
import { listCatalog } from '@/lib/virtualCircuit/catalog';

export async function GET() {
  if (!await getTvSession()) return new Response(null, { status: 401 });
  const rows = await listCatalog();
  return Response.json({
    circuits: rows.map(row => row.config),
    landscapes: Object.fromEntries(rows.map(row => [row.circuit, row.landscape])),
  }, { headers: { 'Cache-Control': 'private, max-age=30' } });
}
