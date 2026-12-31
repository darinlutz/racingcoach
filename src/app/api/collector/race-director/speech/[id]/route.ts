import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { readClip } from '@/lib/raceDirector/commentaryStore';
import { isUuid } from '@/lib/raceDirector/store';

// One line of a video's commentary, spoken, for the collector to mix into the video
export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  collectorRoute(request, async (userId) => {
    const { id } = await params;
    const audio = isUuid(id) ? await readClip(userId, id) : null;
    if (!audio) return NextResponse.json({ error: 'No such recording' }, { status: 404 });
    return new NextResponse(new Uint8Array(audio), { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(audio.length), 'Cache-Control': 'private, no-store' } });
  });
