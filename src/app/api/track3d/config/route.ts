import { NextResponse } from 'next/server';
import { apiText } from '@/lib/i18n/server';
import { canUseTrack3dAnalysis } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { track3dConfig } from '@/lib/track3d/mapServices';

// What Lap Compare's 3D Track Analysis may load (src/lib/track3d/mapServices.ts): the imagery proxy's availability and
// credit line, and the restricted Cesium ion terrain token when one is set. Only for those 3D Track Analysis is
// turned on for (canUseTrack3dAnalysis, Admins while it's built); 404 for anyone else.
export async function GET() {
  const user = await getCurrentUser();
  const t = await apiText(user);
  if (!canUseTrack3dAnalysis(user)) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  try {
    return NextResponse.json(await track3dConfig(), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('3D Track Analysis config error:', error);
    return NextResponse.json({ error: t.failedMapSettings }, { status: 500 });
  }
}
