import type { PoolClient } from 'pg';
import { transaction } from '../db';
import { CONSENT_PURPOSES_VERSION, type StoredConsent } from '../cookieConsent';
import { consentReviewDays, getConsentState } from '../cookieConsentServer';
import { ensureUserSchema } from '../users';
import { cleanTouch, isAcquisition, majorUnits } from './rules';

type EventInput = {
  userId: number; name: string; key: string; occurredAt?: Date; amountMinor?: number; currency?: string;
  tier?: string; transactionId?: string; subscriptionId?: string; historical?: boolean; simulator?: string;
};

export const activeConsent = `consent.id = (SELECT id FROM racingcoach."CookieConsents" latest
  WHERE latest.browser_id=consent.browser_id ORDER BY recorded_at DESC LIMIT 1)
  AND consent.categories->>'analytics'='true' AND consent.purposes_version=$2
  AND consent.recorded_at > now() - $3 * interval '1 day'`;

async function verify(client: PoolClient, stored: StoredConsent) {
  const { rows } = await client.query(`SELECT categories->>'marketing'='true' AS marketing
    FROM racingcoach."CookieConsents" consent WHERE consent.browser_id=$1 AND ${activeConsent} AND consent.id=$4`,
  [stored.browserId, CONSENT_PURPOSES_VERSION, consentReviewDays(), stored.recordId]);
  return rows[0];
}

async function bind(client: PoolClient, browser: string, userId: number) {
  await client.query(`UPDATE racingcoach."MarketingVisitors" SET user_id=$2 WHERE browser_id=$1 AND user_id IS NULL`, [browser, userId]);
  await client.query(`UPDATE racingcoach."MarketingEvents" SET user_id=$2 WHERE browser_id=$1 AND user_id IS NULL`, [browser, userId]);
  await client.query(`INSERT INTO racingcoach."MarketingAttribution" AS existing (user_id,first_touch,last_touch,first_browser,last_browser)
    SELECT user_id,first_touch,last_touch,browser_id,browser_id FROM racingcoach."MarketingVisitors" WHERE browser_id=$1 AND user_id=$2
    ON CONFLICT (user_id) DO UPDATE SET last_touch=excluded.last_touch,last_browser=excluded.last_browser,updated_at=now()
    WHERE excluded.last_touch->>'timestamp' > existing.last_touch->>'timestamp'
      AND (excluded.last_touch->>'referrer' <> '' OR excluded.last_touch ?| array['utm_source','utm_campaign','utm_medium','utm_content','utm_term','gclid','gbraid','wbraid'])`, [browser, userId]);
}

export async function bindMarketingSession(stored: StoredConsent, userId: number, created: boolean, login = false) {
  await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [stored.browserId]);
    if (!await verify(client, stored)) return;
    if (created) {
      const touch = cleanTouch({path:'/signup'}, false, '');
      await client.query(`INSERT INTO racingcoach."MarketingVisitors" AS visitor
        (browser_id, consent_id, first_touch, last_touch) VALUES ($1,$2,$3,$3)
        ON CONFLICT (browser_id) DO UPDATE SET user_id=NULL, consent_id=$2, first_touch=$3,
          last_touch=$3, client_id=NULL, session_id=NULL, country=NULL, updated_at=now()
        WHERE visitor.user_id IS NOT NULL AND visitor.user_id <> $4`,
      [stored.browserId, stored.recordId, touch, userId]);
    }
    await bind(client, stored.browserId, userId);
    if (created) await insertEvent(client, { userId, name: 'sign_up', key: `signup:${userId}`, transactionId: crypto.randomUUID() }, stored.browserId);
    // Each sign-in of an existing account is its own login; never a sign_up, and never sent to Google Ads
    else if (login) await insertEvent(client, { userId, name: 'login', key: `login:${userId}:${crypto.randomUUID()}` }, stored.browserId);
  });
}

const financial = ['purchase', 'subscription_renewed', 'subscription_cancelled', 'refund'];

