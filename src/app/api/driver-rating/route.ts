import { NextResponse } from 'next/server';
import { readDriverRatingView } from '@/lib/driverRating/view';
import { getCurrentUser } from '@/lib/session';

// The signed-in driver's own Driver Rating (docs/driver-rating.md), from the precomputed state only. There is no way to
// ask for another driver's, and nothing here changes a rating: ratings are only ever calculated by the server.
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  try {
    const view = await readDriverRatingView(user);
    if (!view) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return NextResponse.json(view, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Driver rating read error:', error);
    return NextResponse.json({ error: 'Failed to read the driver rating' }, { status: 500 });
  }
}
