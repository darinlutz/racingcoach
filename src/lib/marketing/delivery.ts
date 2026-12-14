import { query } from '../db';
import { ensureUserSchema } from '../users';
import { CONSENT_PURPOSES_VERSION } from '../cookieConsent';
import { consentReviewDays } from '../cookieConsentServer';
import { activeConsent } from './events';
import { majorUnits } from './rules';

type Delivery = {
  event_key: string; name: string; occurred_at: Date; transaction_id: string | null; tier: string | null;
  currency: string | null; amount_minor: string | null; client_id: string; session_id: string | null;
  advertising: boolean; attempts: number;
};

export function measurementBody(event: Delivery) {
  const tier = event.tier && /^(silver|gold|bronze)$/i.test(event.tier) ? event.tier : undefined;
  const value = event.currency && event.amount_minor != null ? majorUnits(Number(event.amount_minor), event.currency) : undefined;
  const params = {
    session_id: event.session_id ? Number(event.session_id) : undefined,
    engagement_time_msec: 1,
    transaction_id: event.transaction_id ?? undefined,
    subscription_tier: tier, value, currency: event.currency ?? undefined,
    items: value === undefined ? undefined : [{ item_id: tier ?? 'subscription', item_name: 'RacingCoach subscription', price: value, quantity: 1 }],
    debug_mode: process.env.GA4_DEBUG_MODE === 'true' ? true : undefined,
  };
  return {
    client_id: event.client_id, timestamp_micros: event.occurred_at.getTime() * 1000,
    consent: { ad_user_data: event.advertising ? 'GRANTED' : 'DENIED', ad_personalization: 'DENIED' },
    events: [{ name: event.name, params }],
  };
}

export async function deliverMeasurements(send = fetch) {
  const id = process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID;
  const secret = process.env.GA4_API_SECRET;
  if (!id || !/^G-[A-Z0-9]+$/.test(id) || !secret) return;
  await ensureUserSchema();
  const rows = await query<Delivery>(`WITH due AS (
    SELECT event.event_key,visitor.client_id,visitor.session_id,consent.categories->>'marketing'='true' AS advertising
    FROM racingcoach."MarketingEvents" event JOIN racingcoach."MarketingVisitors" visitor
      ON visitor.browser_id=event.browser_id AND visitor.user_id IS NOT DISTINCT FROM event.user_id
    JOIN racingcoach."CookieConsents" consent ON consent.id=visitor.consent_id
    WHERE event.ga_state='queued' AND NOT event.historical AND event.retry_at<=now() AND visitor.client_id IS NOT NULL
      AND event.occurred_at > now()-interval '71 hours' AND ${activeConsent}
    ORDER BY event.retry_at LIMIT $1 FOR UPDATE OF event SKIP LOCKED
  ) UPDATE racingcoach."MarketingEvents" event SET retry_at=now()+interval '5 minutes',attempts=attempts+1
    FROM due WHERE event.event_key=due.event_key RETURNING event.*,due.client_id,due.session_id,due.advertising`,
  [20, CONSENT_PURPOSES_VERSION, consentReviewDays()]);
  await Promise.all(rows.map(async event => {
    let accepted = false;
    try {
      const params = new URLSearchParams({ measurement_id: id, api_secret: secret });
      const response = await send(`https://www.google-analytics.com/mp/collect?${params}`, {
        method: 'POST', body: JSON.stringify(measurementBody(event)), headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(8000), redirect: 'error', cache: 'no-store',
      });
      accepted = response.ok;
    } catch { accepted = false; }
    await query(`UPDATE racingcoach."MarketingEvents" SET ga_state=$2 WHERE event_key=$1 AND ga_state='queued'`,
      [event.event_key, accepted ? 'submitted' : event.attempts >= 6 ? 'failed' : 'queued']);
  }));
}

export async function purgeMarketing() {
  await ensureUserSchema();
  await query(`UPDATE racingcoach."MarketingEvents" SET ga_state='expired' WHERE ga_state='queued' AND occurred_at <= now()-interval '71 hours'`);
  await query(`DELETE FROM racingcoach."MarketingEvents" WHERE name IN ('visit','view_pricing','begin_checkout') AND occurred_at < now()-interval '13 months'`);
  await query(`UPDATE racingcoach."MarketingEvents" SET browser_id=NULL,ads_pending=false WHERE browser_id IS NOT NULL AND occurred_at < now()-interval '13 months'`);
  await query(`DELETE FROM racingcoach."MarketingVisitors" WHERE updated_at < now()-interval '90 days'`);
  for (const table of ['MarketingVisitors','MarketingAttribution']) {
    for (const column of ['first_touch','last_touch']) {
      await query(`UPDATE racingcoach."${table}" SET ${column}=${column} - '{gclid,wbraid,gbraid}'::text[]
        WHERE ${column} ?| array['gclid','wbraid','gbraid'] AND (${column}->>'timestamp')::timestamptz < now()-interval '90 days'`);
    }
  }
}

const jobs = globalThis as typeof globalThis & { measurementTimer?: NodeJS.Timeout };
export function startMarketingJobs() {
  if (jobs.measurementTimer) return;
  const deliver = () => deliverMeasurements().catch(() => console.error('Marketing delivery failed'));
  const purge = () => purgeMarketing().catch(() => console.error('Marketing retention failed'));
  jobs.measurementTimer = setInterval(deliver, 30_000);
  jobs.measurementTimer.unref();
  setTimeout(purge, 90_000).unref();
  setInterval(purge, 86_400_000).unref();
}
