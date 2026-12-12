import { importAds, syncAds } from '@/lib/marketing/ads';
import { AdsError } from '@/lib/marketing/adsReport';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return Response.json({ error: 'Not found' }, { status: 404 });
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return Response.json({ error: 'Expected JSON.' }, { status: 415 });
  }
  try {
    const body = await readJsonLimited(request, 2 * 1024 * 1024);
    if (body?.action === 'sync') return Response.json({ message: await syncAds() });
    if (body?.action === 'import' && typeof body.csv === 'string') return Response.json({ message: await importAds(body.csv) });
    return Response.json({ error: 'Expected sync or import with CSV text.' }, { status: 400 });
  } catch (error) {
    if (error instanceof AdsError) return Response.json({ error: error.message }, { status: 400 });
    if (error instanceof BodyTooLargeError) return Response.json({ error: 'Upload exceeds 2 MiB.' }, { status: 413 });
    if (error instanceof SyntaxError) return Response.json({ error: 'Invalid JSON.' }, { status: 400 });
    return Response.json({ error: 'Could not save Google Ads data.' }, { status: 500 });
  }
}
