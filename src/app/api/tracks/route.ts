import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/session';
import { backfillTrackBounds } from '@/lib/collectorLaps';
import { listCameraTracks } from '@/lib/broadcastCameras/cameraStore';
import { readTracks } from '@/lib/tracks';
import { calibratedTrackIds } from '@/lib/track3d/trackMapStore';
import { apiText } from '@/lib/i18n/server';

// Track Data's tracks and focus areas, the same for every signed-in user. Read only.
export async function GET() {
  const t = await apiText();
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: t.logInTracks }, { status: 401 });
    }
    // Once per server start: tracks driven before their bounds were kept get them from stored laps
    await backfillTrackBounds();
    const [tracks, calibrated3d, cameraTracks] = await Promise.all([readTracks(), calibratedTrackIds(), listCameraTracks()]);
    const customCameraTracks = cameraTracks.filter((track) => track.customCameras.length > 0).map((track) => track.trackId);
    return NextResponse.json({ tracks, calibrated3d, customCameraTracks });
  } catch (error) {
    console.error('Read tracks error:', error);
    return NextResponse.json({ error: t.failedLoadTracks }, { status: 500 });
  }
}
