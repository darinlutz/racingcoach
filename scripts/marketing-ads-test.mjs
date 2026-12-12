import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from 'pg';
import { csvHeader, fetchAds, parseAdsCsv } from '../src/lib/marketing/adsReport.ts';
import { MARKETING_ADS_SCHEMA, SAVE_ADS } from '../src/lib/marketing/adsSchema.ts';

const line = '2026-03-01,123,"Fast, ""now""",USD,1230000,300,9,8,0.25';
const csv = `${csvHeader}\r\n${line}`;

test('CSV keeps quoted names, exact micros and fractional conversions', () => {
  const [row] = parseAdsCsv(`\uFEFF${csv}\r\n`);
  assert.equal(row.campaign_name, 'Fast, "now"');
  assert.equal(row.spend_micros, '1230000');
  assert.equal(row.conversions, '0.25');
});

test('reject malformed, oversized and duplicate campaign-days before writing', () => {
  for (const invalid of [csvHeader, csv + ',extra', csv + '\n' + line, csv.replace('03-01', '02-30'),
    csv.replace('1230000', '9223372036854775808'), csv.replace('USD', 'US'), csv.replace('300', '-1'),
    csv.replace('"Fast', 'Fast'), csv.replace('0.25', 'NaN'), csv.replace('300', 'abc')]) {
    assert.throws(() => parseAdsCsv(invalid), /Expected|Invalid|Duplicate/);
  }
});

const config = { customer: '1234567890', manager: '1111111111', developer: 'dev', oauth: {
  client_id: 'id', client_secret: 'secret', refresh_token: 'refresh', grant_type: 'refresh_token',
} };

test('refreshes OAuth and follows Google Ads pages with a stable account-local query', async () => {
  let firstQuery;
  const report = await fetchAds(config, async (url, request) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      assert.deepEqual(Object.fromEntries(request.body), config.oauth);
      return Response.json({ access_token: 'access' });
    }
    assert.match(url, /customers\/1234567890\/googleAds:search$/);
    assert.equal(request.headers.Authorization, 'Bearer access');
    assert.equal(request.headers['login-customer-id'], config.manager);
    assert.equal(request.headers['developer-token'], config.developer);
    const { query, pageToken } = JSON.parse(request.body);
    if (query.includes('FROM customer')) return Response.json({ results: [{ customer: { currencyCode: 'EUR', timeZone: 'Europe/Berlin' } }] });
    assert.match(query, /metrics.video_trueview_views/);
    if (pageToken) {
      assert.equal(pageToken, 'next');
      assert.equal(query, firstQuery);
    } else firstQuery = query;
    return Response.json({ nextPageToken: pageToken ? undefined : 'next', results: [{
      campaign: { id: pageToken ? '2' : '1', name: 'Race' }, segments: { date: query.split("'")[1] },
      metrics: { costMicros: '9007199254740993', videoTrueviewViews: '10', conversions: 1.25 },
    }] });
  });
  assert.equal(report.rows.length, 2);
  assert.equal(report.rows[1].currency, 'EUR');
  assert.equal(report.rows[1].video_views, '10');
  assert.equal(report.rows[1].clicks, '0');
  assert.equal(report.rows[1].spend_micros, '9007199254740993');
  assert.equal(Date.parse(report.end) - Date.parse(report.start), 30 * 86400000);
});

test('OAuth failures never echo provider response bodies', async () => {
  await assert.rejects(fetchAds(config, async () => new Response('secret', { status: 401 })),
    error => error.message.includes('401') && !error.message.includes('secret'));
});

test('repeat imports, API precedence and removal only within the report window', { skip: !process.env.ADS_TEST_DATABASE }, async () => {
  const client = new Client({ host: '/tmp', database: process.env.ADS_TEST_DATABASE });
  await client.connect();
  try {
    await client.query(MARKETING_ADS_SCHEMA[0].replace('CREATE TABLE IF NOT EXISTS racingcoach.', 'CREATE TEMP TABLE '));
    const save = (rows, origin) => client.query(SAVE_ADS.replaceAll('racingcoach.', 'pg_temp.'),
      [JSON.stringify(rows), origin, '2026-03-01', '2026-03-31']);
    const [row] = parseAdsCsv(csv);
    await save([row, { ...row, campaign_id: '456' }], 'csv');
    await save([row], 'csv');
    const api = { ...row, clicks: '12' };
    await save([api, { ...api, day: '2026-02-28' }, { ...api, day: '2026-03-02' }], 'api');
    await save([api], 'api');
    assert.equal((await save([row], 'csv')).rowCount, 0);
    const result = await client.query('SELECT origin, clicks FROM pg_temp."MarketingAds" ORDER BY day, campaign_id');
    assert.deepEqual(result.rows, [{ origin: 'api', clicks: '12' }, { origin: 'api', clicks: '12' }, { origin: 'csv', clicks: '9' }]);
  } finally {
    await client.end();
  }
});
