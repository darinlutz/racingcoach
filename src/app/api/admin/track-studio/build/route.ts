import { isAdmin } from '@/lib/roles';
import { readJsonLimited } from '@/lib/requestBody';
import { getCurrentUser } from '@/lib/session';
import { runBuildTrack } from '@/lib/virtualCircuit/runBuild';

export const maxDuration = 300;

const fail = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return fail('Not found', 404);
  const body = await readJsonLimited(request, 4_000).catch(() => null) as { key?: unknown } | null;
  const key = typeof body?.key === 'string' ? body.key.trim() : '';
  if (!key) return fail('Missing track');
  try {
    const result = await runBuildTrack(key, user.id);
    return Response.json({
      config: result.config,
      expected: result.config.version,
      landscape: result.landscape,
      sharedFrom: result.sharedFrom,
      downloaded: result.downloaded,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Build failed';
    const conflict = /already has a Virtual Circuit/.test(message);
    return fail(message, conflict ? 409 : 400);
  }
}
