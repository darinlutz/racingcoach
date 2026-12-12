import { z } from 'zod';

export const csvHeader = 'day,campaign_id,campaign_name,currency,spend_micros,impressions,clicks,video_views,conversions';
export class AdsError extends Error {}

const count = z.string().refine(value => /^\d{1,19}$/.test(value) && BigInt(value) <= BigInt('9223372036854775807'));
const record = z.object({
  day: z.iso.date().refine(value => !value.startsWith('0000')),
  campaign_id: z.string().regex(/^[1-9]\d{0,18}$/),
  campaign_name: z.string().trim().min(1).max(500).refine(value => !value.includes('\0')),
  currency: z.string().regex(/^[A-Z]{3}$/),
  spend_micros: count, impressions: count, clicks: count, video_views: count,
  conversions: z.union([z.number(), z.string().regex(/^\d{1,18}(?:\.\d{1,20})?$/)]),
});
type AdRow = z.infer<typeof record>;

export function parseAdsCsv(csv: string): AdRow[] {
  const [header, ...lines] = csv.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  if (header !== csvHeader || !lines.length) throw new AdsError(`Expected at least one row under ${csvHeader}`);
  const seen = new Set<string>();
  const keys = header.split(',');
  return lines.map((line, index) => {
    const invalid = new AdsError(`Invalid campaign data on CSV line ${index + 2}.`);
    const fields = /(?:"((?:[^"]|"")*)"|([^",]*)),/y;
    const values = keys.map(key => {
      const match = fields.exec(line + ',');
      if (!match) throw invalid;
      return [key, (match[1] ?? match[2]).replaceAll('""', '"').trim()];
    });
    const row = record.safeParse(Object.fromEntries(values));
    if (!row.success || fields.lastIndex !== line.length + 1) throw invalid;
    const id = `${row.data.day}:${row.data.campaign_id}`;
    if (seen.has(id)) throw new AdsError(`Duplicate campaign on CSV line ${index + 2}.`);
    seen.add(id);
    return row.data;
  });
}

export function adsConfig() {
  const env = process.env;
  const customer = env.GOOGLE_ADS_CUSTOMER_ID?.replaceAll('-', '');
  const manager = env.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.replaceAll('-', '');
  const developer = env.GOOGLE_ADS_DEVELOPER_TOKEN;
  const client_id = env.GOOGLE_ADS_CLIENT_ID;
  const client_secret = env.GOOGLE_ADS_CLIENT_SECRET;
  const refresh_token = env.GOOGLE_ADS_REFRESH_TOKEN;
  if (!customer || !/^\d{10}$/.test(customer) || (manager && !/^\d{10}$/.test(manager)) ||
      !developer || !client_id || !client_secret || !refresh_token) return null;
  return { customer, manager, developer, oauth: { client_id, client_secret, refresh_token, grant_type: 'refresh_token' } };
}

const pageSchema = z.object({
  results: z.array(z.unknown()).optional(), nextPageToken: z.string().optional(), fieldMask: z.string().optional(),
}).refine(page => page.results || page.fieldMask).transform(page => ({ ...page, results: page.results ?? [] }));
const campaignRow = z.object({
  segments: z.object({ date: z.string() }), campaign: z.object({ id: z.string(), name: z.string() }),
  metrics: z.object({ costMicros: count.optional(), impressions: count.optional(), clicks: count.optional(),
    videoTrueviewViews: count.optional(), conversions: z.number().optional() }),
});

export async function fetchAds(config: NonNullable<ReturnType<typeof adsConfig>>, send = fetch) {
  const signal = AbortSignal.timeout(90_000);
  const token = await send('https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams(config.oauth), cache: 'no-store', signal,
  });
  if (!token.ok) throw new AdsError(`Google OAuth failed (${token.status}). Check client and refresh token.`);
  const access = z.string().min(1).parse((await token.json()).access_token);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${access}`, 'developer-token': config.developer, 'Content-Type': 'application/json',
  };
  if (config.manager) headers['login-customer-id'] = config.manager;
  async function search(query: string, pageToken?: string) {
    const response = await send(`https://googleads.googleapis.com/v24/customers/${config.customer}/googleAds:search`, {
      method: 'POST', headers, body: JSON.stringify({ query, pageToken }), cache: 'no-store', signal,
    });
    if (!response.ok) throw new AdsError(`Google Ads report failed (${response.status}). Check account access and quota.`);
    return pageSchema.parse(await response.json());
  }
  const account = await search('SELECT customer.currency_code, customer.time_zone FROM customer');
  const { customer } = z.object({ customer: z.object({ currencyCode: z.string(), timeZone: z.string() }) }).parse(account.results[0]);
  const end = new Intl.DateTimeFormat('sv-SE', { timeZone: customer.timeZone }).format(new Date());
  const start = new Date(Date.parse(end) - 30 * 86400000).toISOString().slice(0, 10);
  const query = `SELECT segments.date, campaign.id, campaign.name, metrics.cost_micros, metrics.impressions,
    metrics.clicks, metrics.video_trueview_views, metrics.conversions FROM campaign
    WHERE segments.date BETWEEN '${start}' AND '${end}'`;
  const rows: AdRow[] = [];
  let pageToken: string | undefined;
  do {
    const page = await search(query, pageToken);
    for (const result of page.results) {
      const { segments, campaign, metrics } = campaignRow.parse(result);
      rows.push(record.parse({ day: segments.date, campaign_id: campaign.id, campaign_name: campaign.name,
        currency: customer.currencyCode, spend_micros: metrics.costMicros ?? '0', impressions: metrics.impressions ?? '0',
        clicks: metrics.clicks ?? '0', video_views: metrics.videoTrueviewViews ?? '0', conversions: metrics.conversions ?? 0 }));
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return { rows, start, end };
}
