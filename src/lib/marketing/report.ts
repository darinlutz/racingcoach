import { query } from '../db';
import { ensureUserSchema } from '../users';
import { aiCostUsd } from '../spendRules';
import { adsStatus } from './ads';
import { majorUnits, sourceOf, type Touch } from './rules';
import { divide, economics, monthlyAmount, type parseRange } from './metrics';
import type { MarketingReport } from './reportTypes';

type Account = {
  id: number; registered: Date; country: string; tier: string; first: Touch | null; last: Touch | null;
  connected: Date | null; uploaded: Date | null; debrief: Date | null; paid: Date | null; renewed: Date | null;
  simulator: string | null; gross: string; refunds: string; lifetime: string; purchases: number; renewals: number;
  cancellations: number; buyer: boolean; signed: Date | null; browser: string | null;
};
type Campaign = { id: string; title: string; origin: string; cost: string; impressions: string; clicks: string; views: string; conversions: string };
type Subscription = { id: number; start_date: Date; ended_at: Date | null; amount: number; billing_interval: string; periods: number; status: string };
type Visit = { browser: string; id: number | null; visited: Date; first: Touch | null; country: string | null };
type Range = NonNullable<ReturnType<typeof parseRange>>;

const accountSql = `WITH totals AS (
  SELECT user_id,
    min(occurred_at) FILTER (WHERE name='collector_connected') connected,
    min(occurred_at) FILTER (WHERE name='first_lap_uploaded') uploaded,
    max(simulator) FILTER (WHERE name='first_lap_uploaded') simulator,
    min(occurred_at) FILTER (WHERE name='first_ai_debrief') debrief,
    min(occurred_at) FILTER (WHERE name='sign_up') signed,
    max(browser_id::text) FILTER (WHERE name='sign_up') browser,
    min(occurred_at) FILTER (WHERE name='purchase') paid,
    min(occurred_at) FILTER (WHERE name='subscription_renewed') renewed,
    sum(amount_minor) FILTER (WHERE name IN ('purchase','subscription_renewed') AND occurred_at >= $1) gross,
    sum(amount_minor) FILTER (WHERE name='refund' AND occurred_at >= $1) refunds,
    sum(CASE WHEN name='refund' THEN -amount_minor ELSE amount_minor END) FILTER (WHERE name IN ('purchase','subscription_renewed','refund')) lifetime,
    bool_or(name IN ('purchase','subscription_renewed')) buyer,
    count(*) FILTER (WHERE name='purchase' AND occurred_at >= $1)::int purchases,
    count(*) FILTER (WHERE name='subscription_renewed' AND occurred_at >= $1)::int renewals,
    count(*) FILTER (WHERE name='subscription_cancelled' AND occurred_at >= $1)::int cancellations
  FROM racingcoach."MarketingEvents" WHERE occurred_at < $2 AND user_id IS NOT NULL AND name <> 'visit'
    AND (currency IS NULL OR currency=$3) GROUP BY user_id
) SELECT account.id,account.created_at registered,coalesce(account.country,'Unknown') country,account.membership_level tier,
  attribution.first_touch - '{gclid,gbraid,wbraid}'::text[] AS first,
  attribution.last_touch - '{gclid,gbraid,wbraid}'::text[] AS last, totals.*
  FROM racingcoach."Users" account LEFT JOIN totals ON totals.user_id=account.id
  LEFT JOIN racingcoach."MarketingAttribution" attribution ON attribution.user_id=account.id WHERE account.created_at < $2`;

function sum<Row>(rows: Row[], value: (row: Row) => number) {
  return rows.reduce((total,row) => total + value(row), 0);
}
const integer = (amount: number) => amount.toLocaleString('en-US', { maximumFractionDigits: 2 });
const pct = (ratio: number | null) => ratio === null ? '—' : `${integer(100 * ratio)}%`;
const date = (value?: Date | string | null) => value ? new Date(value).toISOString().slice(0,10) : '—';
const distinct = (values: (string | null | undefined)[]) => [...new Set(values.filter((value): value is string => !!value))].sort();

