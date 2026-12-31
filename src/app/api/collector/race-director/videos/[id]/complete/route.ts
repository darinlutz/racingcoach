import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { isUuid } from '@/lib/raceDirector/store';
import { finishVideo } from '@/lib/raceDirector/videoStore';

// Every part is sent: the video is checked and put in the library. 409 when some haven't arrived
export const POST = async (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  collectorRoute(request, async (userId) => {
    const { id } = await params;
    const done = isUuid(id) ? await finishVideo(userId, id) : null;
    if (!done) return NextResponse.json({ error: 'No such upload' }, { status: 404 });
    if (done === 'missing') return NextResponse.json({ error: 'Parts of the video are missing', code: 'partsMissing' }, { status: 409 });
    return NextResponse.json(done);
  });
