import { NextResponse } from 'next/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { inspectLesson } from '@/lib/visualCoaching/adminReport';

// One AI lesson in the Lesson Inspector (docs/visual-coaching.md, Phase 7): its stored definition, the AI's rationale,
// what validation dropped, the model, timing and its narration clips' timing. Admins only, 404 otherwise.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const lesson = await inspectLesson(id);
    if (!lesson) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return NextResponse.json({ lesson }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Visual Coaching inspector error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to read the lesson' }, { status: 500 });
  }
}
