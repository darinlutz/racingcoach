import { NextResponse } from 'next/server';
import { readOverview } from '@/lib/driverRating/admin';
import { RATING_MODES, saveRatingSettings, type RatingMode } from '@/lib/driverRating/store';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';
import { NO_STORE, notFound, ratingAdmin } from './guard';

// The overview (GET) and the rollout switch (PUT { mode: off | admins | everyone })
export async function GET() {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  try {
    return NextResponse.json(await readOverview(), { headers: NO_STORE });
  } catch (error) {
    console.error('Driver rating overview error:', error);
    return NextResponse.json({ error: 'Failed to read the overview' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
  if (!body || !RATING_MODES.includes(body.mode)) return NextResponse.json({ error: 'Expected { mode }' }, { status: 400 });
  try {
    return NextResponse.json({ settings: await saveRatingSettings(body.mode as RatingMode, admin.id) }, { headers: NO_STORE });
  } catch (error) {
    console.error('Driver rating settings save error:', error);
    return NextResponse.json({ error: 'Failed to save the settings' }, { status: 500 });
  }
}
