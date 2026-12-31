import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { readJsonLimited } from '@/lib/requestBody';
import { replayMatchSchema } from '@/lib/raceDirector/schemas';
import { isUuid, saveReplayMatch } from '@/lib/raceDirector/store';

// AI Race Director: the collector found the race's replay, and how its clock differs from the timeline's
export const POST = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  collectorRoute(request, async (userId) => {
    const { id } = await params;
    const parsed = replayMatchSchema.safeParse(await readJsonLimited(request, 4096).catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid match' }, { status: 400 });
    const saved = isUuid(id) && (await saveReplayMatch(userId, id, parsed.data));
    return saved ? NextResponse.json({ saved }) : NextResponse.json({ error: 'No such race' }, { status: 404 });
  });
