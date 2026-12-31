import { NextResponse } from 'next/server';
import { pageRoute } from '@/lib/raceDirector/pageRoute';
import { readLibrary } from '@/lib/raceDirector/videoStore';

// The driver's own videos, their links, and how much of their space is used
export const GET = async () => pageRoute({}, async (user) => NextResponse.json(await readLibrary(user.id)));
