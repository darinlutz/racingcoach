import { NextResponse } from 'next/server';
import { readNarrationAudio } from '@/lib/visualCoaching/narrationStore';
import { visualCoachingViewer } from '../../../guard';

// One narration clip's MP3 (docs/visual-coaching.md, Phase 4), streamed by the server for its owner only while the lap
// it narrates is kept. The bucket is private and its token stays on the server, so no storage URL reaches a browser.
// A single `bytes=a-b`, `bytes=a-` or `bytes=-n` range, or null for the whole clip (anything else is answered whole)
function byteRange(header: string | null, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? 'unsatisfiable' : { start, end };
}

// Range requests are answered so the browser can seek: a lesson opened part way through a clip starts its voice there
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const audio = await readNarrationAudio(ctx.user.id, Number(id));
    if (!audio) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const headers = { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' };
    const range = byteRange(request.headers.get('range'), audio.length);
    if (range === 'unsatisfiable') {
      return new NextResponse(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${audio.length}` } });
    }
    if (range) {
      const part = audio.subarray(range.start, range.end + 1);
      return new NextResponse(new Uint8Array(part), {
        status: 206,
        headers: { ...headers, 'Content-Length': String(part.length), 'Content-Range': `bytes ${range.start}-${range.end}/${audio.length}` },
      });
    }
    return new NextResponse(new Uint8Array(audio), { headers: { ...headers, 'Content-Length': String(audio.length) } });
  } catch (error) {
    console.error('Visual Coaching narration audio error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to read the audio' }, { status: 500 });
  }
}