async function insertEvent(client: PoolClient, input: EventInput, browserId?: string) {
  const { userId, key, historical = false } = input;
  let name = input.name;
  const occurredAt = input.occurredAt ?? new Date();
  if (name === 'purchase' || name === 'subscription_renewed') {
    await client.query('SELECT id FROM racingcoach."Users" WHERE id=$1 FOR UPDATE', [userId]);
    const duplicate = await client.query(`SELECT 1 FROM racingcoach."MarketingEvents"
      WHERE event_key=$1 OR (transaction_id=$2 AND name IN ('purchase','subscription_renewed')) LIMIT 1`, [key,input.transactionId]);
    if (duplicate.rowCount) return;
    const previous = await client.query(`SELECT event_key,name,occurred_at FROM racingcoach."MarketingEvents"
      WHERE user_id=$1 AND name IN ('purchase','subscription_renewed') ORDER BY occurred_at,event_key LIMIT 1`, [userId]);
    const first = previous.rows[0];
    if (name === 'purchase' && first) {
      if (first.occurred_at <= occurredAt) name = 'subscription_renewed';
      else if (first.name === 'purchase') await client.query(`UPDATE racingcoach."MarketingEvents" SET name='subscription_renewed',ads_pending=false WHERE event_key=$1`, [first.event_key]);
    }
  }
  const visitor = historical ? null : (await client.query(`SELECT visitor.browser_id,consent.categories->>'marketing'='true' AS ads
    FROM racingcoach."MarketingVisitors" visitor JOIN racingcoach."CookieConsents" consent ON consent.id=visitor.consent_id
    WHERE visitor.user_id=$1 AND ${activeConsent} AND ($4::uuid IS NULL OR visitor.browser_id=$4)
    AND consent.recorded_at <= $5 ORDER BY visitor.updated_at DESC LIMIT 1`,
  [userId, CONSENT_PURPOSES_VERSION, consentReviewDays(), browserId ?? null, occurredAt])).rows[0];
  if (!visitor && !financial.includes(name)) return;
  const ads = !!visitor?.ads && (name === 'purchase' || name === 'sign_up');
  await client.query(`INSERT INTO racingcoach."MarketingEvents"
    (event_key,name,user_id,occurred_at,browser_id,amount_minor,currency,tier,transaction_id,subscription_id,simulator,historical,ga_state,ads_pending)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING`,
  [key, name, userId, occurredAt, visitor?.browser_id, input.amountMinor, input.currency?.toUpperCase(), input.tier,
    input.transactionId, input.subscriptionId, input.simulator, historical, visitor ? 'queued' : 'off', ads]);
}

export async function recordMarketingEvent(input: EventInput) {
  await ensureUserSchema();
  await transaction(client => insertEvent(client, input));
}

export async function recordBrowserEvent(input: EventInput) {
  const { current, stored } = await getConsentState();
  if (!current || !stored?.choices.analytics) return;
  await ensureUserSchema();
  await transaction(async client => {
    if (await verify(client, stored)) await insertEvent(client, input, stored.browserId);
  });
}

export async function milestone(userId: number, name: 'collector_connected' | 'first_ai_debrief' | 'first_lap_uploaded', simulator?: string) {
  try {
    await recordMarketingEvent({ userId, name, key: `${name}:${userId}`, simulator });
  } catch { console.error('Unable to record marketing milestone:', name); }
}

