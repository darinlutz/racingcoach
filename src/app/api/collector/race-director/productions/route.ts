import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { recordRender } from '@/lib/raceDirector/renderStore';
import { renderSchema } from '@/lib/raceDirector/schemas';
import { readJsonLimited } from '@/lib/requestBody';

// AI Race Director: a video the collector (from 1.152.0) is about to film, or how one turned out. Starting a new one past
// the limit an Admin set answers 422 productionLimit, and the collector then films nothing
export const POST = (request: Request) =>
  collectorRoute(request, async (userId) => {
    const parsed = renderSchema.safeParse(await readJsonLimited(request, 8192).catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: `Invalid video: ${parsed.error.issues[0]?.path.join('.')}` }, { status: 400 });
    await recordRender(userId, parsed.data);
    return NextResponse.json({ recorded: true });
  });
