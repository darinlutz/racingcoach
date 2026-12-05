import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiText } from '@/lib/i18n/server';
import { readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import {
  calibrationInputSchema,
  changeTrackMapState,
  readTrackMap,
  saveTrackMap,
  TRACK_MAP_SIMULATORS,
  TrackMapConflictError,
  TrackMapInvalidError,
} from '@/lib/track3d/trackMapStore';

// One track's map configuration for a simulator (docs/track-3d-analysis.md, Track Map Manager). Admin role only;
// anyone else 404.
//   GET ?simulator=   { track (with its outline), config, status, problems, worldAligned, laps }
//   PUT { simulator, expectedRevision, action: 'save', calibration }   saves it (a new configuration with
//       expectedRevision null); action 'verify' | 'unverify' | 'enable' | 'disable' changes its state. Answers the
//       detail, or 409 { code: 'conflict' } when someone saved since, 422 { code, problems } when it can't be done.
// Every error figure is worked out on the server from the saved points (trackMapStore.ts).

// 40 control points and the settings
const MAX_BODY = 32_000;

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save'), simulator: z.string(), expectedRevision: z.number().int().nullable(), calibration: calibrationInputSchema }),
  z.object({ action: z.enum(['verify', 'unverify', 'enable', 'disable']), simulator: z.string(), expectedRevision: z.number().int() }),
]);

async function admin() {
  const user = await getCurrentUser();
  const t = await apiText(user);
  return { user: user && isAdmin(user.role) ? user : null, t };
}

const trackIdOf = (raw: string) => (/^\d{1,9}$/.test(raw) ? Number(raw) : null);

export async function GET(request: Request, { params }: { params: Promise<{ trackId: string }> }) {
  const { user, t } = await admin();
  if (!user) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  const trackId = trackIdOf((await params).trackId);
  const simulator = new URL(request.url).searchParams.get('simulator') ?? 'iracing';
  if (trackId === null || !TRACK_MAP_SIMULATORS.includes(simulator)) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  try {
    const detail = await readTrackMap(trackId, simulator);
    if (!detail) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
    return NextResponse.json(detail, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Track map read error:', error);
    return NextResponse.json({ error: t.failedMapSettings }, { status: 500 });
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ trackId: string }> }) {
  const { user, t } = await admin();
  if (!user) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  const trackId = trackIdOf((await params).trackId);
  if (trackId === null) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  const parsed = bodySchema.safeParse(await readJsonLimited(request, MAX_BODY).catch(() => null));
  if (!parsed.success || !TRACK_MAP_SIMULATORS.includes(parsed.data.simulator)) {
    return NextResponse.json({ code: 'invalid' }, { status: 400 });
  }
  const body = parsed.data;
  try {
    const detail =
      body.action === 'save'
        ? await saveTrackMap(trackId, body.simulator, body.calibration, body.expectedRevision, user.id)
        : await changeTrackMapState(trackId, body.simulator, body.action, body.expectedRevision, user.id);
    return NextResponse.json(detail);
  } catch (error) {
    if (error instanceof TrackMapConflictError) return NextResponse.json({ code: 'conflict' }, { status: 409 });
    if (error instanceof TrackMapInvalidError) {
      return NextResponse.json({ code: error.reason, problems: error.problems }, { status: error.reason === 'noTrack' ? 404 : 422 });
    }
    console.error('Track map save error:', error);
    return NextResponse.json({ error: t.failedMapSettings }, { status: 500 });
  }
}
