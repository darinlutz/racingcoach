import { NextResponse } from 'next/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { listInspectorLessons } from '@/lib/visualCoaching/adminReport';

// The Lesson Inspector's list (docs/visual-coaching.md, Phase 7): the newest AI lessons, any driver's by account
// number only; ?failed=1 only the failed ones. Admins only, 404 otherwise.
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const failedOnly = new URL(request.url).searchParams.get('failed') === '1';
  try {
    return NextResponse.json({ lessons: await listInspectorLessons({ failedOnly }) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Visual Coaching inspector list error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to list the lessons' }, { status: 500 });
  }
}
