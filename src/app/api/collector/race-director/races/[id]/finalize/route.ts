import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { readJsonLimited } from '@/lib/requestBody';
import { finalizeSchema } from '@/lib/raceDirector/schemas';
import { finalizeRace, isUuid } from '@/lib/raceDirector/store';

type Params = { params: Promise<{ id: string }> };

// The race has ended (or the driver left it) and all its chunks are up: analyzes it and answers what was found. 409 when
// chunks are missing; the collector then asks again which are here. No AI call
export const POST = (request: Request, { params }: Params) =>
  collectorRoute(request, async (userId) => {
    const { id } = await params;
    if (!isUuid(id)) return NextResponse.json({ error: 'No such race' }, { status: 404 });
    const parsed = finalizeSchema.safeParse(await readJsonLimited(request, 4096).catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
    return NextResponse.json(await finalizeRace(userId, id, parsed.data.chunks, parsed.data.sawFinish));
  });
