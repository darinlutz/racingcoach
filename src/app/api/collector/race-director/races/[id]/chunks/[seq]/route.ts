import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { readBodyLimited } from '@/lib/requestBody';
import { isUuid, RACE_LIMITS, saveChunk } from '@/lib/raceDirector/store';

type Params = { params: Promise<{ id: string; seq: string }> };

// One chunk of a race's timeline, gzip-compressed (timelineFormat.ts), with its SHA-256 in ?sha256=. Sending one that's
// already here changes nothing
export const PUT = (request: Request, { params }: Params) =>
  collectorRoute(request, async (userId) => {
    const { id, seq } = await params;
    const sha256 = new URL(request.url).searchParams.get('sha256')?.toLowerCase() ?? '';
    if (!isUuid(id)) return NextResponse.json({ error: 'No such race' }, { status: 404 });
    if (!/^\d{1,5}$/.test(seq) || !/^[0-9a-f]{64}$/.test(sha256)) return NextResponse.json({ error: 'Invalid chunk' }, { status: 400 });
    return NextResponse.json(await saveChunk(userId, id, Number(seq), sha256, await readBodyLimited(request, RACE_LIMITS.chunkBytes)));
  });
