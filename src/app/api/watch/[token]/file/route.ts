import { NextResponse } from 'next/server';
import { ABUSE_LIMITS, ipKey, limitReached, recordAttempt } from '@/lib/abuseGuards';
import { sharedVideoUrl } from '@/lib/raceDirector/videoStore';

// A shared video for anyone who has its link: a redirect to an address in private storage that soon stops working. 404
// for a link that's off or has run out, and for a download its owner didn't allow
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
  try {
    const key = `race-video:${ipKey(request)}`;
    if (limitReached(key, ABUSE_LIMITS.raceVideoOpensPerIp)) return NextResponse.json({ error: 'tooMany' }, { status: 429, headers });
    recordAttempt(key);
    const url = await sharedVideoUrl((await params).token, new URL(request.url).searchParams.has('download'));
    return url ? NextResponse.redirect(url, { headers }) : NextResponse.json({ error: 'notFound' }, { status: 404, headers });
  } catch (error) {
    console.error('Shared video error:', error);
    return NextResponse.json({ error: 'failed' }, { status: 500, headers });
  }
}
