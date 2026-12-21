import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import pg from 'pg';
import Stripe from 'stripe';
import { cleanTouch, isAcquisition, majorUnits } from '../src/lib/marketing/rules.ts';
import { economics, monthlyAmount, parseRange } from '../src/lib/marketing/metrics.ts';
import { CONSENT_PURPOSES_VERSION } from '../src/lib/cookieConsent.ts';

test('authentication redirects do not manufacture referrals or leak credentials', () => {
  assert.equal(cleanTouch({gclid:'click'},true,'racingcoach.app').utm_source,'google');
  for (const referrer of ['https://accounts.google.com/o/oauth2', 'https://checkout.stripe.com/pay', 'https://racingcoach.app/signup']) {
    const touch = cleanTouch({path:'/login?email=secret', referrer, gclid:'ad',utm_content:'a@example.org'},false,'racingcoach.app');
    assert.equal(touch.landing, '/login');
    assert.equal(isAcquisition(touch),false);
    assert.equal(touch.gclid,undefined);
  }
});

test('revenue, monthly normalization and acquisition ratios have explicit units and missing denominators', () => {
  assert.equal(monthlyAmount(120,'year',1),10);
  assert.equal(majorUnits(599,'USD'),5.99);
  assert.equal(majorUnits(599,'JPY'),599);
  const input = {spend:100,acquired:5,net:120,payers:6,lifetimeNet:600,lifetimeCustomers:10,mrr:200,active:10,starting:10,lost:1,days:30.4375,variableCosts:120};
  const result = economics(input);
  assert.equal(result.observed,60);
  assert.equal(result.cac,20);
  assert.equal(result.arpc,20);
  assert.equal(result.payback,1.25);
  assert.equal(Math.round(result.ratio),8);
  assert.equal(economics({...input,lost:0}).projected,null);
  assert.equal(economics({...input,acquired:0}).cac,null);
  assert.equal(parseRange(new URLSearchParams('from=2026-02-30&to=2026-03-01')),null);
});

