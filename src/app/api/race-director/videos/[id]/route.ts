import { NextResponse } from 'next/server';
import { answer, pageRoute } from '@/lib/raceDirector/pageRoute';
import { deleteVideo, renameVideo } from '@/lib/raceDirector/videoStore';
import { readJsonLimited } from '@/lib/requestBody';

type Params = { params: Promise<{ id: string }> };

// Renames a video: { name }
export const PUT = async (request: Request, { params }: Params) =>
  pageRoute({ ids: [(await params).id], changes: true }, async (user, [id]) => {
    const body = (await readJsonLimited(request, 4096).catch(() => null)) as { name?: unknown } | null;
    return answer(await renameVideo(user.id, id, body?.name), 'video');
  });

export const DELETE = async (_request: Request, { params }: Params) =>
  pageRoute({ ids: [(await params).id], changes: true }, async (user, [id]) => ((await deleteVideo(user.id, id)) ? NextResponse.json({ deleted: true }) : null));
