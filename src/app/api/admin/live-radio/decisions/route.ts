import { NextResponse } from 'next/server';
import { COMM_CATEGORIES } from '@/lib/liveRadio/comms';
import { readDecisions } from '@/lib/liveRadio/commsStore';
import { DECISIONS } from '@/lib/liveRadio/radioEngine';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// Admin > Live Radio > Decision Log (docs/live-radio.md): the Communication Decision Log, every message the engine
// proposed and what it decided, with summary statistics. Filters: ?days=1-30&decision=&category=&userId=&sessionId=.
// Admin role only; anyone else gets a 404.

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const p = new URL(request.url).searchParams;
    const int = (name: string) => {
      const n = Number(p.get(name));
      return Number.isInteger(n) && n > 0 ? n : undefined;
    };
    const decision = p.get('decision');
    const category = p.get('category');
    const result = await readDecisions({
      days: int('days'),
      limit: int('limit'),
      decision: decision && (DECISIONS as readonly string[]).includes(decision) ? decision : null,
      category: category && (COMM_CATEGORIES as readonly string[]).includes(category) ? category : null,
      userId: int('userId') ?? null,
      sessionId: p.get('sessionId'),
    });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Live Radio decision log read error:', error);
    return NextResponse.json({ error: 'Failed to read the decision log' }, { status: 500 });
  }
}
