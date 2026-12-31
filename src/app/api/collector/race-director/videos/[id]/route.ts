import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { isUuid } from '@/lib/raceDirector/store';
import { cancelUpload } from '@/lib/raceDirector/videoStore';

// Gives up an upload that isn't finished. A video in the library is only deleted on the website
export const DELETE = async (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  collectorRoute(request, async (userId) => {
    const { id } = await params;
    return NextResponse.json({ cancelled: isUuid(id) && (await cancelUpload(userId, id)) });
  });
