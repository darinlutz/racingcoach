# Marketing & Acquisition — release and operations

Open Admin → Marketing & Acquisition (`/admin/marketing`). The reports use PostgreSQL, not the GA reporting API. Read [consent and tag isolation](marketing-consent.md) and [Ads authorization, synchronization and CSV specification](marketing-ads.md) before enabling production destinations. Use a separate database, Google property and conversion actions for QA. Do not test by clicking your own ads.

## Render environment

Keep the existing web service's auth, session, email and payment configuration. These are the variables used by this feature and its billing dependencies:

| Scope | Names | Use |
| --- | --- | --- |
| Existing server | `DATABASE_URL`, `SITE_URL` | RacingCoach PostgreSQL and canonical HTTPS origin, without a path. |
| Existing Stripe server | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RACING_COACH_SILVER_MONTHLY_PRODUCT_ID`, `RACING_COACH_SILVER_ANNUAL_PRODUCT_ID`, `RACING_COACH_GOLD_MONTHLY_PRODUCT_ID`, `RACING_COACH_GOLD_ANNUAL_PRODUCT_ID` | Matching environment, webhook signing secret and Stripe product IDs. |
| Public build and runtime | `NEXT_PUBLIC_GA4_MEASUREMENT_ID`, `NEXT_PUBLIC_GOOGLE_ADS_ID`, `NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL`, `NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL` | `G-…`, `AW-…`, purchase and optional registration labels (only the portion after `/`). Omit unused destinations. |
| GA server | `GA4_API_SECRET`, `GA4_DEBUG_MODE` | Measurement Protocol secret from the same web stream. Debug mode `true` for a test property only; unset in production. |
| Ads reporting server | `GOOGLE_ADS_CUSTOMER_ID`, `GOOGLE_ADS_DEVELOPER_TOKEN`, `GOOGLE_ADS_CLIENT_ID`, `GOOGLE_ADS_CLIENT_SECRET`, `GOOGLE_ADS_REFRESH_TOKEN`, `GOOGLE_ADS_LOGIN_CUSTOMER_ID` | Last only for manager access. All optional for CSV-only reporting. Not required for the browser tag. |
| Optional server | `MARKETING_VARIABLE_COST_PERCENT`, `BACKGROUND_JOBS` | Additional variable expenses as 0–100 percent of lifetime net revenue, default 0. Leave jobs enabled on the live web service; `off` disables site-wide jobs. |
| Existing consent | `CONSENT_MODE`, `CONSENT_REVIEW_DAYS`, `CONSENT_COUNTRY_HEADER` | Keep global default; override review period only by policy. Only trust a country header overwritten by the edge. Measurement always requires explicit consent. |

Only the four public variables belong in client builds. The service builds with Docker, so the `Dockerfile` declares each of them as an `ARG` in the build stage: Render passes environment variables to a Docker build only as build arguments the Dockerfile declares. A new `NEXT_PUBLIC_*` variable needs its own `ARG` there, or it is silently empty in the browser.

## Events

| Event | Source | When |
| --- | --- | --- |
| `page_view` | Browser (isolated frame) | Each client-side navigation, with a canonical allowlisted path |
| `sign_up` | Server, `createSession(..., created)` | Once per account (`signup:<id>`), password or Google signup; also the Ads signup conversion |
| `login` | Server, `createSession` | Each sign-in of an existing account (password or Google); never after a password change, never `sign_up`, never an Ads conversion |
| `view_pricing` | Server, `/api/marketing/visit` | Each consented `/pricing` visit, signed in or not (anonymous rows are tied to the account by browser if they sign up later) |
| `collector_connected`, `first_lap_uploaded`, `first_ai_debrief` | Server | Once per account |
| `begin_checkout` | Server, Checkout Session created (live mode) | Each session, with tier, value and currency |
| `purchase` | Stripe `invoice.paid` | First paid invoice of the account: `transaction_id` (invoice ID), `value`, `currency`, `subscription_tier`, `items`; also the Ads purchase conversion |
| `subscription_renewed` | Stripe `invoice.paid` | Every later paid invoice, including an upgrade's first invoice |
| `subscription_cancelled`, `refund` | Stripe | Subscription ended; successful refund |

Server events go to GA4 by the Measurement Protocol with the browser's own `client_id` and `session_id` (captured from the tag with consent), only while that browser's analytics consent is current, within 71 hours. Without a consented browser they stay in the first-party ledger only. Keep the rest in Render's environment, never in URLs shared with support, browser code or committed files.

## Google setup

1. Create a dedicated GA4 web stream for the canonical origin. Copy its measurement ID. Under the stream's Measurement Protocol API secrets create a server secret. Disable enhanced measurement, automatic user-provided data, signals, personalized advertising and additional destinations. Do not install another site tag or GTM page-view trigger. Review Google data retention and consent settings.
2. Link the intended Google Ads advertiser through GA4 Admin → Product links → Google Ads links. Leave personalization off. Register `subscription_tier` as an event-scoped custom dimension. Mark `sign_up` and `purchase` as key events; keep renewals separate. GA receives sanitized pages and business events, not raw campaign strings, account IDs or customer contact details. Use Admin for first-party campaign reporting.
3. Enable auto-tagging in the advertiser's account settings. Preserve click IDs and UTMs through landing redirects. Use a public landing page, not an authentication redirect. Example final URL suffix (no leading `?`): `utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_content={creative}&utm_term={keyword}`. For video use `utm_source=youtube&utm_medium=video&utm_campaign={campaignid}&utm_content={creative}`. Never put customer information in campaign fields. A click ID alone does not resolve a campaign in Admin.
4. Create website conversion actions for purchase (primary, dynamic value and currency) and optionally signup (secondary, one per interaction). Copy the AW ID and separate labels. Do not also count imported GA4 events or URL-based success-page conversions as primary. Native Ads dispatch requires both grants and a subsequent browser request; it is not a server-side upload. Closing the tab, blockers or a late webhook can prevent delivery. Refunds are reflected in the ledger, not automatically retracted from Ads.
5. Follow the Ads guide for developer-token approval, OAuth scope and refresh token. Until approved, download the Configuration template and import campaign-day totals. Reconcile one completed day; API rows supersede matching CSV rows. Never add Ads reported conversions to Stripe purchases.

## Deploy and backfill

1. Back up PostgreSQL. Set variables on the Render Next.js web service before building. Use the existing Node build (`npm ci`, `npm run build`) and start (`npm start`) pipeline. Rebuild after changing public variables. Keep a live instance running for scheduled work.
2. Deploy, then open the dashboard as Admin. `ensureUserSchema` applies additive, repeatable tables and indexes from `src/lib/marketing/schema.ts` and `adsSchema.ts` on first use. The database role needs schema DDL privileges. Verify non-admin access is refused. New consent purposes require renewed choices.
3. Configure Stripe's signed endpoint at `/api/stripe-webhook` for `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `charge.refunded`, `refund.created`, `refund.updated`, `charge.dispute.created`. Run Admin → Subscribers → Sync from Stripe to backfill before evaluating revenue. Historical records do not dispatch conversions. No historical attribution is inferred. Only live, positive paid invoices count; test-mode invoices intentionally do not generate marketing revenue.
4. In Configuration run Sync now or import CSV. Check every six hours for Ads refresh, every 30 seconds for GA delivery and daily for retention. Check Render logs for failed jobs. A rollback can restore the previous build without dropping tables; disable external credentials if necessary. Do not disable all background jobs just to stop Google traffic.

