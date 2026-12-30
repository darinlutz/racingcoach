import { NextResponse } from 'next/server';
import { answer, pageRoute } from '@/lib/raceDirector/pageRoute';
import { readJsonLimited } from '@/lib/requestBody';
import { deleteProduction, saveProduction } from '@/lib/raceDirector/store';

type Params = { params: Promise<{ id: string; productionId: string }> };
const ids = async ({ params }: Params) => {
  const { id, productionId } = await params;
  return [id, productionId];
};

// Saves a storyboard's changes: { name, options, scenes, revision }; 409 when it changed since that revision
export const PUT = async (request: Request, context: Params) =>
  pageRoute({ ids: await ids(context), changes: true }, async (user, [id, productionId]) => {
    const body = (await readJsonLimited(request, 256 * 1024).catch(() => null)) as Record<string, unknown> | null;
    return answer(await saveProduction(user.id, id, { id: productionId, name: body?.name, options: body?.options, scenes: body?.scenes, revision: body?.revision }), 'production');
  });

export const DELETE = async (_request: Request, context: Params) =>
  pageRoute({ ids: await ids(context), changes: true }, async (user, [id, productionId]) => ((await deleteProduction(user.id, id, productionId)) ? NextResponse.json({ deleted: true }) : null));
