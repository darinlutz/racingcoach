export const MARKETING_ADS_SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS racingcoach."MarketingAds" (
    day date NOT NULL, campaign_id text NOT NULL, campaign_name text NOT NULL, currency text NOT NULL,
    spend_micros bigint NOT NULL, impressions bigint NOT NULL, clicks bigint NOT NULL, video_views bigint NOT NULL,
    conversions numeric NOT NULL, origin text NOT NULL CHECK (origin IN ('api', 'csv')),
    PRIMARY KEY (day, campaign_id)
  )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."MarketingAdsSync" (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    last_sync timestamptz, last_import timestamptz, last_error text, last_attempt timestamptz
  )`,
];

export const SAVE_ADS = `
  WITH incoming AS (
    SELECT * FROM jsonb_to_recordset($1::jsonb) AS report(
      day date, campaign_id text, campaign_name text, currency text, spend_micros bigint,
      impressions bigint, clicks bigint, video_views bigint, conversions numeric)
  ), removed AS (
    DELETE FROM racingcoach."MarketingAds" old
    WHERE $2 = 'api' AND old.origin = 'api' AND old.day BETWEEN $3 AND $4
      AND NOT EXISTS (SELECT FROM incoming WHERE day = old.day AND campaign_id = old.campaign_id)
  )
  INSERT INTO racingcoach."MarketingAds" AS existing
    (day, campaign_id, campaign_name, currency, spend_micros, impressions, clicks, video_views, conversions, origin)
  SELECT incoming.*, $2 FROM incoming ORDER BY day, campaign_id
  ON CONFLICT (day, campaign_id) DO UPDATE SET
    campaign_name = excluded.campaign_name, currency = excluded.currency, spend_micros = excluded.spend_micros,
    impressions = excluded.impressions, clicks = excluded.clicks, video_views = excluded.video_views,
    conversions = excluded.conversions, origin = excluded.origin
  WHERE existing.origin = 'csv' OR excluded.origin = 'api'`;
