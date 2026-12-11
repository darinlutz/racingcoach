import { NextResponse } from 'next/server';
import { parseCameraNumber, parseCustomCamera } from '@/lib/broadcastCameras/cameraInput';
import { CameraStoreError, readTrackCameras, resetTrackCameras, saveTrackCameras } from '@/lib/broadcastCameras/cameraStore';
import type { CameraNumber, CustomCamera } from '@/lib/broadcastCameras/cameraRules';
import { apiText } from '@/lib/i18n/server';
import { readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// One track's broadcast cameras (docs/broadcast-cameras.md, 3D Camera Manager). Admin role only; anyone else 404.
//   GET   { track (outline, altitudes, focus areas), custom: [4 × camera | null], meta, revision }
//   PUT   { action: 'save', expectedRevision, cameras: [{ number: 1-4, camera: { lat, lon, altitudeM, headingDeg,
//         tiltDeg, fovDeg } }] }   saves one or all four as the track's own, together
//         { action: 'reset', expectedRevision, cameras: [1-4, ...] }   takes them away, so they inherit the defaults
// Answers the track's cameras, or 409 { code: 'conflict' } when someone saved since, 422 { code: 'invalid',
// problems } when a camera can't be saved for this track, 404 when the track has no exact outline.

const MAX_BODY = 8_000;

async function admin() {
  const user = await getCurrentUser();
  const t = await apiText(user);
  return { user: user && isAdmin(user.role) ? user : null, t };
}

const trackIdOf = (raw: string) => (/^\d{1,9}$/.test(raw) ? Number(raw) : null);

export async function GET(_request: Request, { params }: { params: Promise<{ trackId: string }> }) {
  const { user, t } = await admin();
  const trackId = trackIdOf((await params).trackId);
  if (!user || trackId === null) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  try {
    const detail = await readTrackCameras(trackId);
    if (!detail) return NextResponse.json({ code: 'noTrack' }, { status: 404 });
    return NextResponse.json(detail, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Broadcast camera read error:', error);
    return NextResponse.json({ code: 'failed' }, { status: 500 });
  }
}

type Body = { action: 'save'; expectedRevision: string; cameras: { number: CameraNumber; camera: CustomCamera }[] } | { action: 'reset'; expectedRevision: string; cameras: CameraNumber[] };

function parseBody(raw: unknown): Body | null {
  const body = raw as Record<string, unknown> | null;
  if (!body || typeof body.expectedRevision !== 'string' || !Array.isArray(body.cameras) || body.cameras.length < 1 || body.cameras.length > 4) return null;
  if (body.action === 'save') {
    const cameras = body.cameras.map((c) => {
      const entry = c as Record<string, unknown> | null;
      const number = parseCameraNumber(entry?.number);
      const camera = parseCustomCamera(entry?.camera);
      return number && camera ? { number, camera } : null;
    });
    if (cameras.some((c) => c === null)) return null;
    return { action: 'save', expectedRevision: body.expectedRevision, cameras: cameras as { number: CameraNumber; camera: CustomCamera }[] };
  }
  if (body.action === 'reset') {
    const numbers = body.cameras.map(parseCameraNumber);
    if (numbers.some((n) => n === null)) return null;
    return { action: 'reset', expectedRevision: body.expectedRevision, cameras: numbers as CameraNumber[] };
  }
  return null;
}

export async function PUT(request: Request, { params }: { params: Promise<{ trackId: string }> }) {
  const { user, t } = await admin();
  const trackId = trackIdOf((await params).trackId);
  if (!user || trackId === null) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  const body = parseBody(await readJsonLimited(request, MAX_BODY).catch(() => null));
  if (!body) return NextResponse.json({ code: 'invalid' }, { status: 400 });
  try {
    const detail =
      body.action === 'save'
        ? await saveTrackCameras(trackId, body.cameras, user.id, body.expectedRevision)
        : await resetTrackCameras(trackId, body.cameras, user.id, body.expectedRevision);
    return NextResponse.json(detail);
  } catch (error) {
    if (error instanceof CameraStoreError) {
      const status = error.reason === 'conflict' ? 409 : error.reason === 'noTrack' || error.reason === 'notEligible' ? 404 : 422;
      return NextResponse.json({ code: error.reason, problems: error.problems }, { status });
    }
    console.error('Broadcast camera save error:', error);
    return NextResponse.json({ code: 'failed' }, { status: 500 });
  }
}
