import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { isUuid, listProductions } from '@/lib/raceDirector/store';

// AI Race Director: the race's saved storyboards, for the collector to preview their scenes in the replay
export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  collectorRoute(request, async (userId) => {
    const { id } = await params;
    if (!isUuid(id)) return NextResponse.json({ error: 'No such race' }, { status: 404 });
    const storyboards = await listProductions(userId, id);
    return NextResponse.json({ storyboards: storyboards.map(({ id, name, scenes }) => ({ id, name, scenes })) });
  });