export async function marketingReport(range: Range, params: URLSearchParams): Promise<MarketingReport> {
  await ensureUserSchema();
  const { start,end,from,to,currency,days } = range;
  const [accounts, visits, campaigns, subscriptions, costs, events, currencies, status] = await Promise.all([
    query<Account>(accountSql,[start,end,currency]),
    query<Visit>(`SELECT event.browser_id browser,event.user_id id,min(event.occurred_at) visited,
      visitor.first_touch - '{gclid,gbraid,wbraid}'::text[] AS first,visitor.country FROM racingcoach."MarketingEvents" event
      LEFT JOIN racingcoach."MarketingVisitors" visitor USING(browser_id)
      WHERE event.name='visit' AND event.occurred_at >= $1 AND event.occurred_at < $2 AND event.browser_id IS NOT NULL
      GROUP BY event.browser_id,event.user_id,visitor.first_touch,visitor.country`, [start,end]),
    query<Campaign>(`SELECT campaign_id id,(array_agg(campaign_name ORDER BY day DESC))[1] title,
      string_agg(DISTINCT upper(origin),', ') origin,sum(spend_micros) cost,sum(impressions) impressions,
      sum(clicks) clicks,sum(video_views) views,sum(conversions) conversions FROM racingcoach."MarketingAds"
      WHERE day BETWEEN $1 AND $2 AND currency=$3 GROUP BY campaign_id ORDER BY sum(spend_micros) DESC`, [from,to,currency]),
    query<Subscription>(`SELECT user_id id,paid.first_paid AS start_date,ended_at,coalesce(current_amount,original_amount) amount,
      billing_interval,coalesce(billing_interval_count,1) periods,status FROM racingcoach."StripeSubscriptions"
      JOIN (SELECT subscription_id,min(occurred_at) first_paid FROM racingcoach."MarketingEvents"
        WHERE name IN ('purchase','subscription_renewed') AND occurred_at<$2 AND currency=$1 GROUP BY subscription_id
      ) paid ON paid.subscription_id=stripe_subscription_id
      WHERE livemode AND user_id IS NOT NULL AND upper(currency)=$1`, [currency,end]),
    query<{id:number;model:string;input:string;cached:string;output:string}>(`SELECT user_id id,model,sum(input_tokens) input,
      sum(cached_input_tokens) cached,sum(output_tokens) output FROM racingcoach."AiUsage"
      WHERE user_id IS NOT NULL AND occurred_at<$1 AND model IS NOT NULL GROUP BY user_id,model`, [end]),
    query<{id:number;name:string;state:string;total:string;latest:Date}>(`SELECT user_id id,name,ga_state state,count(*) total,max(occurred_at) latest
      FROM racingcoach."MarketingEvents" WHERE occurred_at >= $1 AND occurred_at < $2 AND name <> 'visit'
      AND (currency=$3 OR currency IS NULL) GROUP BY user_id,name,ga_state`, [start,end,currency]),
    query<{code:string}>(`SELECT DISTINCT currency code FROM racingcoach."MarketingAds" UNION SELECT DISTINCT currency FROM racingcoach."MarketingEvents" WHERE currency IS NOT NULL`),
    adsStatus(),
  ]);
  const moneyFormat = new Intl.NumberFormat('en-US',{ style:'currency',currency });
  const money = (value: number | null) => value === null ? '—' : moneyFormat.format(value);
  const major = (minor: string | number) => majorUnits(Number(minor),currency);
  const campaignIds = new Map(campaigns.map(campaign => [campaign.id,campaign.id]));
  for (const campaign of campaigns) {
    if (campaigns.filter(other => other.title === campaign.title).length === 1 && !campaignIds.has(campaign.title)) campaignIds.set(campaign.title,campaign.id);
  }
  const campaignOf = (touch: Touch | null) => campaignIds.get(touch?.utm_campaign ?? '') ?? (touch?.utm_campaign || 'Unattributed');
  const match = (key:string,value:string | null) => !params.get(key) || params.get(key) === value;
  const matches = (first:Touch | null,country:string,tier:string | null,simulator:string | null) =>
    match('campaign',campaignOf(first)) && match('source',sourceOf(first)) && match('country',country) && match('tier',tier) && match('simulator',simulator);
  const selected = accounts.filter(account => matches(account.first,account.country,account.tier,account.simulator));
  const selectedIds = new Set(selected.map(account => account.id));
  const cohort = selected.filter(account => account.registered >= start);
  const browserVisits = visits.filter(visit => visit.id ? selectedIds.has(visit.id) : matches(visit.first,visit.country || 'Unknown',null,null));
  const visitors = new Set(browserVisits.map(visit => visit.browser)).size;
  const adsAvailable = !['country','source','tier','simulator'].some(key => params.get(key));
  const ads = adsAvailable ? campaigns.filter(row => match('campaign',row.id)) : [];
  const spend = ads.length ? sum(ads,row => Number(row.cost)) / 1e6 : null;
  const clicks = sum(ads,row => Number(row.clicks));
  const impressions = sum(ads,row => Number(row.impressions));
  const paid = selected.filter(account => account.buyer);
  const payingIds = new Set(paid.map(account => account.id));
  const gross = sum(paid,account => major(account.gross));
  const refunds = sum(selected,account => major(account.refunds));
  const acquired = paid.filter(account => account.purchases).length;
  const subs = subscriptions.filter(row => selectedIds.has(row.id));
  const starting = subs.filter(row => row.start_date < start && (!row.ended_at || row.ended_at >= start));
  const lost = starting.filter(row => row.ended_at && row.ended_at < end).length;
  const active = subs.filter(row => (!row.ended_at || row.ended_at >= end) && (row.ended_at || row.status === 'active'));
  const mrr = sum(active,row => monthlyAmount(major(row.amount),row.billing_interval,row.periods));
  const lifetimeNet = sum(paid,account => major(account.lifetime));
  const ai = aiCostUsd(costs.filter(row => payingIds.has(row.id)).map(row => ({model:row.model,inputTokens:Number(row.input),cachedInputTokens:Number(row.cached),outputTokens:Number(row.output)})));
  const variable = Number(process.env.MARKETING_VARIABLE_COST_PERCENT ?? 0);
  const variableCosts = currency === 'USD' && variable >= 0 && variable <= 100 ? ai + Math.max(0,lifetimeNet) * variable / 100 : null;
  const stats = economics({spend,acquired,net:gross-refunds,payers:paid.filter(account => account.purchases || account.renewals).length,
    lifetimeNet,lifetimeCustomers:paid.length,mrr,active:new Set(active.map(row => row.id)).size,starting:starting.length,lost,days,variableCosts});
  const attributed = cohort.filter(account => account.signed);
  const activation = (key:'connected'|'uploaded'|'debrief') => pct(divide(attributed.filter(account => account[key]).length,attributed.length));
  const metric = (label:string,value:string,detail:string) => ({label,value,detail});
  const adNote = !adsAvailable ? 'No ad breakdown for these filters' : ads.length ? distinct(ads.map(row => row.origin)).join(' · ') : 'No campaign data in this currency and period';
  const overview = [
    metric('Advertising spend',money(spend),adNote),metric('Impressions',ads.length ? integer(impressions) : '—',adNote),
    metric('Video views',ads.length ? integer(sum(ads,row => Number(row.views))) : '—','Google Ads TrueView views'),
    metric('Website visitors',integer(visitors),'Unique consenting browsers'),metric('Cost per click',money(spend === null ? null : divide(spend,clicks)),`${integer(clicks)} reported clicks`),
    metric('Click-through rate',pct(divide(clicks,impressions)),'Clicks / impressions'),metric('Account registrations',integer(cohort.length),`${attributed.length} measured signups with consent`),
    metric('Cost per registration',money(spend === null ? null : divide(spend,cohort.length)),'Blended spend / registrations'),
    metric('Collector connection rate',activation('connected'),'Share of measured signups connected by range end'),
    metric('First telemetry upload rate',activation('uploaded'),'Share of measured signups with a saved lap'),
    metric('First AI debrief rate',activation('debrief'),'Share of measured signups with a successful debrief'),
    metric('Paid subscription conversion rate',pct(divide(cohort.filter(account => account.paid).length,cohort.length)),'Registration cohort paid by range end'),
    metric('Customer acquisition cost',money(stats.cac),`Blended spend / ${acquired} first-time payers; renewals excluded`),
    metric('Monthly recurring revenue',money(mrr),'Range-end subscriptions at latest known recurring prices; estimated for past periods'),
    metric('Average revenue per customer',money(stats.arpc),'Net receipts / distinct paying customers in period'),
    metric('Observed lifetime revenue',money(stats.observed),'Cumulative net Stripe receipts per paying account through range end'),
    metric('Projected lifetime value',money(stats.projected),'Monthly recurring revenue per active payer / normalized monthly churn; requires positive churn'),
    metric('Gross-profit-adjusted LTV / CAC',stats.ratio === null ? '—' : `${integer(stats.ratio)}×`,`Estimated margin ${pct(stats.margin)}; token costs and configured variable costs, USD only`),
    metric('Acquisition payback',stats.payback === null ? '—' : `${integer(stats.payback)} mo`,'CAC / estimated gross profit per active customer per month'),
    metric('Subscription churn',pct(stats.churn),`${lost} of ${starting.length} opening subscriptions ended`),
    metric('Net subscription revenue',money(gross-refunds),`${money(gross)} paid less ${money(refunds)} refunded`),
  ];
  const seen = new Map(browserVisits.map(visit => [`${visit.browser}:${visit.id}`,visit.visited]));
  const stages = Array.from({length:5},() => new Set<string>());
  for (const account of attributed) {
    const visited = seen.get(`${account.browser}:${account.id}`);
    if (!account.browser || !visited || !account.signed || visited > account.signed) continue;
    const activated = [account.connected,account.uploaded].filter((value):value is Date => !!value).sort((left,right) => +left - +right)[0];
    let previous = visited;
    for (const [index,time] of [account.signed,activated,account.debrief,account.paid,account.renewed].entries()) {
      if (!time || time < previous) break;
      stages[index].add(account.browser);
      previous = time;
    }
  }
  const funnel = ['Advertising impressions','Website visits','Account registration','Collector connected or lap uploaded','First AI debrief','Paid subscription','Subscription renewal'].map((label,index) => {
    const count = index === 0 ? (ads.length ? impressions : null) : index === 1 ? visitors : stages[index-2].size;
    const conversion = index < 2 ? null : divide(count!,index === 2 ? visitors : stages[index-3].size);
    return { label,count,detail: index === 0 ? `Aggregate only · ${adNote}` : index === 1 ? 'Distinct consenting browsers; no impression-level link' : 'Distinct browsers completing every preceding site step in order within the range',
      conversion:conversion === null ? null : conversion*100,abandonment:conversion === null ? null : (1-conversion)*100 };
  });
  const groups = (key:(account:Account)=>string) => {
    const result = new Map<string,Account[]>();
    for (const account of selected) {
      if (account.registered < start && !account.purchases && !account.renewals && !account.refunds && !account.cancellations) continue;
      const label = key(account);
      if (!result.has(label)) result.set(label,[]);
      result.get(label)!.push(account);
    }
    return result;
  };
  const byCampaign = groups(account => campaignOf(account.first));
  const net = (rows:Account[]) => sum(rows,row => major(row.gross)-major(row.refunds));
  const registered = (rows:Account[]) => rows.filter(row => row.registered >= start).length;
  const campaignRows = distinct([...byCampaign.keys(),...ads.map(row => row.id)]).map(id => {
    const ad = ads.find(row => row.id === id);
    const rows = byCampaign.get(id) ?? [];
    const cost = ad ? Number(ad.cost)/1e6 : null;
    const buyers = sum(rows,row => Number(row.purchases));
    return [ad ? `${ad.title} · ${id}` : id,ad?.origin ?? '—',money(cost),...[ad?.impressions,ad?.clicks,ad?.views,ad?.conversions].map(value => value ? integer(Number(value)) : '—'),
      integer(registered(rows)),integer(buyers),money(cost === null ? null : divide(cost,buyers)),money(net(rows)),pct(cost ? (net(rows)-cost)/cost : null)];
  });
  const breakdown = (rows:Account[]) => [integer(registered(rows)),integer(sum(rows,row => Number(row.purchases))),integer(sum(rows,row => Number(row.renewals))),
    integer(sum(rows,row => Number(row.cancellations))),money(sum(rows,row => major(row.gross))),money(sum(rows,row => major(row.refunds))),money(net(rows))];
  const columns = ['Registrations','New payers','Renewals','Ended','Gross','Refunds','Net'];
  const eventGroups = new Map<string,{count:number;latest:Date}>();
  for (const row of events) {
    if (!selectedIds.has(row.id)) continue;
    const key = `${row.name} · ${row.state}`;
    const entry = eventGroups.get(key) ?? {count:0,latest:row.latest};
    entry.count += Number(row.total);
    if (entry.latest < row.latest) entry.latest = row.latest;
    eventGroups.set(key,entry);
  }
  const touchText = (touch:Touch|null) => touch ? [sourceOf(touch),touch.utm_medium,touch.utm_campaign,touch.utm_content,touch.utm_term].filter(Boolean).join(' / ') : 'Unattributed';
  return {
    overview,funnel,
    filters:{ campaign:distinct([...campaigns.map(row=>row.id),...accounts.map(row=>campaignOf(row.first)),...visits.map(row=>campaignOf(row.first))]),
      source:distinct([...accounts.map(row=>sourceOf(row.first)),...visits.map(row=>sourceOf(row.first))]),country:distinct([...accounts.map(row=>row.country),...visits.map(row=>row.country)]),
      tier:distinct(accounts.map(row=>row.tier)),simulator:distinct(accounts.map(row=>row.simulator)),currency:distinct(['USD',...currencies.map(row=>row.code)]) },
    tables:{
      campaigns:{ columns:['Campaign','Ad data','Spend','Impressions','Clicks','Video views','Ads conversions','Registrations','New payers','CAC','Net revenue','Revenue ROI'],rows:campaignRows,
        note:'First-touch utm_campaign matched by Google campaign ID or unique exact name. Ads conversions are provider-reported, not Stripe sales. ROI excludes service costs. Ad days use the Ads account timezone.' },
      customers:{ columns:['Account','Registered','Country','Current tier','First touch','First date','Landing','Referrer','Last touch','Last date','First paid','Lifetime net'],
        rows:cohort.sort((left,right)=>+right.registered-+left.registered).slice(0,500).map(row=>[`#${row.id}`,date(row.registered),row.country,row.tier,touchText(row.first),date(row.first?.timestamp),row.first?.landing||'—',row.first?.referrer||'—',touchText(row.last),date(row.last?.timestamp),date(row.paid),money(major(row.lifetime))]),
        note:'Latest 500 registrations in range. Source / medium / campaign / content / term. First touch is fixed; last qualifying touch is current. No raw ad IDs.' },
      revenue:{columns:['Source · campaign',...columns],rows:[['Total',...breakdown(selected)],...[...groups(row=>`${sourceOf(row.first)} · ${campaignOf(row.first)}`)].map(([label,rows])=>[label,...breakdown(rows)])],
        note:`Live Stripe payments by first touch, ${currency}. Revenue ROI: ${pct(spend ? (gross-refunds-spend)/spend : null)}. Estimated cumulative payer AI cost: ${currency==='USD'?money(ai):'—'}. Backfill with Subscribers → Sync from Stripe.`},
      geography:{columns:['Account country',...columns],rows:[...groups(row=>row.country)].map(([label,rows])=>[label,...breakdown(rows)]),note:'Self-reported account country; no impression-level location or spend allocation.'},
      events:{columns:['Event · GA4 delivery','Events','Last occurrence (UTC)'],rows:[...eventGroups].map(([label,entry])=>[label,integer(entry.count),entry.latest.toISOString()]),
        note:'Submitted means Google acknowledged the HTTP request, not that it validated the event. Off includes historical imports and financial events without analytics consent.'},
    },
    configuration:{'GA4 web stream':process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID || 'Not configured','GA4 server delivery':process.env.GA4_API_SECRET ? 'Secret configured' : 'Missing GA4_API_SECRET',
      'Google Ads tag':process.env.NEXT_PUBLIC_GOOGLE_ADS_ID || 'Not configured','Purchase conversion':process.env.NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL ? 'Configured':'Not configured',
      'Signup conversion':process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL ? 'Configured':'Not configured','Google Ads reporting':status.configured ? 'Credentials configured · six-hour sync':'Manual CSV only',
      'Last Ads sync':status.lastSync||'Never','Last import':status.lastImport||'Never','Sync error':status.lastError||'None recorded',
      'Other variable costs':`${variable}% of net receipts`,'Consent':'Explicit analytics opt-in; advertising requires both choices. Personalization disabled.'},
  };
}
