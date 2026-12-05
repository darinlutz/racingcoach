import { NextResponse } from 'next/server';
import { apiText } from '@/lib/i18n/server';
import { meteredServicesOn } from '@/lib/meteredServices';
import { satelliteAttribution } from '@/lib/mapTiles';
import { tileFetchesToday, tileLimits } from '@/lib/mapTileBudget';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { parseMapServices } from '@/lib/track3d/mapAccess';
import { googleTilesKey } from '@/lib/track3d/mapServices';
import { esriDefaultPer1000, getMapServices, mapUsageReport, setMapServices } from '@/lib/track3d/mapServicesStore';

// Admin > 3D Map Services (docs/track-3d-analysis.md, phase 7): the settings (providers, defaults, what each
// membership level may use, monthly limits, prices and fallback), which providers are configured on this server
// (never a key: only whether one is set), and this month's usage report. Admin role only; anyone else 404.

async function state() {
  const { settings, updatedAt } = await getMapServices();
  return {
    settings,
    updatedAt,
    configured: {
      esri: satelliteAttribution() !== null,
      cesiumIon: Boolean(process.env.CESIUM_ION_TOKEN?.trim()),
      google: googleTilesKey() !== null,
      meteredServices: await meteredServicesOn(),
    },
    // Measured on this server since it started (the imagery proxy's provider fetches today, every map on the site)
    measured: { esriFetchesToday: tileFetchesToday(), esriDailyLimit: tileLimits().total },
    esriDefaultPer1000: esriDefaultPer1000(),
    report: await mapUsageReport(settings),
  };
}

export async function GET() {
  const user = await getCurrentUser();
  const t = await apiText(user);
  if (!user || !isAdmin(user.role)) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  try {
    return NextResponse.json(await state(), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('3D Map Services read error:', error);
    return NextResponse.json({ error: t.failedMapSettings }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const user = await getCurrentUser();
  const t = await apiText(user);
  if (!user || !isAdmin(user.role)) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  try {
    const body = await readJsonLimited(request, 16 * 1024);
    const raw = body?.settings;
    if (!raw || typeof raw !== 'object') return NextResponse.json({ error: t.invalidMapServices }, { status: 400 });
    // Anything out of range would quietly become its default; refuse it instead so the Admin sees what was wrong
    const parsed = parseMapServices(raw);
    if (!sameNumbers(raw, parsed)) {
      return NextResponse.json({ error: t.invalidMapServices }, { status: 400 });
    }
    await setMapServices(parsed, user.id);
    return NextResponse.json(await state());
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: t.invalidMapServices }, { status: 413 });
    console.error('3D Map Services save error:', error);
    return NextResponse.json({ error: t.failedMapServices }, { status: 500 });
  }
}

// Every limit and price the Admin sent survived parsing unchanged (an out-of-range value would have been replaced)
function sameNumbers(raw: Record<string, unknown>, parsed: ReturnType<typeof parseMapServices>): boolean {
  for (const group of ['limits', 'prices'] as const) {
    const sent = (raw[group] ?? {}) as Record<string, unknown>;
    const kept = parsed[group] as Record<string, number | null>;
    for (const [key, value] of Object.entries(sent)) if (key in kept && value !== kept[key]) return false;
  }
  return true;
}
