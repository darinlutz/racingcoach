import { carModelStore, CAR_MODEL_CONTENT_TYPE } from '@/lib/carModels/carModelStorage';
import { query } from '@/lib/db';
import { liveCondition } from '@/lib/carEnhancement/store';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { getTvSession } from '@/lib/tvAuth';

type Params = { params: Promise<{ id: string; name: string }> };
const NAME = /^(?:(?:original|enhanced)-[\w-]{1,60}\.png|(?:ultra|high|medium|low|minimal)\.glb)$/;

// Enhanced car files (Car Enhancement Studio). Signed-in users and paired TVs get the currently
// published revision of an active, approved source. Only a signed-in Admin can preview drafts.
export async function GET(request: Request, { params }: Params) {
  const signedIn = await getCurrentUser();
  const user = signedIn ?? (await getTvSession())?.user ?? null;
  const { id: raw, name: encoded } = await params;
  const name = decodeURIComponent(encoded);
  const hash = new URL(request.url).searchParams.get('v') ?? '';
  const notFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  if (!user || !/^\d{1,9}$/.test(raw) || !NAME.test(name) || !/^[a-f0-9]{64}$/.test(hash)) return notFound();
  const store = carModelStore();
  if (!store) return notFound();
  try {
    const [file] = await query<{ storage_key: string; sha256: string; bytes: number; live: boolean }>(
      `SELECT a.storage_key, a.sha256, a.bytes, (${liveCondition}) AS live
       FROM racingcoach."CarEnhancementArtifacts" a
       JOIN racingcoach."CarEnhancements" r ON r.id=a.revision
       JOIN racingcoach."CarModelAssets" m ON m.id=r.model_id
       WHERE a.revision=$1 AND a.name=$2 AND a.sha256=$3`,
      [Number(raw), name, hash]
    );
    if (!file || (!file.live && !(signedIn && isAdmin(signedIn.role)))) return notFound();
    const etag = `"${file.sha256}"`;
    if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
    const { body } = await store.stream(file.storage_key);
    return new Response(body as BodyInit, {
      headers: {
        'Content-Type': name.endsWith('.png') ? 'image/png' : CAR_MODEL_CONTENT_TYPE,
        'Content-Length': String(file.bytes),
        'Cache-Control': file.live ? 'private, max-age=31536000, immutable' : 'private, no-store',
        ETag: etag,
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'inline',
      },
    });
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 404 || (error as { code?: string }).code === 'ENOENT') return notFound();
    console.error('Enhanced car file error:', error);
    return new Response(null, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
