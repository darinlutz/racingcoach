import { NextResponse } from 'next/server';
import { apiText } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { listTrackMaps, TRACK_MAP_SIMULATORS } from '@/lib/track3d/trackMapStore';

// The Track Map Manager's track list (docs/track-3d-analysis.md): every Track Data track with an outline or a
// configuration, each simulator's status, and the simulators offered. Admin role only; anyone else 404.
export async function GET() {
  const user = await getCurrentUser();
  const t = await apiText(user);
  if (!user || !isAdmin(user.role)) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  try {
    return NextResponse.json({ tracks: await listTrackMaps(), simulators: TRACK_MAP_SIMULATORS }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Track map list error:', error);
    return NextResponse.json({ error: t.failedMapSettings }, { status: 500 });
  }
}
