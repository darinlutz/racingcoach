import { NextResponse } from 'next/server';
import { findDriver, inspectDriver } from '@/lib/driverRating/admin';
import { audit } from '@/lib/driverRating/store';
import { NO_STORE, notFound, ratingAdmin } from '../guard';

// Driver Rating Inspector: one driver's assessments, history (superseded rows too), contexts, coaching and audit
// (GET ?driver=<account ID or email>). Each look is audited.
export async function GET(request: Request) {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  const term = new URL(request.url).searchParams.get('driver')?.slice(0, 200) ?? '';
  if (!term.trim()) return NextResponse.json({ error: 'Expected ?driver=' }, { status: 400 });
  try {
    const driver = await findDriver(term);
    if (!driver) return NextResponse.json({ error: 'No such driver' }, { status: 404 });
    await audit(admin.id, driver.id, 'inspect', {});
    return NextResponse.json({ driver, ...(await inspectDriver(driver.id)) }, { headers: NO_STORE });
  } catch (error) {
    console.error('Driver rating inspector error:', error);
    return NextResponse.json({ error: 'Failed to read the driver' }, { status: 500 });
  }
}
