import { NextResponse } from 'next/server';
import { listCameraTracks, readCameraDefaults } from '@/lib/broadcastCameras/cameraStore';
import { apiText } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// The 3D Camera Manager's track list (docs/broadcast-cameras.md): every track the Live Racing page can draw in 3D
// (an exact Lat/Lon outline), with which of its cameras are its own, and the global defaults. Admin role only;
// anyone else 404.
export async function GET() {
  const user = await getCurrentUser();
  const t = await apiText(user);
  if (!user || !isAdmin(user.role)) return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  try {
    const [tracks, defaults] = await Promise.all([listCameraTracks(), readCameraDefaults()]);
    return NextResponse.json({ tracks, defaults }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Broadcast camera list error:', error);
    return NextResponse.json({ code: 'failed' }, { status: 500 });
  }
}
