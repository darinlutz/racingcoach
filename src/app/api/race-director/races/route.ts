import { NextResponse } from 'next/server';
import { pageRoute } from '@/lib/raceDirector/pageRoute';
import { listRaces } from '@/lib/raceDirector/store';

// The signed-in driver's recorded races, newest first (docs/ai-race-director.md)
export const GET = () => pageRoute({}, async (user) => NextResponse.json({ races: await listRaces(user.id) }));
