# Google Ads campaign reporting

Use one Google Ads advertiser account per database. The key is the account-local day and numeric campaign ID, not the campaign name or traffic source. Do not switch advertiser accounts without first archiving and separating the old data. Reports read Google Ads only; they do not create ads, change budgets or upload conversions.

## Google and Render setup

1. In a Google Ads manager account's API Center, obtain a developer token with access to the intended account type. A test-only token cannot read a production advertiser. Give the Google identity used for reporting read access to the advertiser, directly or through a linked manager.
2. Enable Google Ads API in a Google Cloud project. Configure the OAuth consent screen and audience, then create an OAuth web client. For a one-time grant using Google's OAuth 2.0 Playground, add `https://developers.google.com/oauthplayground` as an authorized redirect URI. Use your own client ID and secret in Playground settings, select offline access and prompt for consent. Authorize `https://www.googleapis.com/auth/adwords` as the reporting identity and exchange the code for tokens. Keep the **refresh token**, not the short-lived access token. Remove the temporary redirect when done. External apps left in Testing can issue refresh tokens that expire after seven days; use an appropriate production or internal audience for unattended reporting.
3. In Render → the Next.js web service → Environment, set these server-only values. Never prefix them with `NEXT_PUBLIC_`, commit them, or put them in the browser or CSV. Save and redeploy.

| Variable | Value |
| --- | --- |
| `GOOGLE_ADS_CUSTOMER_ID` | Ten-digit advertiser ID, not the manager ID; dashes optional |
| `GOOGLE_ADS_LOGIN_CUSTOMER_ID` | Manager ID when accessing via a manager; omit for direct access |
| `GOOGLE_ADS_DEVELOPER_TOKEN` | API Center token |
| `GOOGLE_ADS_CLIENT_ID` | OAuth client ID |
| `GOOGLE_ADS_CLIENT_SECRET` | OAuth client secret |
| `GOOGLE_ADS_REFRESH_TOKEN` | Offline grant for this client and reporting identity |

4. In Admin → Marketing → Configuration, choose **Sync now**. Compare a completed day with the same advertiser in Google Ads. Configured means the variables are populated, not that access has been verified. On OAuth errors check the client and renew the offline grant; on 403 check manager linkage, developer token access and the reporting identity. Rotate compromised credentials and redeploy.

## Refresh and reconciliation

The live Node server checks after one minute, then every 30 minutes. A successful sync is due again after six hours. Failed provider requests retry on a later check. Keep a Render instance running; no external cron is needed. `BACKGROUND_JOBS=off` disables automatic jobs site-wide. Local jobs are off by default; use manual sync with a development database instead. Missing credentials disable automatic reporting, not CSV imports.

Google Ads REST v24 Search reads account currency and time zone, then all campaign pages for today and the preceding 30 days, including late conversion revisions. Today is partial. `video_views` means TrueView views; `conversions` is Google's conversions metric, not site signups. The sync uses a PostgreSQL advisory lock across instances. Only a complete report replaces API data in the window. API rows supersede matching CSV rows; unmatched CSV rows and older history remain. Re-importing CSV updates CSV rows only. A later import cannot correct a stored API row. No cross-currency conversion is performed.

## Manual fallback

Download the template in Configuration. Map exports to these exact columns, UTF-8, one line per campaign-day, no totals or thousands separators. Use the account's calendar, three-letter uppercase currency and integer millionths (12.34 USD = 12340000). Double embedded quotes and quote names containing commas. Split large files below 2 MiB including the JSON envelope. Duplicate keys or invalid rows reject the whole file.

```csv
day,campaign_id,campaign_name,currency,spend_micros,impressions,clicks,video_views,conversions
2026-03-01,123456789,"Spring, road racing",USD,12340000,1200,32,81,2.5
```

The signed-in Admin controls POST JSON to `/api/admin/marketing/ads`: `{"action":"sync"}` or `{"action":"import","csv":"..."}`. Other users receive 404. Run `node --test scripts/marketing-ads-test.mjs`; set `ADS_TEST_DATABASE=postgres` to include a temporary-table test on a local PostgreSQL socket at `/tmp`.

Google references: [OAuth](https://developers.google.com/google-ads/api/docs/oauth/overview), [offline access](https://developers.google.com/identity/protocols/oauth2/web-server), [REST headers](https://developers.google.com/google-ads/api/rest/auth), [pagination](https://developers.google.com/google-ads/api/rest/common/search), [campaign fields](https://developers.google.com/google-ads/api/fields/v24/campaign).
