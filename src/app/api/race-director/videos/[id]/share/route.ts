import { NextResponse } from 'next/server';
import { answer, pageRoute } from '@/lib/raceDirector/pageRoute';
import { shareChoice } from '@/lib/raceDirector/videoRules';
import { shareVideo, unshareVideo } from '@/lib/raceDirector/videoStore';
import { readJsonLimited } from '@/lib/requestBody';

type Params = { params: Promise<{ id: string }> };

// Makes or changes the video's link: { days: 7 | 30 | null, download, fresh? }. fresh gives it a new address
export const PUT = async (request: Request, { params }: Params) =>
  pageRoute({ ids: [(await params).id], changes: true }, async (user, [id]) => {
    const body = (await readJsonLimited(request, 4096).catch(() => null)) as { fresh?: unknown } | null;
    const choice = shareChoice(body);
    if (!choice) return NextResponse.json({ error: 'invalid' }, { status: 400 });
    return answer(await shareVideo(user.id, id, choice, body?.fresh === true), 'video');
  });

// Stops the link
export const DELETE = async (_request: Request, { params }: Params) => pageRoute({ ids: [(await params).id], changes: true }, async (user, [id]) => answer(await unshareVideo(user.id, id), 'video'));
