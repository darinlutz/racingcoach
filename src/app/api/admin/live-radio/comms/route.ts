import { NextResponse } from 'next/server';
import { DEFAULT_COMMS_SETTINGS } from '@/lib/liveRadio/comms';
import { getCommsSettings, setCommsSettings } from '@/lib/liveRadio/commsStore';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// Admin > Live Radio > Communication Intelligence (docs/live-radio.md): the decision engine's settings (GET), and a
// save (PUT { settings }), checked by parseCommsSettings so anything out of range takes its default. Admin role only;
// anyone else gets a 404, so the route's existence isn't advertised.

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    return NextResponse.json({ settings: await getCommsSettings(), defaults: DEFAULT_COMMS_SETTINGS }, { headers: NO_STORE });
  } catch (error) {
    console.error('Live Radio communication settings read error:', error);
    return NextResponse.json({ error: 'Failed to read the settings' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
    if (!body || typeof body.settings !== 'object' || body.settings === null) return NextResponse.json({ error: 'Expected { settings }' }, { status: 400 });
    return NextResponse.json({ settings: await setCommsSettings(body.settings, user.id) }, { headers: NO_STORE });
  } catch (error) {
    console.error('Live Radio communication settings save error:', error);
    return NextResponse.json({ error: 'Failed to save the settings' }, { status: 500 });
  }
}
