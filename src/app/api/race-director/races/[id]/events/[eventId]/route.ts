import { NextResponse } from 'next/server';
import { answer, pageRoute } from '@/lib/raceDirector/pageRoute';
import { readJsonLimited } from '@/lib/requestBody';
import { editEvent, removeEvent } from '@/lib/raceDirector/store';

type Params = { params: Promise<{ id: string; eventId: string }> };
const ids = async ({ params }: Params) => {
  const { id, eventId } = await params;
  return [id, eventId];
};

// Changes an event: any of the fields of EventEdits (edits.ts), null taking one back to what was detected
export const PATCH = async (request: Request, context: Params) =>
  pageRoute({ ids: await ids(context), changes: true }, async (user, [id, eventId]) => {
    const body = await readJsonLimited(request, 16 * 1024).catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'invalid' }, { status: 400 });
    return answer(await editEvent(user.id, id, eventId, body), 'event');
  });

// Removes an event the driver added, or one they changed that's no longer found
export const DELETE = async (_request: Request, context: Params) =>
  pageRoute({ ids: await ids(context), changes: true }, async (user, [id, eventId]) => ((await removeEvent(user.id, id, eventId)) ? NextResponse.json({ deleted: true }) : null));
