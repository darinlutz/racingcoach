import { NextResponse } from 'next/server';
import { findDriver } from '@/lib/driverRating/admin';
import { refreshCoaching } from '@/lib/driverRating/coach';
import { audit } from '@/lib/driverRating/store';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';
import { NO_STORE, notFound, ratingAdmin } from '../guard';

// Regenerates one driver's Coach's Assessment (POST { driver }): the wording only, never the rating
export async function POST(request: Request) {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
  if (!body || typeof body.driver !== 'string') return NextResponse.json({ error: 'Expected { driver }' }, { status: 400 });
  try {
    const driver = await findDriver(body.driver.slice(0, 200));
    if (!driver) return NextResponse.json({ error: 'No such driver' }, { status: 404 });
    await audit(admin.id, driver.id, 'coachingRegenerated', {});
    return NextResponse.json({ coaching: await refreshCoaching(driver.id, { force: true }) }, { headers: NO_STORE });
  } catch (error) {
    console.error('Driver rating coaching error:', error);
    return NextResponse.json({ error: 'Failed to regenerate' }, { status: 500 });
  }
}
