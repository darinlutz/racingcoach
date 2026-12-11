import { NextResponse } from 'next/server';
import { readLiveCameraSet } from '@/lib/broadcastCameras/cameraStore';
import { getTvSession } from '@/lib/tvAuth';

export async function GET(request: Request) {
  if (!(await getTvSession())) return NextResponse.json({ code: 'notPaired' }, { status: 401 });
  const key = new URL(request.url).searchParams.get('key')?.trim();
  if (!key || key.length > 200) return NextResponse.json({ error: 'key is required' }, { status: 400 });
  return NextResponse.json({ cameras: await readLiveCameraSet(key) }, { headers: { 'Cache-Control': 'private, no-store' } });
}
