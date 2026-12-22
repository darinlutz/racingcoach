import { NextResponse } from 'next/server';
import { readNarrationAudio } from '@/lib/visualCoaching/narrationStore';
import { visualCoachingViewer } from '../../../guard';

// One narration clip's MP3 (docs/visual-coaching.md, Phase 4), streamed by the server for its owner only while the lap
// it narrates is kept. The bucket is private and its token stays on the server, so no storage URL reaches a browser.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const audio = await readNarrationAudio(ctx.user.id, Number(id));
    if (!audio) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return new NextResponse(new Uint8Array(audio), {
      headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(audio.length), 'Cache-Control': 'private, max-age=3600' },
    });
  } catch (error) {
    console.error('Visual Coaching narration audio error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to read the audio' }, { status: 500 });
  }
}
