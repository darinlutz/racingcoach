import { NextResponse } from 'next/server';
import { pageRoute } from '@/lib/raceDirector/pageRoute';
import { videoUrl } from '@/lib/raceDirector/videoStore';

// The video itself, for its owner only: a redirect to an address in private storage that soon stops working
export const GET = async (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  pageRoute({ ids: [(await params).id] }, async (user, [id]) => {
    const url = await videoUrl(user.id, id, new URL(request.url).searchParams.has('download'));
    return url ? NextResponse.redirect(url) : null;
  });
