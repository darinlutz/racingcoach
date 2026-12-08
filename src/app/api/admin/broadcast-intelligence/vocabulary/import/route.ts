import { NextResponse } from 'next/server';
import { intelAdmin } from '@/lib/broadcastIntel/adminAuth';
import { parseCsv } from '@/lib/broadcastIntel/csv';
import { importEntries } from '@/lib/broadcastIntel/store';
import { BodyTooLargeError, readTextLimited } from '@/lib/requestBody';

// Imports Vocabulary Library entries: a JSON array of entries (or { entries }), or CSV with a header row
// (Content-Type text/csv), up to 2 MB and 5000 entries; entries are written by id, replacing those with the same id.
// Admin role only.
export async function POST(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    const text = await readTextLimited(request, 2 * 1024 * 1024);
    let rows: unknown[];
    if ((request.headers.get('content-type') ?? '').includes('csv')) rows = parseCsv(text);
    else {
      const json = JSON.parse(text);
      rows = Array.isArray(json) ? json : Array.isArray(json?.entries) ? json.entries : [];
    }
    if (rows.length === 0) return NextResponse.json({ error: a.t.emptyImport }, { status: 400 });
    return NextResponse.json(await importEntries(rows));
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    if (error instanceof SyntaxError) return NextResponse.json({ error: a.t.invalidImport }, { status: 400 });
    console.error('Broadcast vocabulary import error:', error);
    return NextResponse.json({ error: a.t.failedSave }, { status: 500 });
  }
}
