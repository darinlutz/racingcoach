import { NextResponse } from 'next/server';
import { sendCollectorDigest } from '@/lib/collectorDigest';
import { apiText } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// The Admin page's Send now: builds the daily Collector Status email (src/lib/collectorDigest.ts) for the last 24
// hours and sends it to the site owner at once, without changing the 6:48 AM schedule. Answers { sent, status }.
// Admin role only; anyone else gets a 404.
export async function POST() {
  const user = await getCurrentUser();
  const t = await apiText(user);
  if (!user || !isAdmin(user.role)) {
    return NextResponse.json({ error: t.adminOnly }, { status: 404 });
  }
  try {
    const result = await sendCollectorDigest();
    console.log(`Collector digest sent now by user ${user.id}: ${result.status}`);
    return NextResponse.json(result, { status: result.sent ? 200 : 502 });
  } catch (error) {
    console.error('Collector digest send error:', error);
    return NextResponse.json({ error: t.failedSaveSetting }, { status: 500 });
  }
}
