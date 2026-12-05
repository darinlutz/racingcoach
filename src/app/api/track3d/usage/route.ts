import { NextResponse } from 'next/server';
import { ABUSE_LIMITS, limitReached, recordAttempt } from '@/lib/abuseGuards';
import { apiText } from '@/lib/i18n/server';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';
import { getCurrentUser } from '@/lib/session';
import { MAP_FEATURES, type MapFeature } from '@/lib/track3d/mapAccess';
import { mapFeaturesOf, track3dConfig } from '@/lib/track3d/mapServices';
import { recordMapError, startMapSession, updateMapSession } from '@/lib/track3d/mapServicesStore';

// 3D Map Services' usage (docs/track-3d-analysis.md, phase 7): 3D Track Analysis reports each map session as it opens
// (start), once a minute while it's open (beat), when it closes (end), and each provider error. Only for those who
// may use it (404 otherwise). A start is checked against the viewer's monthly session limit and, for photorealistic
// tiles, against every safeguard again, so a page that loaded its settings earlier can't open past a limit. Tile counts
// are the browser's own running totals, stored as reported (never as what a provider billed), each capped.
const MODES = ['satellite2d', 'satellite3d', 'photoreal', 'engineering'] as const;
const PROVIDERS = ['esri', 'cesiumIon', 'google'] as const;
const GRAPHICS = ['auto', 'low', 'medium', 'high', 'ultra'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TILES = 1_000_000;

const pick = <T extends string>(v: unknown, options: readonly T[]): T | null => (options.includes(v as T) ? (v as T) : null);
const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), MAX_TILES) : 0);
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

export async function POST(request: Request) {
  const user = await getCurrentUser();
  const t = await apiText(user);
  const features: MapFeature[] = user ? await mapFeaturesOf(user) : [];
  if (!user || features.length === 0) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  const key = `map-usage:${user.id}`;
  if (limitReached(key, ABUSE_LIMITS.mapUsageReportsPerUser)) return NextResponse.json({ error: t.tooManyMapReports }, { status: 429 });
  recordAttempt(key);
  try {
    const body = await readJsonLimited(request, 4 * 1024);
    const action = pick(body?.action, ['start', 'beat', 'end', 'error'] as const);
    const sessionId = typeof body?.sessionId === 'string' && UUID.test(body.sessionId) ? body.sessionId : null;
    const mode = pick(body?.mode, MODES);
    if (!action || !mode || (action !== 'error' && !sessionId)) return NextResponse.json({ error: t.invalidMapUsage }, { status: 400 });
    if (!features.includes(mode as MapFeature) && MAP_FEATURES.includes(mode as MapFeature)) {
      return NextResponse.json({ error: t.adminOnly }, { status: 403 });
    }
    const fallbackTo = pick(body?.fallbackTo, MODES);

    if (action === 'error') {
      const provider = pick(body?.provider, PROVIDERS);
      if (!provider) return NextResponse.json({ error: t.invalidMapUsage }, { status: 400 });
      await recordMapError({ sessionId, user, mode, provider, message: text(body?.message, 300) ?? '', fallbackTo });
      return NextResponse.json({ ok: true });
    }

    const photoreal = body?.photoreal === true;
    if (action === 'start') {
      const config = await track3dConfig(user);
      if (config.sessionBlocked) return NextResponse.json({ ok: false, blocked: config.sessionBlocked });
      if (photoreal && config.photoreal.blocked) return NextResponse.json({ ok: false, blocked: config.photoreal.blocked });
      await startMapSession({
        sessionId: sessionId!,
        user,
        mode,
        trackKey: text(body?.trackKey, 200),
        simulator: text(body?.simulator, 20),
        graphics: pick(body?.graphics, GRAPHICS),
        photoreal,
      });
      return NextResponse.json({ ok: true, blocked: null });
    }

    const tiles = body?.tiles ?? {};
    const ok = await updateMapSession({
      sessionId: sessionId!,
      userId: user.id,
      mode,
      graphics: pick(body?.graphics, GRAPHICS),
      photoreal,
      tiles: { imagery: count(tiles.imagery), terrain: count(tiles.terrain), photoreal: count(tiles.photoreal) },
      fallbackTo,
      ended: action === 'end',
    });
    return NextResponse.json({ ok });
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: t.invalidMapUsage }, { status: 413 });
    console.error('3D map usage error:', error);
    return NextResponse.json({ error: t.failedMapSettings }, { status: 500 });
  }
}
