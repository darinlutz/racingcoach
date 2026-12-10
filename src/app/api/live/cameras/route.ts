import { NextResponse } from 'next/server';
import { readLiveCameraSet } from '@/lib/broadcastCameras/cameraStore';
import { apiText } from '@/lib/i18n/server';
import { getCurrentUser } from '@/lib/session';

// The Live Racing 3D map's broadcast cameras for a track (docs/broadcast-cameras.md): the global defaults (null while
// none are saved) and the track's own cameras, all four together, with a revision that changes when either does.
// Signed-in users, like GET /api/live/outline. Kept 30 s on the server (readLiveCameraSet), so the page asking every
// minute never reaches the database each time.
//   ?key=  iRacing's track key, e.g. "roadatlanta full"
// Answers { cameras: null } for a track without an exact outline; the page then uses its built-in cameras.
export async function GET(request: Request) {
  const user = await getCurrentUser();
  const t = await apiText(user);
  if (!user) return NextResponse.json({ error: t.logInLiveRacing }, { status: 401 });
  const key = new URL(request.url).searchParams.get('key')?.trim();
  if (!key || key.length > 200) return NextResponse.json({ error: 'key is required' }, { status: 400 });
  try {
    return NextResponse.json({ cameras: await readLiveCameraSet(key) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Live Racing cameras error:', error);
    return NextResponse.json({ error: t.failedLoadLiveRacing }, { status: 500 });
  }
}
