import { NextResponse } from 'next/server';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { addPhrases, searchReporterVocabulary, validatePhrase } from '@/lib/reporter/store';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';

// The Trackside Reporter's vocabulary library: search it (GET ?q=&category=&enabled=), or add phrases (POST
// { phrases: [{ category, phrase, enabled? }], source?: 'admin' | 'import' | 'generated' }, at most 500, refusing the
// whole list when any is invalid). Admin role only, 404 otherwise.
export async function GET(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    const p = new URL(request.url).searchParams;
    const enabled = p.get('enabled');
    const phrases = await searchReporterVocabulary({
      search: p.get('q') ?? undefined,
      category: p.get('category') ?? undefined,
      enabled: enabled === 'true' ? true : enabled === 'false' ? false : undefined,
    });
    return NextResponse.json({ phrases }, { headers: NO_STORE });
  } catch (error) {
    console.error('Trackside Reporter vocabulary read error:', error);
    return NextResponse.json({ error: a.t.failedRead }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    const body = await readJsonLimited(request, 256 * 1024);
    const raw = Array.isArray(body?.phrases) ? body.phrases : null;
    if (!raw || raw.length === 0) return NextResponse.json({ error: a.t.emptyImport }, { status: 400 });
    if (raw.length > 500) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    const list = raw.map(validatePhrase);
    if (list.some((p: unknown) => p === null)) return NextResponse.json({ error: a.t.invalidEntry }, { status: 400 });
    const source = body.source === 'import' || body.source === 'generated' ? body.source : 'admin';
    const added = await addPhrases(list as NonNullable<ReturnType<typeof validatePhrase>>[], source);
    return NextResponse.json({ added, skipped: list.length - added }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    console.error('Trackside Reporter vocabulary add error:', error);
    return NextResponse.json({ error: a.t.failedSave }, { status: 500 });
  }
}
