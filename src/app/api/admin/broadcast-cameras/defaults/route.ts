import { NextResponse } from 'next/server';
import { parseCameraDefaults } from '@/lib/broadcastCameras/cameraInput';
import { CameraStoreError, readCameraDefaults, resetCameraDefaults, saveCameraDefaults } from '@/lib/broadcastCameras/cameraStore';
import { apiText } from '@/lib/i18n/server';
import { readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// The 3D Camera Manager's global default cameras (docs/broadcast-cameras.md): what every track's cameras inherit
// unless the track has its own. Admin role only; anyone else 404.
//   GET   { defaults, saved, updatedAt, updatedBy, revision }
//   PUT   { action: 'save', expectedRevision, defaults: [4 × { tiltDeg, share, fovDeg }] }
//         { action: 'reset', expectedRevision }   back to the built-in defaults (the Live Racing cameras from before)
// Answers the defaults, or 409 { code: 'conflict' } when someone changed them since, 400 { code: 'invalid' }.

const MAX_BODY = 4_000;

async function admin() {
  const user = await getCurrentUser();
  const t = await apiText(user);
  return { user: user && isAdmin(user.role) ? user : null, t };
}

export async function GET() {
  const { user, t } = await admin();
  if (!user) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  try {
    return NextResponse.json(await readCameraDefaults(), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Broadcast camera defaults read error:', error);
    return NextResponse.json({ code: 'failed' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const { user, t } = await admin();
  if (!user) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  const body = (await readJsonLimited(request, MAX_BODY).catch(() => null)) as Record<string, unknown> | null;
  const expectedRevision = typeof body?.expectedRevision === 'string' ? body.expectedRevision : null;
  if (!body || expectedRevision === null || (body.action !== 'save' && body.action !== 'reset')) {
    return NextResponse.json({ code: 'invalid' }, { status: 400 });
  }
  const defaults = body.action === 'save' ? parseCameraDefaults(body.defaults) : null;
  if (body.action === 'save' && !defaults) return NextResponse.json({ code: 'invalid' }, { status: 400 });
  try {
    const detail = defaults ? await saveCameraDefaults(defaults, user.id, expectedRevision) : await resetCameraDefaults(user.id, expectedRevision);
    return NextResponse.json(detail);
  } catch (error) {
    if (error instanceof CameraStoreError) return NextResponse.json({ code: error.reason }, { status: error.reason === 'conflict' ? 409 : 400 });
    console.error('Broadcast camera defaults save error:', error);
    return NextResponse.json({ code: 'failed' }, { status: 500 });
  }
}
