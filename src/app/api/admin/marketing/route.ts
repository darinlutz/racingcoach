import { NextResponse } from 'next/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { parseRange } from '@/lib/marketing/metrics';
import { marketingReport } from '@/lib/marketing/report';

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return new NextResponse(null, { status: 404 });
  const params = new URL(request.url).searchParams;
  const range = parseRange(params);
  if (!range) return NextResponse.json({ error: 'Choose a valid date range and currency.' }, { status: 400 });
  try {
    return NextResponse.json(await marketingReport(range,params), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    console.error('Marketing report failed');
    return NextResponse.json({ error: 'Unable to load the marketing report.' }, { status: 500 });
  }
}
