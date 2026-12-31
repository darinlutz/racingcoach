import { NextResponse } from 'next/server';
import { getDictionary } from '@/lib/i18n/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { isUuid, readPreviewScenes } from '@/lib/raceDirector/store';

// AI Race Director: the race's biggest moments and its saved storyboards, for the collector to preview in the replay
export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  collectorRoute(request, async (userId, language) => {
    const { id } = await params;
    const { types } = getDictionary(language).raceDirector;
    const scenes = isUuid(id) ? await readPreviewScenes(userId, id, (type) => types[type].name) : null;
    return scenes ? NextResponse.json(scenes) : NextResponse.json({ error: 'No such race' }, { status: 404 });
  });
