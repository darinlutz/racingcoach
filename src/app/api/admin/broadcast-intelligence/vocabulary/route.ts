import { NextResponse } from 'next/server';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { saveEntry, searchVocabulary, validateEntry } from '@/lib/broadcastIntel/store';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';

// Admin > Broadcast Intelligence > Vocabulary Library: search and filter (GET), add or edit an entry (POST, by id).
// Admin role only.
export async function GET(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  const p = new URL(request.url).searchParams;
  const n = (k: string) => (p.get(k) ? Number(p.get(k)) : undefined);
  try {
    const result = await searchVocabulary({
      search: p.get('q')?.slice(0, 100) || undefined,
      language: p.get('language') || undefined,
      category: p.get('category') || undefined,
      role: p.get('role') || undefined,
      discipline: p.get('discipline') || undefined,
      intensity: n('intensity'),
      enabled: p.get('enabled') === 'true' ? true : p.get('enabled') === 'false' ? false : undefined,
      page: n('page'),
      pageSize: n('pageSize'),
    });
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    console.error('Broadcast vocabulary search error:', error);
    return NextResponse.json({ error: a.t.failedRead }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    const body = await readJsonLimited(request, 16 * 1024);
    const v = validateEntry(body?.entry, 'admin');
    if ('error' in v) return NextResponse.json({ error: a.t.invalidEntry, field: v.error }, { status: 400 });
    await saveEntry(v.entry);
    return NextResponse.json({ entry: v.entry });
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    console.error('Broadcast vocabulary save error:', error);
    return NextResponse.json({ error: a.t.failedSave }, { status: 500 });
  }
}