export async function recordVisit(stored: StoredConsent, userId: number | null, country: string | null, input: Record<string,unknown>, host: string) {
  await ensureUserSchema();
  return transaction(async client => {
    const browser = stored.browserId;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [browser]);
    const consent = await verify(client, stored);
    if (!consent) return [];
    const touch = cleanTouch(input, !!consent.marketing, host);
    const visitKey = `visit:${input.visitId}`;
    const inserted = await client.query(`INSERT INTO racingcoach."MarketingEvents" (event_key,name,browser_id,user_id)
      VALUES ($1,'visit',$2,$3) ON CONFLICT DO NOTHING`, [visitKey, browser, userId]);
    const clientId = typeof input.clientId === 'string' && /^\d{1,20}\.\d{1,20}$/.test(input.clientId) ? input.clientId : null;
    const session = typeof input.sessionId === 'string' && /^\d{1,15}$/.test(input.sessionId) ? input.sessionId : null;
    await client.query(`INSERT INTO racingcoach."MarketingVisitors" AS existing
      (browser_id,consent_id,user_id,first_touch,last_touch,country,client_id,session_id) VALUES ($1,$2,$3,$4,$4,$5,$6,$7)
      ON CONFLICT (browser_id) DO UPDATE SET consent_id=$2,updated_at=now(),
        client_id=coalesce($6,existing.client_id),session_id=coalesce($7,existing.session_id),
        first_touch=CASE WHEN existing.user_id IS NOT NULL AND existing.user_id IS DISTINCT FROM $3 THEN $4 ELSE existing.first_touch END,
        last_touch=CASE WHEN $8 OR (existing.user_id IS NOT NULL AND existing.user_id IS DISTINCT FROM $3) THEN $4 ELSE existing.last_touch END,
        user_id=$3,country=coalesce($5,existing.country)`,
    [browser,stored.recordId,userId,JSON.stringify(touch),country,clientId,session,!!inserted.rowCount && isAcquisition(touch)]);
    if (!userId) {
      // A visitor not signed in (most ad traffic): the pricing view is the browser's, tied to the account by bind()
      // if they sign up or log in later, and sent to GA4 once the visit has its client ID
      if (touch.landing === '/pricing' && inserted.rowCount) {
        await client.query(`INSERT INTO racingcoach."MarketingEvents" (event_key,name,browser_id,ga_state)
          VALUES ($1,'view_pricing',$2,'queued') ON CONFLICT DO NOTHING`, [`pricing:${visitKey}`, browser]);
      }
      return [];
    }
    await bind(client, browser, userId);
    if (touch.landing === '/pricing' && inserted.rowCount) {
      await insertEvent(client, { userId, name: 'view_pricing', key: `pricing:${visitKey}` }, browser);
    }
    if (!consent.marketing || !process.env.NEXT_PUBLIC_GOOGLE_ADS_ID) return [];
    const { rows } = await client.query(`UPDATE racingcoach."MarketingEvents" SET ads_pending=false
      WHERE user_id=$1 AND browser_id=$2 AND ads_pending AND occurred_at > now()-interval '30 days'
      RETURNING name,transaction_id,amount_minor,currency,event_key`, [userId,browser]);
    return rows.map(row => ({ name: row.name, transactionId: row.transaction_id ?? `signup-${stored.recordId}`,
      ...(row.currency ? { currency: row.currency, value: majorUnits(Number(row.amount_minor),row.currency) } : {}) }));
  });
}

export async function withdrawMarketingConsent(browserId: string, analytics: boolean, marketing: boolean) {
  if (analytics && marketing) return;
  await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [browserId]);
    await client.query(`UPDATE racingcoach."MarketingEvents" SET ads_pending=false,
      browser_id=CASE WHEN $2 THEN browser_id END, ga_state=CASE WHEN NOT $2 AND ga_state='queued' THEN 'off' ELSE ga_state END
      WHERE browser_id=$1`, [browserId,analytics]);
    for (const [table, clause] of [['MarketingVisitors','browser_id=$1'], ['MarketingAttribution','first_browser=$1 OR last_browser=$1']]) {
      const statement = analytics
        ? `UPDATE racingcoach."${table}" SET first_touch=first_touch - '{gclid,gbraid,wbraid}'::text[],last_touch=last_touch - '{gclid,gbraid,wbraid}'::text[]`
        : `DELETE FROM racingcoach."${table}"`;
      await client.query(`${statement} WHERE ${clause}`, [browserId]);
    }
  });
}
