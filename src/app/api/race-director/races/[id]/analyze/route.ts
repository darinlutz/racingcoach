import { NextResponse } from 'next/server';
import { pageRoute } from '@/lib/raceDirector/pageRoute';
import { analyzeRace } from '@/lib/raceDirector/store';

type Params = { params: Promise<{ id: string }> };

// Works the race's events out again from its timeline, keeping what the driver changed. Fixed rules, no AI call
export const POST = async (_request: Request, { params }: Params) =>
  pageRoute({ ids: [(await params).id], analyzes: true }, async (user, [id]) => NextResponse.json({ found: await analyzeRace(user.id, id) }));
