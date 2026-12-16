import { NextResponse } from 'next/server';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { readReporterLog } from '@/lib/reporter/log';
import { loadReporterVocabulary, recentOffers } from '@/lib/reporter/store';
import { repeatedPhrases } from '@/lib/reporter/vocabulary';

// The Trackside Reporter's activity log (this server's memory, src/lib/reporter/log.ts), the phrases offered most often
// lately and the ones offered in the last hour. Admin role only, 404 otherwise.
export async function GET() {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    const log = readReporterLog(200);
    const offered = log.flatMap((e) => (e.phrases ?? []).map((phrase) => ({ phrase })));
    const vocabulary = await loadReporterVocabulary();
    const byId = new Map(vocabulary.map((p) => [p.id, p.phrase]));
    const hourAgo = Date.now() - 3_600_000;
    const recent = [...recentOffers().entries()]
      .filter(([, at]) => at >= hourAgo)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 40)
      .map(([id, at]) => ({ phrase: byId.get(id) ?? id, at: new Date(at).toISOString() }));
    return NextResponse.json({ log, repeated: repeatedPhrases(offered, 3).slice(0, 30), recent }, { headers: NO_STORE });
  } catch (error) {
    console.error('Trackside Reporter log read error:', error);
    return NextResponse.json({ error: a.t.failedRead }, { status: 500 });
  }
}
