import { NextResponse } from 'next/server';
import { intelAdmin } from '@/lib/broadcastIntel/adminAuth';
import { VOCAB_CSV_COLUMNS } from '@/lib/broadcastIntel/csv';
import { exportVocabulary } from '@/lib/broadcastIntel/store';
import { toCsv } from '@/lib/csvExport';

// Exports the whole Vocabulary Library as JSON (default) or CSV (?format=csv), lists joined with |. Admin role only.
export async function GET(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    const entries = await exportVocabulary();
    const date = new Date().toISOString().slice(0, 10);
    if (new URL(request.url).searchParams.get('format') === 'csv') {
      const rows = entries.map((e) => ({
        ...e,
        eventTypes: e.eventTypes.join('|'),
        evidence: e.evidence.join('|'),
        disciplines: e.disciplines.join('|'),
        phases: e.phases.join('|'),
        lastUsedAt: e.lastUsedAt ? new Date(e.lastUsedAt).toISOString() : '',
      }));
      return new NextResponse(toCsv(rows, VOCAB_CSV_COLUMNS), {
        headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="broadcast-vocabulary-${date}.csv"`, 'Cache-Control': 'private, no-store' },
      });
    }
    return new NextResponse(JSON.stringify({ entries }, null, 1), {
      headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="broadcast-vocabulary-${date}.json"`, 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    console.error('Broadcast vocabulary export error:', error);
    return NextResponse.json({ error: a.t.failedRead }, { status: 500 });
  }
}
