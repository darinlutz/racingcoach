import { NextResponse } from 'next/server';
import { getConsentState } from '@/lib/cookieConsentServer';
import { isUuid } from '@/lib/cookieConsent';
import { getCurrentUser } from '@/lib/session';
import { getSiteOrigin } from '@/lib/siteOrigin';
import { readJsonLimited } from '@/lib/requestBody';
import { ipKey, limitReached, recordAttempt } from '@/lib/abuseGuards';
import { recordVisit } from '@/lib/marketing/events';

export async function POST(request: Request) {
  const origin = new URL(getSiteOrigin(request));
  if (request.headers.get('origin') !== origin.origin || !request.headers.get('content-type')?.startsWith('application/json')) {
    return new NextResponse(null, { status: 403 });
  }
  const state = await getConsentState();
  if (!state.current || !state.stored?.choices.analytics) return new NextResponse(null, { status: 204 });
  const key = `visit:${ipKey(request)}`;
  if (limitReached(key, { max: 240, windowMs: 60_000 })) return new NextResponse(null, { status: 429 });
  recordAttempt(key);
  const input = await readJsonLimited(request, 8192).catch(() => null);
  if (!isUuid(input?.visitId) || typeof input.path !== 'string') return new NextResponse(null, { status: 400 });
  const user = await getCurrentUser();
  const conversions = await recordVisit(state.stored, user?.id ?? null, state.country, input, origin.hostname);
  return NextResponse.json({ conversions }, { headers: { 'Cache-Control': 'private, no-store' } });
}
