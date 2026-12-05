import { NextResponse } from 'next/server';
import { apiText } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { preciseLinesAllowed } from '@/lib/track3d/calibration';
import { mapFeaturesOf, track3dConfig } from '@/lib/track3d/mapServices';
import { TRACK_MAP_SIMULATORS, trackMapForLaps } from '@/lib/track3d/trackMapStore';

// What Lap Compare's 3D Track Analysis may load (src/lib/track3d/mapServices.ts): the imagery proxy's availability and
// credit line, and the restricted Cesium ion terrain token when one is set. With ?trackKey= (and ?simulator=, iRacing
// by default) also the track's map configuration (the Track Map Manager's: its display calibration, default camera
// and providers, trackMapStore.ts) and whether this viewer gets the laps' precise lines (preciseLinesAllowed: Admins,
// or a verified and enabled configuration) or the labelled approximate ones. Also what the viewer's level may use
// (3D Map Services' features), the Google key only when Photorealistic 3D is allowed right now, and why not. Only for
// those with a map mode (mapFeaturesOf: Admins, or a level the Admin page opened it to); 404 for anyone else.
export async function GET(request: Request) {
  const user = await getCurrentUser();
  const t = await apiText(user);
  if (!user || (await mapFeaturesOf(user)).length === 0) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  try {
    const params = new URL(request.url).searchParams;
    const trackKey = params.get('trackKey')?.trim().slice(0, 200) || null;
    const simulatorParam = params.get('simulator') ?? 'iracing';
    const simulator = TRACK_MAP_SIMULATORS.includes(simulatorParam) ? simulatorParam : 'iracing';
    const [services, map] = await Promise.all([track3dConfig(user), trackKey ? trackMapForLaps(trackKey, simulator) : null]);
    const c = map?.config;
    const trackMap = c
      ? {
          simulator: c.simulator,
          status: map.status,
          transform: c.transform,
          camera: c.camera,
          imagery: c.imagery,
          terrain: c.terrain,
          rmsM: c.rmsM,
          maxM: c.maxM,
          calibrationVersion: c.calibrationVersion,
          isVerified: c.isVerified,
          isEnabled: c.isEnabled,
        }
      : null;
    return NextResponse.json(
      { ...services, trackMap, precise: preciseLinesAllowed(c ?? null, isAdmin(user.role)) },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    console.error('3D Track Analysis config error:', error);
    return NextResponse.json({ error: t.failedMapSettings }, { status: 500 });
  }
}
