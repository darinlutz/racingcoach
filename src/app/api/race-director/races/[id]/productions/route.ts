import { NextResponse } from 'next/server';
import { readRaceDirectorSettings } from '@/lib/raceDirector/access';
import { answer, pageRoute } from '@/lib/raceDirector/pageRoute';
import { readJsonLimited } from '@/lib/requestBody';
import { maxSeconds } from '@/lib/raceDirector/settings';
import { listProductions, saveProduction } from '@/lib/raceDirector/store';

type Params = { params: Promise<{ id: string }> };

// The race's saved storyboards, and how long one may be
export const GET = async (_request: Request, { params }: Params) => pageRoute({ ids: [(await params).id] }, async (user, [id]) => NextResponse.json({ productions: await listProductions(user.id, id), maxSeconds: maxSeconds(await readRaceDirectorSettings()) }));

// Saves a new one: { name, options, scenes }
export const POST = async (request: Request, { params }: Params) =>
  pageRoute({ ids: [(await params).id], changes: true }, async (user, [id]) => {
    const body = (await readJsonLimited(request, 256 * 1024).catch(() => null)) as Record<string, unknown> | null;
    return answer(await saveProduction(user.id, id, { id: null, name: body?.name, options: body?.options, scenes: body?.scenes, revision: null }), 'production');
  });
