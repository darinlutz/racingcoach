import { NextResponse } from 'next/server';
import { z } from 'zod';
import { authenticateCollector } from '@/lib/collectorKeys';
import { saveTireReading, tireReadingSchema } from '@/lib/collectorLaps';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';

const bodySchema = z.object({ clientLapId: z.uuid(), tires: tireReadingSchema });

// POST { clientLapId, tires }: the tires as iRacing read them when the car stopped in its pit stall after one of the
// user's laps, the end of its run (the collector's PitStallTires, from 1.111.0), sent on their own when the lap was
// uploaded before the car stopped. Upload key auth. 404 when the account has no such lap that's still kept.
export async function POST(request: Request) {
  try {
    const userId = await authenticateCollector(request);
    if (userId === null) {
      return NextResponse.json({ error: 'Missing or unknown upload key' }, { status: 401 });
    }
    const parsed = bodySchema.safeParse(await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Expected { clientLapId, tires }' }, { status: 400 });
    }
    if (!(await saveTireReading(userId, parsed.data.clientLapId, parsed.data.tires))) {
      return NextResponse.json({ error: 'No such lap' }, { status: 404 });
    }
    return NextResponse.json({ saved: true });
  } catch (error) {
    console.error('Collector tire reading error:', error);
    return NextResponse.json({ error: 'Failed to save the tire readings' }, { status: 500 });
  }
}
