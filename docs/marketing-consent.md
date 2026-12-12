# Measurement consent (purposes v2)

As of December 12, 2026, previous choices must be renewed. In every region, Analytics requires a current affirmative choice; Marketing additionally requires Analytics. Neither login nor policy acceptance grants either. This supersedes the original cookie audit. Review the updated Privacy and Cookie policies before rollout.

## Build and deployment

Set `NEXT_PUBLIC_GA4_MEASUREMENT_ID` (`G-…`), `NEXT_PUBLIC_GOOGLE_ADS_ID` (`AW-…`), `NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL` and optionally `NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL` at build time and on the server. Rebuild after changes. Labels are the part after the slash in the Ads action destination. Never put secrets in public variables. Missing IDs disable those destinations, not first-party visits.

Use a dedicated GA4 web stream. Disable Enhanced Measurement (including history changes), automatic user-provided data collection, Google signals, ad personalization and cross-domain linking. Do not configure additional destinations or automatic events. Do not also import these GA4 conversions as primary Ads conversions. Review Google retention and data sharing settings before enabling production IDs.

## Data flow

- The analytics gate mounts the visit component only after consent. It sends a same-origin keepalive POST to `/api/marketing/visit` immediately per pathname/query navigation, including a random `visitId`, allowlisted route, initial referral origin and validated campaign fields. Only Marketing enables `gclid`, `gbraid`, `wbraid`. The server associates attribution across authentication. GA client/session IDs enrich the same visit with its original UUID; no conversion depends on waiting for the script to start the initial visit.
- The disposable blank frame keeps ordinary page content out of automatic measurement. It queues denied Consent Mode v2 defaults before configuration, then grants only permitted storage and ad data use. No personalization. Explicit GA4 `page_view` only: fixed title, blank referrer, canonical allowlisted location. The Ads configuration can include validated click IDs, not the landing query. Ads conversions use only the configured action destination and server-supplied transaction ID, value and currency. GA4 business events are server-only.
- Withdrawal removes the corresponding frame, clears matching first-party cookies and storage and calls `withdrawMarketingConsent` with the remaining grants. Open tabs receive reductions via BroadcastChannel; a message cannot add a grant. Open pages check expiry as well. Third-party domain cookies must be cleared at their origin. Browser blocking or closing the tab before a conversion response can prevent browser Ads delivery; a returned action is not proof of receipt.

## QA

Run `npm run test:cookie-consent` and the cookie consent Playwright suite against an isolated development database. Use test destinations and inspect network payloads with synthetic token, email, UTM and click-ID parameters. Verify no visit or Google traffic before opt-in or after rejection, Analytics-only has no Ads destination or click IDs, both grants allow Ads, and withdrawal in another tab stops dispatch. Check one page view per navigation, one stored visit despite enrichment, attribution through sign-in, no private page details in Google requests, and destination-specific conversion counts. Check CSP reports and actual cookie names and lifetimes before production rollout.
