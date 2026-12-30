import { NextResponse } from 'next/server';
import { pageRoute } from '@/lib/raceDirector/pageRoute';
import { deleteRace, readRace } from '@/lib/raceDirector/store';

type Params = { params: Promise<{ id: string }> };

// One of the driver's own races, with its events as they now stand
export const GET = async (_request: Request, { params }: Params) =>
  pageRoute({ ids: [(await params).id] }, async (user, [id]) => {
    const race = await readRace(user.id, id);
    return race && NextResponse.json(race);
  });

// Deletes it for good, with its timeline, events and storyboards
export const DELETE = async (_request: Request, { params }: Params) =>
  pageRoute({ ids: [(await params).id], changes: true }, async (user, [id]) => ((await deleteRace(user.id, id)) ? NextResponse.json({ deleted: true }) : null));
