import { NextResponse } from 'next/server';
import { readClip } from '@/lib/raceDirector/commentaryStore';
import { pageRoute } from '@/lib/raceDirector/pageRoute';

// One line of a video's commentary, spoken, for its owner only
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return pageRoute({ ids: [(await params).id] }, async (user, [id]) => {
    const audio = await readClip(user.id, id);
    return audio && new NextResponse(new Uint8Array(audio), { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(audio.length) } });
  });
}
