import { NextResponse } from 'next/server';
import { intelAdmin } from '@/lib/broadcastIntel/adminAuth';
import { deletePhrase, MAX_PHRASE, updatePhrase } from '@/lib/reporter/store';
import { isVocabCategory } from '@/lib/reporter/vocabulary';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';

// One phrase of the Trackside Reporter's library: edit it (PATCH { phrase?, category?, enabled? }) or delete it
// (DELETE). Admin role only, 404 otherwise.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  const { id } = await params;
  try {
    const body = await readJsonLimited(request, 4096);
    const patch: { phrase?: string; category?: Parameters<typeof updatePhrase>[1]['category']; enabled?: boolean } = {};
    if (body?.phrase !== undefined) {
      const phrase = typeof body.phrase === 'string' ? body.phrase.trim().replace(/\s+/g, ' ') : '';
      if (!phrase || phrase.length > MAX_PHRASE) return NextResponse.json({ error: a.t.invalidEntry }, { status: 400 });
      patch.phrase = phrase;
    }
    if (body?.category !== undefined) {
      if (!isVocabCategory(body.category)) return NextResponse.json({ error: a.t.invalidEntry }, { status: 400 });
      patch.category = body.category;
    }
    if (body?.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return NextResponse.json({ error: a.t.invalidEntry }, { status: 400 });
      patch.enabled = body.enabled;
    }
    if (Object.keys(patch).length === 0) return NextResponse.json({ error: a.t.invalidEntry }, { status: 400 });
    if (!(await updatePhrase(id, patch))) return NextResponse.json({ error: a.t.notFound }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    console.error('Trackside Reporter phrase update error:', error);
    return NextResponse.json({ error: a.t.failedSave }, { status: 500 });
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  const { id } = await params;
  try {
    if (!(await deletePhrase(id))) return NextResponse.json({ error: a.t.notFound }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Trackside Reporter phrase delete error:', error);
    return NextResponse.json({ error: a.t.failedSave }, { status: 500 });
  }
}
