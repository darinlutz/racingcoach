import { NextResponse } from 'next/server';
import { findDriver, simulateDriver } from '@/lib/driverRating/admin';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';
import { NO_STORE, notFound, ratingAdmin } from '../guard';

// Rating Simulator (POST { driver, config }): the driver's rating under a candidate configuration beside the active
// one's, from their stored measurements. Writes nothing.
export async function POST(request: Request) {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
  if (!body || typeof body.driver !== 'string' || typeof body.config !== 'object') return NextResponse.json({ error: 'Expected { driver, config }' }, { status: 400 });
  try {
    const driver = await findDriver(body.driver.slice(0, 200));
    if (!driver) return NextResponse.json({ error: 'No such driver' }, { status: 404 });
    const result = await simulateDriver(driver.id, body.config);
    if (result.problems.length > 0) return NextResponse.json({ error: 'Invalid configuration', problems: result.problems }, { status: 422 });
    return NextResponse.json({ driver: { id: driver.id, userName: driver.userName }, ...result }, { headers: NO_STORE });
  } catch (error) {
    console.error('Driver rating simulator error:', error);
    return NextResponse.json({ error: 'Failed to simulate' }, { status: 500 });
  }
}
