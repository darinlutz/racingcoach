import { NextResponse } from 'next/server';
import { AI_MODELS, isAiModel } from '@/lib/aiModelList';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { isLanguage } from '@/lib/i18n/languages';
import { REPORTER_SCENARIOS, runReporterLab } from '@/lib/reporter/lab';
import { scenarioById } from '@/lib/reporter/scenarios';
import { parseReporterSettings } from '@/lib/reporter/settings';
import { getReporterSettings } from '@/lib/reporter/store';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';

// The Trackside Reporter Testing Lab: lists the sample scenarios (GET) and writes one with the reporter (POST
// { scenario, language, spanishAccent?, model?, audio?, settings? }: unsaved settings to try), voiced in the Admin's own
// announcer voices when audio is asked for. Admin role only, 404 otherwise; one run at a time per server.

const g = globalThis as unknown as { reporterLabBusy?: boolean };

export async function GET() {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  return NextResponse.json({ scenarios: REPORTER_SCENARIOS }, { headers: NO_STORE });
}

export async function POST(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  if (g.reporterLabBusy) return NextResponse.json({ error: a.t.labBusy }, { status: 409 });
  try {
    const b = await readJsonLimited(request, 64 * 1024);
    const scenario = typeof b?.scenario === 'string' ? scenarioById(b.scenario) : undefined;
    if (!scenario || !isLanguage(b?.language)) return NextResponse.json({ error: a.t.invalidLab }, { status: 400 });
    const settings = b.settings && typeof b.settings === 'object' ? parseReporterSettings(b.settings, AI_MODELS) : await getReporterSettings();
    g.reporterLabBusy = true;
    try {
      const result = await runReporterLab({
        scenario,
        settings,
        language: b.language,
        spanishAccent: b.spanishAccent === 'spain' ? 'spain' : 'latinAmerica',
        userId: a.user.id,
        model: isAiModel(b.model) ? b.model : undefined,
        audio: b.audio === true,
      });
      return NextResponse.json(result, { headers: NO_STORE });
    } finally {
      g.reporterLabBusy = false;
    }
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    console.error('Trackside Reporter lab error:', error);
    return NextResponse.json({ error: a.t.labFailed }, { status: 500 });
  }
}
