import { MARKETING_ADS_SCHEMA } from './adsSchema';

export const MARKETING_SCHEMA = [
  ...MARKETING_ADS_SCHEMA,
  `CREATE TABLE IF NOT EXISTS racingcoach."MarketingVisitors" (
    browser_id uuid PRIMARY KEY, consent_id uuid NOT NULL,
    user_id integer REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    first_touch jsonb NOT NULL, last_touch jsonb NOT NULL,
    client_id text, session_id text, country text, updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS marketing_visitors_account ON racingcoach."MarketingVisitors"(user_id,updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS racingcoach."MarketingAttribution" (
    user_id integer PRIMARY KEY REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    first_touch jsonb NOT NULL,last_touch jsonb NOT NULL,first_browser uuid NOT NULL,last_browser uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."MarketingEvents" (
    event_key text PRIMARY KEY, name text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(),
    user_id integer REFERENCES racingcoach."Users"(id) ON DELETE CASCADE, browser_id uuid,
    amount_minor bigint, currency text, tier text, transaction_id text, subscription_id text, simulator text,
    ga_state text NOT NULL DEFAULT 'off', attempts integer NOT NULL DEFAULT 0, retry_at timestamptz DEFAULT now(),
    ads_pending boolean NOT NULL DEFAULT false, historical boolean NOT NULL DEFAULT false
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS marketing_invoice_once ON racingcoach."MarketingEvents"(transaction_id)
    WHERE name IN ('purchase','subscription_renewed') AND transaction_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS marketing_one_purchase ON racingcoach."MarketingEvents"(user_id) WHERE name='purchase'`,
  `CREATE INDEX IF NOT EXISTS marketing_by_user ON racingcoach."MarketingEvents"(user_id,name,occurred_at)`,
  `CREATE INDEX IF NOT EXISTS marketing_by_time ON racingcoach."MarketingEvents"(occurred_at,name)`,
  `CREATE INDEX IF NOT EXISTS marketing_by_browser ON racingcoach."MarketingEvents"(browser_id,occurred_at) WHERE browser_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS marketing_outbox ON racingcoach."MarketingEvents"(retry_at) WHERE ga_state='queued'`,
  `CREATE INDEX IF NOT EXISTS marketing_consent_latest ON racingcoach."CookieConsents"(browser_id,recorded_at DESC)`,
];
