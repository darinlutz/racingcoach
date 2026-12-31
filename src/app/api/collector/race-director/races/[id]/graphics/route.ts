import { NextResponse } from 'next/server';
import { getDictionary } from '@/lib/i18n/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { graphicsRequestSchema } from '@/lib/raceDirector/schemas';
import { isUuid, readRaceGraphics } from '@/lib/raceDirector/store';
import { readJsonLimited } from '@/lib/requestBody';

// AI Race Director: what the graphics over the scenes the collector filmed show
export const POST = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  collectorRoute(request, async (userId, language, units) => {
    const { id } = await params;
    const parsed = graphicsRequestSchema.safeParse(await readJsonLimited(request, 65_536).catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid scenes' }, { status: 400 });
    const { raceDirector } = getDictionary(language);
    const graphics = isUuid(id) ? await readRaceGraphics(userId, id, parsed.data.scenes, parsed.data.storyboard, {
          words: raceDirector.graphics, names: (type) => raceDirector.types[type].name, locale: language, units,
          angle: (scene, driver) => [scene.speed < 1 ? raceDirector.graphics.slowMotion : raceDirector.cameras[scene.camera], driver].filter(Boolean).join(': '),
        }) : null;
    return graphics ? NextResponse.json(graphics) : NextResponse.json({ error: 'No such race' }, { status: 404 });
  });
