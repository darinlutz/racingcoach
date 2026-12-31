import { NextResponse } from 'next/server';
import { getLanguage } from '@/lib/i18n/server';
import { answer, pageRoute } from '@/lib/raceDirector/pageRoute';
import { assessIncident, deleteAssessment, readReview, reviewUnavailable } from '@/lib/raceDirector/reviewStore';
import { aiRateLimit } from '@/lib/rateLimits';
import { readJsonLimited } from '@/lib/requestBody';
import { getUnits } from '@/lib/unitsServer';

type Params = { params: Promise<{ id: string; eventId: string }> };
const ids = async ({ params }: Params) => {
  const { id, eventId } = await params;
  return [id, eventId];
};
const carOf = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 256 ? value : null);

// One incident looked at closely; ?other=<car index> picks the other car
export const GET = async (request: Request, context: Params) =>
  pageRoute({ ids: await ids(context) }, async (user, [id, eventId]) => {
    const other = new URL(request.url).searchParams.get('other');
    return answer(await readReview(user, id, eventId, await getUnits(user), other ? carOf(Number(other)) : null), 'view');
  });

// Has the AI assess it, { other }
export const POST = async (request: Request, context: Params) =>
  pageRoute({ ids: await ids(context), changes: true }, async (user, [id, eventId]) => {
    const body = (await readJsonLimited(request, 4096).catch(() => null)) as { other?: unknown } | null;
    const unavailable = await reviewUnavailable(user);
    if (unavailable) return NextResponse.json({ error: unavailable === 'membership' ? 'reviewMembership' : unavailable }, { status: 403 });
    const [language, units] = [await getLanguage(user), await getUnits(user)];
    const limit = await aiRateLimit(request, 'raceDirectorReview', user);
    if (limit.response) return limit.response;
    try {
      const saved = await limit.track(() => assessIncident(user, id, eventId, units, language, carOf(body?.other)));
      if (saved && 'failed' in saved) return NextResponse.json({ error: 'notAssessed' }, { status: 502 });
      if (!saved || 'invalid' in saved) await limit.refund();
      return answer(saved, 'saved');
    } catch (error) {
      console.error('AI Race Director incident review error:', error instanceof Error ? error.message : error);
      await limit.refund();
      return NextResponse.json({ error: 'notAssessed' }, { status: 502 });
    }
  });

export const DELETE = async (_request: Request, context: Params) =>
  pageRoute({ ids: await ids(context), changes: true }, async (user, [id, eventId]) => ((await deleteAssessment(user.id, id, eventId)) ? NextResponse.json({ deleted: true }) : null));
