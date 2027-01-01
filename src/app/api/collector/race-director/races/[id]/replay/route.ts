import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { count } from '@/lib/raceDirector/metrics';
import { readJsonLimited } from '@/lib/requestBody';
import { replayFailedSchema, replayMatchSchema } from '@/lib/raceDirector/schemas';
import { isUuid, saveReplayMatch } from '@/lib/raceDirector/store';

// AI Race Director: the collector found the race's replay, and how its clock differs from the timeline's. Or couldn't
// ({ status: 'failed' }, collectors from 1.152.0), which is only counted: an earlier match stays
export const POST = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  collectorRoute(request, async (userId) => {
    const { id } = await params;
    const body = await readJsonLimited(request, 4096).catch(() => null);
    if (replayFailedSchema.safeParse(body).success) {
      count('match:failed');
      return NextResponse.json({ saved: false });
    }
    const parsed = replayMatchSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: 'Invalid match' }, { status: 400 });
    const saved = isUuid(id) && (await saveReplayMatch(userId, id, parsed.data));
    if (saved) count('match:ok');
    return saved ? NextResponse.json({ saved }) : NextResponse.json({ error: 'No such race' }, { status: 404 });
  });
