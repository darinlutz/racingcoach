import { NextResponse } from 'next/server';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { DEFAULT_INTEL_SETTINGS } from '@/lib/broadcastIntel/settings';
import { getIntelSettings, setIntelSettings } from '@/lib/broadcastIntel/store';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';

// Admin > Broadcast Intelligence's settings (src/lib/broadcastIntel/settings.ts): the feature flag, personalities,
// Director controls and repetition controls. Admin role only.
export async function GET() {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    return NextResponse.json({ settings: await getIntelSettings(), defaults: DEFAULT_INTEL_SETTINGS }, { headers: NO_STORE });
  } catch (error) {
    console.error('Broadcast Intelligence settings read error:', error);
    return NextResponse.json({ error: a.t.failedRead }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    const body = await readJsonLimited(request, 64 * 1024);
    if (!body?.settings || typeof body.settings !== 'object') return NextResponse.json({ error: a.t.invalidSettings }, { status: 400 });
    return NextResponse.json({ settings: await setIntelSettings(body.settings, a.user.id) }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    console.error('Broadcast Intelligence settings save error:', error);
    return NextResponse.json({ error: a.t.failedSave }, { status: 500 });
  }
}
