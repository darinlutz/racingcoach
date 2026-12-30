import { NextResponse } from 'next/server';
import { pageRoute } from '@/lib/raceDirector/pageRoute';
import { readField } from '@/lib/raceDirector/store';

type Params = { params: Promise<{ id: string }> };

// Where every car was on the lap at ?t= (session seconds), for the race's track map
export const GET = async (request: Request, { params }: Params) =>
  pageRoute({ ids: [(await params).id] }, async (user, [id]) => {
    const t = Number(new URL(request.url).searchParams.get('t') ?? NaN);
    if (!Number.isFinite(t) || t < 0 || t > 1_000_000) return NextResponse.json({ error: 'Invalid time' }, { status: 400 });
    const cars = await readField(user.id, id, t);
    return cars && NextResponse.json({ cars });
  });
