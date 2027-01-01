import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { videoDetails } from '@/lib/raceDirector/videoRules';
import { beginVideo } from '@/lib/raceDirector/videoStore';
import { readJsonLimited } from '@/lib/requestBody';

// Starts putting a finished video in the driver's library, or carries on: which parts the site has already
export const POST = async (request: Request) =>
  collectorRoute(request, async (userId) => {
    const details = videoDetails(await readJsonLimited(request, 8192).catch(() => null));
    if ('invalid' in details) return NextResponse.json({ error: `Not a video's details: ${details.invalid}`, code: 'invalid' }, { status: 400 });
    return NextResponse.json(await beginVideo(userId, details));
  });
