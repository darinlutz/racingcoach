import { NextResponse } from 'next/server';
import { isAiModel } from '@/lib/aiModelList';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { runLab } from '@/lib/broadcastIntel/lab';
import { SCENARIOS, type Scenario } from '@/lib/broadcastIntel/simulation';
import { recentQualityRuns } from '@/lib/broadcastIntel/store';
import { isLanguage } from '@/lib/i18n/languages';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';

// Admin > Broadcast Intelligence > Broadcast Testing Lab: runs a simulated scenario through the existing Race
// Broadcast and the engine side by side (POST), and lists recent runs' scores (GET). Admin role only; one run at a
// time per server, as each makes real model calls.

const g = globalThis as unknown as { broadcastLabBusy?: boolean };

export async function GET() {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    return NextResponse.json({ scenarios: SCENARIOS, runs: await recentQualityRuns(40) }, { headers: NO_STORE });
  } catch (error) {
    console.error('Broadcast Testing Lab read error:', error);
    return NextResponse.json({ error: a.t.failedRead }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  if (g.broadcastLabBusy) return NextResponse.json({ error: a.t.labBusy }, { status: 409 });
  try {
    const b = await readJsonLimited(request, 64 * 1024);
    const scenario = b?.scenario as Scenario;
    if (!SCENARIOS.includes(scenario) || !isLanguage(b?.language)) return NextResponse.json({ error: a.t.invalidLab }, { status: 400 });
    const speakers = (['lead', 'color'] as const).filter((s) => (Array.isArray(b.speakers) ? b.speakers.includes(s) : true));
    g.broadcastLabBusy = true;
    try {
      const result = await runLab({
        scenario,
        language: b.language,
        spanishAccent: b.spanishAccent === 'spain' ? 'spain' : 'latinAmerica',
        model: isAiModel(b.model) ? b.model : undefined,
        maxIntensity: [1, 2, 3, 4, 5].includes(b.maxIntensity) ? b.maxIntensity : 5,
        speakers: speakers.length ? speakers : ['lead', 'color'],
        maxAiCalls: Math.min(Math.max(Number(b.maxAiCalls) || 6, 0), 12),
        audio: b.audio === true,
        judge: b.judge === true,
        settings: b.settings && typeof b.settings === 'object' ? b.settings : undefined,
      });
      return NextResponse.json(result, { headers: NO_STORE });
    } finally {
      g.broadcastLabBusy = false;
    }
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    console.error('Broadcast Testing Lab error:', error);
    return NextResponse.json({ error: a.t.labFailed }, { status: 500 });
  }
}
