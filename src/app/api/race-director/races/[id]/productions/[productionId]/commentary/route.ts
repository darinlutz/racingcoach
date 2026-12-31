import { NextResponse } from 'next/server';
import { getLanguage } from '@/lib/i18n/server';
import { commentaryUnavailable, deleteCommentary, readCommentary, saveCommentary, writeLines, writeRequest } from '@/lib/raceDirector/commentaryStore';
import { answer, pageRoute } from '@/lib/raceDirector/pageRoute';
import { aiRateLimit } from '@/lib/rateLimits';
import { readJsonLimited } from '@/lib/requestBody';

type Params = { params: Promise<{ id: string; productionId: string }> };
const ids = async ({ params }: Params) => {
  const { id, productionId } = await params;
  return [id, productionId];
};
const bodyOf = (request: Request) => readJsonLimited(request, 512 * 1024).catch(() => null) as Promise<Record<string, unknown> | null>;

export const GET = async (_request: Request, context: Params) =>
  pageRoute({ ids: await ids(context) }, async (user, [id, productionId]) => answer(await readCommentary(user, id, productionId, await getLanguage(user)), 'commentary'));

// Saves the driver's changes: { segments, enabled, color, reporter, revision }; 409 when it changed since that revision
export const PUT = async (request: Request, context: Params) =>
  pageRoute({ ids: await ids(context), changes: true }, async (user, [id, productionId]) => answer(await saveCommentary(user, id, productionId, await getLanguage(user), (await bodyOf(request)) ?? {}), 'commentary'));

// Has the Race Announcers write up to 8 scenes, { scenes, fresh? }, or one line again, { line, seconds? }. The page asks for
// a longer storyboard in parts, so none of its requests is a long one
export const POST = async (request: Request, context: Params) =>
  pageRoute({ ids: await ids(context), changes: true }, async (user, [id, productionId]) => {
    const what = writeRequest(await bodyOf(request));
    if (!what) return NextResponse.json({ error: 'invalid' }, { status: 400 });
    const unavailable = await commentaryUnavailable(user);
    if (unavailable) return NextResponse.json({ error: unavailable }, { status: 403 });
    const language = await getLanguage(user);
    if (!(await readCommentary(user, id, productionId, language))) return null;
    const limit = await aiRateLimit(request, 'raceDirectorCommentary', user);
    if (limit.response) return limit.response;
    try {
      const written = await limit.track(() => writeLines(user, id, productionId, language, what));
      if (written && 'failed' in written) return NextResponse.json({ error: 'notWritten' }, { status: 502 });
      if (!written || 'invalid' in written) await limit.refund();
      return answer(written, 'commentary');
    } catch (error) {
      console.error('AI Race Director commentary error:', error instanceof Error ? error.message : error);
      await limit.refund();
      return NextResponse.json({ error: 'notWritten' }, { status: 502 });
    }
  });

export const DELETE = async (_request: Request, context: Params) =>
  pageRoute({ ids: await ids(context), changes: true }, async (user, [, productionId]) => ((await deleteCommentary(user.id, productionId)) ? NextResponse.json({ deleted: true }) : null));
