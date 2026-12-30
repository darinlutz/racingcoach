import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { readJsonLimited } from '@/lib/requestBody';
import { raceMetaSchema } from '@/lib/raceDirector/schemas';
import { beginRace } from '@/lib/raceDirector/store';

// AI Race Director (docs/ai-race-director.md): a race the telemetry collector is recording (its details: RaceMeta.cs),
// found by its key or made. Sent again whenever they change. Answers { raceId, have }, the chunks already here
export const POST = (request: Request) =>
  collectorRoute(request, async (userId) => {
    const parsed = raceMetaSchema.safeParse(await readJsonLimited(request, 512 * 1024).catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: `Invalid race: ${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}` }, { status: 400 });
    return NextResponse.json(await beginRace(userId, parsed.data));
  });
