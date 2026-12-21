import { roadAtlantaLandscape } from '@/lib/agentPlatform/landscapeDraft';
import { getCurrentUser } from '@/lib/session';
import { isAdmin } from '@/lib/roles';
import { readJsonLimited } from '@/lib/requestBody';
import { readMapTrack } from '@/lib/liveMapTrack';
import { ensureCatalog } from '@/lib/virtualCircuit/catalog';
import { circuitById } from '@/lib/virtualCircuit/registry';
import { checkStudioBuild, studioConfig } from '@/lib/virtualCircuit/studio';
import { readMeasuredPit } from '@/lib/virtualCircuit/measuredPitStore';
import { appendVersion, readVersion, studioHistory } from '@/lib/virtualCircuit/studioStore';

const fail = (error: string, status = 400) => Response.json({ error }, { status });

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return fail('Not found', 404);
  await ensureCatalog();
  const params = new URL(request.url).searchParams;
  const base = circuitById(params.get('id'));
  if (!base) return fail('Unknown circuit');
  const revision = Number(params.get('revision'));
  if (!Number.isSafeInteger(revision) || revision < 0 || revision > 2147483647) return fail('Invalid revision');
  const config = await readVersion(base.id, false, revision || undefined);
  const history = await studioHistory(base.id);
  const measuredPit = await readMeasuredPit(base.trackKeys[0]);
  return Response.json({
    config: config ?? base, history, measuredPit,
    expected: revision ? history[0]?.revision ?? 0 : config?.version ?? 0,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PUT(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return fail('Not found', 404);
  await ensureCatalog();
  const body = await readJsonLimited(request, 100_000).catch(() => null) as Record<string, unknown> | null;
  const base = circuitById(typeof body?.id === 'string' ? body.id : null);
  const expected = body?.expected;
  if (!base || !body || typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0) return fail('Invalid request');
  const current = await readVersion(base.id);
  const conflict = () => fail('Another admin saved changes. Reload before editing.', 409);
  if ((current?.version ?? 0) !== expected) return conflict();
  const publish = body.action === 'publish';
  if (publish && current?.status !== 'validated') return fail('Validate a saved version first');
  if (!publish && body.action !== 'save' && body.action !== 'validate') return fail('Unknown action');
  const config = studioConfig(base, publish ? current : body.config);
  if (!config) return fail('Invalid layout. Check ranges, unique IDs and profile spacing (at least 0.5% of a lap).');
  if (body.action !== 'save') {
    const track = await readMapTrack(user, base.trackKeys[0], null);
    if (track?.outline?.kind !== 'latlon' || track.approximate) return fail('An exact track outline is required');
    const landscape = base.id === 'road-atlanta-full' ? await roadAtlantaLandscape().catch(() => null) : null;
    if (base.id === 'road-atlanta-full' && !landscape) return fail('Road Atlanta landscape is unavailable.', 503);
    const problem = checkStudioBuild(config, { ...track.outline, landscape });
    if (problem) return fail(problem);
    config.status = publish ? 'published' : 'validated';
  }
  const saved = await appendVersion(config, expected, user.id);
  if (!saved) return conflict();
  return Response.json({ config: saved, expected: saved.version, history: await studioHistory(base.id) });
}
