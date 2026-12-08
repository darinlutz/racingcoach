import { NextResponse } from 'next/server';
import { intelAdmin } from '@/lib/broadcastIntel/adminAuth';
import { deleteEntry, setEntryEnabled } from '@/lib/broadcastIntel/store';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';

// One Vocabulary Library entry: enable or disable it (PATCH { enabled }), or delete it (DELETE). Admin role only.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  const { id } = await params;
  try {
    const body = await readJsonLimited(request, 1024);
    if (typeof body?.enabled !== 'boolean') return NextResponse.json({ error: a.t.invalidEntry }, { status: 400 });
    if (!(await setEntryEnabled(id, body.enabled))) return NextResponse.json({ error: a.t.notFound }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    console.error('Broadcast vocabulary update error:', error);
    return NextResponse.json({ error: a.t.failedSave }, { status: 500 });
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  const { id } = await params;
  try {
    if (!(await deleteEntry(id))) return NextResponse.json({ error: a.t.notFound }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Broadcast vocabulary delete error:', error);
    return NextResponse.json({ error: a.t.failedSave }, { status: 500 });
  }
}