const url = process.env.MARKETING_TEST_DATABASE_URL;
const local = url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname) && /test/i.test(new URL(url).pathname);
test('Postgres registration, OAuth return, acquisition funnel, signed webhook replay, consent and deletion', {skip:!local}, async () => {
  process.env.DATABASE_URL = url;
  process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID = 'G-TEST';
  process.env.GA4_API_SECRET = 'test';
  process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = 'AW-123';
  process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
  const client = new pg.Client({connectionString:url});
  await client.connect();
  const rows = async (sql,values) => (await client.query(sql,values)).rows;
  try {
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE; SET search_path=racingcoach');
    register(new URL('./ts-resolve-hooks.mjs',import.meta.url));
    const {ensureUserSchema} = await import('../src/lib/users.ts');
    const {recordVisit,bindMarketingSession,recordMarketingEvent,withdrawMarketingConsent,milestone} = await import('../src/lib/marketing/events.ts');
    const {recordCookieConsent} = await import('../src/lib/cookieConsentRecords.ts');
    const {marketingReport} = await import('../src/lib/marketing/report.ts');
    const {deliverMeasurements,purgeMarketing} = await import('../src/lib/marketing/delivery.ts');
    await ensureUserSchema();
    const stored = {browserId:randomUUID(),recordId:randomUUID(),choices:{analytics:true,marketing:true},purposesVersion:CONSENT_PURPOSES_VERSION,decidedAt:Date.now()};
    const saveChoice = (choice) => recordCookieConsent({...choice,id:choice.recordId,userId:null,action:'accepted',cookiePolicyVersion:'test',bannerVersion:'test',language:'en',region:'EEA',country:'DE',method:'banner'});
    const landing = {path:'/',visitId:randomUUID(),utm_source:'youtube',utm_campaign:'123',gclid:'click',clientId:'123.456',sessionId:'123'};
    const visit = (account,data) => recordVisit(stored,account,'DE',data,'racingcoach.app');
    await visit(null,landing);
    assert.equal((await rows('SELECT * FROM "MarketingVisitors"')).length,0);
    await saveChoice(stored);
    await visit(null,landing);
    await visit(null,landing);
    await visit(null,{visitId:randomUUID(),path:'/signup',referrer:'https://accounts.google.com'});
    const [{id}] = await rows(`INSERT INTO "Users" (user_name,email_address,password,country) VALUES ('Example','test@example.test','x','DE') RETURNING id`);
    await bindMarketingSession(stored,id,true);
    await bindMarketingSession(stored,id,false);
    const pricing = {visitId:randomUUID(),path:'/pricing',utm_campaign:'second'};
    const signups = await visit(id,pricing);
    assert.equal(signups[0].name,'sign_up');
    assert.deepEqual(await visit(id,pricing),[]);
    const [attribution] = await rows('SELECT * FROM "MarketingAttribution"');
    assert.equal(attribution.first_touch.utm_campaign,'123');
    assert.equal(attribution.last_touch.utm_campaign,'second');
    assert.equal((await rows(`SELECT * FROM "MarketingEvents" WHERE name='visit'`)).length,3);
    for (const name of ['collector_connected','first_lap_uploaded','first_ai_debrief']) await milestone(id,name,'iracing');
    const invoice = {userId:id,name:'purchase',key:'stripe:invoice:in_1',amountMinor:1000,transactionId:'in_1',currency:'USD',tier:'Gold',subscriptionId:'sub_1'};
    await Promise.all([recordMarketingEvent(invoice),recordMarketingEvent(invoice),recordMarketingEvent({...invoice,key:'alternate'})]);
    await recordMarketingEvent({...invoice,key:'stripe:invoice:in_2',transactionId:'in_2',name:'subscription_renewed'});
    await recordMarketingEvent({...invoice,key:'stripe:refund:re_1',name:'refund',amountMinor:200});
    assert.equal((await rows(`SELECT * FROM "MarketingEvents" WHERE name='purchase'`)).length,1);
    const [purchase] = await visit(id,{path:'/success',visitId:randomUUID()});
    assert.deepEqual(purchase,{name:'purchase',transactionId:'in_1',currency:'USD',value:10});
    const today = new Date().toISOString().slice(0,10);
    await rows(`INSERT INTO "MarketingAds" VALUES ($1,'123','Test','USD',5000000,100,10,20,1,'csv')`,[today]);
    const filters = new URLSearchParams({from:today,to:today,campaign:'123'});
    const report = await marketingReport(parseRange(filters),filters);
    assert.deepEqual(report.funnel.map(stage=>stage.count),[100,1,1,1,1,1,1]);
    assert.equal(report.funnel[1].conversion,null);
    assert.equal(report.tables.revenue.rows[0].at(-1),'$18.00');
    assert.equal(report.tables.campaigns.rows[0].at(-1),'260%');
    const sent = [];
    const send = async (_,request) => {sent.push(JSON.parse(request.body));return new Response(null,{status:204});};
    await Promise.all([deliverMeasurements(send),deliverMeasurements(send)]);
    assert.equal(sent.filter(body=>body.events[0].name==='purchase').length,1);
    assert.doesNotMatch(JSON.stringify(sent),/test@example|utm_|click|browser_id|user_id/);
    const {POST} = await import('../src/app/api/stripe-webhook/route.ts');
    const payload = JSON.stringify({id:'evt_test',created:Math.floor(Date.now()/1000),type:'invoice.paid',livemode:false,data:{object:{id:'in_unrelated'}}});
    const signature = Stripe.webhooks.generateTestHeaderString({payload,secret:process.env.STRIPE_WEBHOOK_SECRET});
    const webhook = () => POST(new Request('https://example.test/api/stripe-webhook',{method:'POST',body:payload,headers:{'stripe-signature':signature}}));
    assert.equal((await webhook()).status,200);
    assert.equal((await (await webhook()).json()).duplicate,true);
    await withdrawMarketingConsent(stored.browserId,true,false);
    assert.equal((await rows('SELECT first_touch FROM "MarketingAttribution"'))[0].first_touch.gclid,undefined);
    await saveChoice({...stored,recordId:randomUUID(),choices:{analytics:false,marketing:false}});
    await withdrawMarketingConsent(stored.browserId,false,false);
    await visit(id,landing);
    assert.equal((await rows('SELECT * FROM "MarketingVisitors"')).length,0);
    await purgeMarketing();
    await rows('DELETE FROM "Users" WHERE id=$1',[id]);
    assert.equal((await rows('SELECT * FROM "MarketingEvents"')).length,0);
  } finally {
    await client.end();
    await globalThis.pgPool?.end();
  }
});
