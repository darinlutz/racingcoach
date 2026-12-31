import { NextResponse } from 'next/server';
import { collectorRoute } from '@/lib/raceDirector/collectorRoute';
import { isUuid, readCalibration } from '@/lib/raceDirector/store';

// AI Race Director: where the cars were at a few moments of the race, which the collector compares with the open replay
export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  collectorRoute(request, async (userId) => {
    const { id } = await params;
    const calibration = isUuid(id) ? await readCalibration(userId, id) : null;
    return calibration ? NextResponse.json(calibration) : NextResponse.json({ error: 'No such race' }, { status: 404 });
  });
