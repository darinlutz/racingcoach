import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { isUuid } from '@/lib/raceDirector/store';
import { wantedParts } from '@/lib/raceDirector/videoRules';
import { videoPartUrls } from '@/lib/raceDirector/videoStore';
import { readJsonLimited } from '@/lib/requestBody';

// Addresses to send some of a video's parts to, straight to private storage: { parts: [1, 2] }. Each takes that part of
// that upload, at its exact size, for an hour
export const POST = async (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  collectorRoute(request, async (userId) => {
    const { id } = await params;
    const body = await readJsonLimited(request, 4096).catch(() => null);
    const urls = isUuid(id) ? await videoPartUrls(userId, id, (bytes) => wantedParts(body, bytes)) : null;
    if (!urls) return NextResponse.json({ error: 'No such upload' }, { status: 404 });
    if ('invalid' in urls) return NextResponse.json({ error: 'Not parts of this video', code: 'invalid' }, { status: 400 });
    return NextResponse.json({ parts: urls }, { headers: { 'Cache-Control': 'private, no-store' } });
  });