## Verification

- Run `npm run test:marketing`, `npm run test:cookie-consent`, `npm run test:privacy-rights`, `npm run test:launch-hardening`, `npx tsc --noEmit` and `npx playwright test e2e/cookie-consent.spec.ts`. For database coverage use `MARKETING_TEST_DATABASE_URL`, `COOKIE_CONSENT_TEST_DATABASE_URL`, `PRIVACY_TEST_DATABASE_URL`, `LAUNCH_HARDENING_TEST_DATABASE_URL`, `E2E_DATABASE_URL` respectively, sequentially, pointing only to disposable local databases named with `test`. Suites reset schemas. `ADS_TEST_DATABASE` is a local socket database name for Ads reconciliation.
- In Tag Assistant connect to a test landing URL with synthetic UTMs. Check browser network requests as well as the isolated tag frame. Before consent and after rejection expect no Google measurement. Analytics alone must deny advertising. With both permissions verify defaults precede updates, personalization stays denied, one page view fires per navigation, and no tokens, full queries, names or email addresses are transmitted. Withdraw in another tab and reload.
- Register via password and Google separately. Confirm first touch survives login and a later campaign updates only last touch. Open pricing signed in, connect the collector, upload a lap, finish a debrief and create a checkout session. Look for `sign_up`, `view_pricing`, `collector_connected`, `first_lap_uploaded`, `first_ai_debrief` and `begin_checkout` in Conversion Events and GA4 Admin → DebugView with debug mode enabled. Check the stream/client ID and worker if queued. For synthetic payload validation use Google's `/debug/mp/collect` endpoint server-side and inspect `validationMessages`; this does not ingest events. A successful HTTP submission alone does not prove reporting.
- Reconcile an authorized live invoice with Stripe: `purchase` must have its invoice ID, actual paid amount, currency and tier. Replay the signed event and confirm one payment. Verify later invoices as `subscription_renewed`, successful partial refunds as `refund`, and an ended subscription as `subscription_cancelled`. Do not manufacture production charges for QA. In Google Ads → Goals → Conversions inspect each action's diagnostics and Tag Assistant destination, label, transaction ID and dynamic value; distinguish tag detection from an attributed ad conversion.

## Interpreting the numbers

- Dates are inclusive UTC days for app events; Ads days use the advertiser's timezone. Choose one currency at a time. No FX conversion. Campaign matching uses first-touch `utm_campaign` by ID or unique exact name. Unsupported demographic filters suppress aggregate Ads metrics. Missing denominators are not zero.
- Impressions are aggregate, never joined to people. Visitors are consented browsers, not unique people. The ordered funnel requires measured stages within the reporting window; activation is either connection or upload. First milestones mean first observed with consent. Account totals can exceed the consented funnel. Current tier and account country need not describe the initial visit.
- Net revenue is payments less successful refunds. CAC divides spend by new payers, not renewals. ARPC uses period net revenue and paying customers. Observed lifetime revenue is cumulative net per payer through range end. MRR normalizes latest known subscription prices; historical MRR is an estimate. Churn measures starting subscriptions lost. Projected LTV divides MRR per active customer by monthly-normalized churn; absent churn gives no estimate. USD margin subtracts estimated recorded AI token costs and configured variable costs. Adjusted LTV/CAC applies margin to projected LTV; payback divides CAC by monthly gross profit per active customer. These are estimates, not an accounting ledger.
- Click IDs and inactive browser mappings age out after 90 days. Visits, pricing and checkout detail and browser linkage expire after 13 months. Older funnels can be incomplete. Withdrawal stops corresponding measurement; account export and erasure cover account-linked marketing data. Independent Stripe billing retention still applies.
