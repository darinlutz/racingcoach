import { NextResponse } from 'next/server';
import { AI_MODELS } from '@/lib/aiModelList';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { CATEGORY_THRESHOLDS, DEFAULT_REPORTER_SETTINGS, REPORT_TRIGGERS } from '@/lib/reporter/settings';
import { getReporterSettings, setReporterSettings } from '@/lib/reporter/store';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';

// Admin > Broadcast Intelligence > Trackside Reporter's settings (src/lib/reporter/settings.ts): who hears it, its
// personality, AI configuration and each category's switches, with the triggers and what each can detect. Admin role
// only, 404 otherwise.
export async function GET() {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    return NextResponse.json(
      { settings: await getReporterSettings(), defaults: DEFAULT_REPORTER_SETTINGS, thresholds: CATEGORY_THRESHOLDS, triggers: REPORT_TRIGGERS, models: AI_MODELS },
      { headers: NO_STORE }
    );
  } catch (error) {
    console.error('Trackside Reporter settings read error:', error);
    return NextResponse.json({ error: a.t.failedRead }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    const body = await readJsonLimited(request, 64 * 1024);
    if (!body?.settings || typeof body.settings !== 'object') return NextResponse.json({ error: a.t.invalidSettings }, { status: 400 });
    return NextResponse.json({ settings: await setReporterSettings(body.settings, a.user.id) }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    console.error('Trackside Reporter settings save error:', error);
    return NextResponse.json({ error: a.t.failedSave }, { status: 500 });
  }
}
