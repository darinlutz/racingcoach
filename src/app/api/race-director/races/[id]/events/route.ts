import { NextResponse } from 'next/server';
import { cleanText, MAX_CLIP_SECONDS, MAX_NOTES } from '@/lib/raceDirector/edits';
import { answer, pageRoute } from '@/lib/raceDirector/pageRoute';
import { readJsonLimited } from '@/lib/requestBody';
import { addEvent } from '@/lib/raceDirector/store';
import { isEventType } from '@/lib/raceDirector/types';

type Params = { params: Promise<{ id: string }> };

// An event the driver adds: { type, t, start, end, car, notes }
export const POST = async (request: Request, { params }: Params) =>
  pageRoute({ ids: [(await params).id], changes: true }, async (user, [id]) => {
    const body = (await readJsonLimited(request, 16 * 1024).catch(() => null)) as Record<string, unknown> | null;
    const { type, t, start, end, car, notes } = body ?? {};
    const times = [t, start, end].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
    if (!isEventType(type) || !times || (car !== null && !Number.isInteger(car))) return NextResponse.json({ error: 'invalid', field: 'type' }, { status: 400 });
    const [at, from, to] = [t, start, end] as number[];
    if (from > at || to < at || to - from < 1 || to - from > MAX_CLIP_SECONDS) return NextResponse.json({ error: 'invalid', field: 'end' }, { status: 400 });
    return answer(await addEvent(user.id, id, { type, t: at, start: from, end: to, car: car as number | null, notes: typeof notes === 'string' ? cleanText(notes, MAX_NOTES) : undefined }), 'event');
  });
