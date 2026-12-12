import { query, transaction } from '../db';
import { ensureUserSchema } from '../users';
import { AdsError, adsConfig, csvHeader, fetchAds, parseAdsCsv } from './adsReport';
import { SAVE_ADS } from './adsSchema';

export async function adsStatus() {
  await ensureUserSchema();
  const [state] = await query<{ last_sync: Date | null; last_import: Date | null; last_error: string | null; last_attempt: Date | null }>(
    `SELECT last_sync, last_import, last_error, last_attempt FROM racingcoach."MarketingAdsSync"`
  );
  return {
    configured: !!adsConfig(), csvHeader, csvTemplate: `${csvHeader}\n`,
    lastSync: state?.last_sync?.toISOString() ?? null, lastImport: state?.last_import?.toISOString() ?? null,
    lastAttempt: state?.last_attempt?.toISOString() ?? null, lastError: state?.last_error ?? null,
  };
}

export async function importAds(csv: string) {
  const rows = parseAdsCsv(csv);
  await ensureUserSchema();
  return transaction(async client => {
    const saved = await client.query(SAVE_ADS, [JSON.stringify(rows), 'csv', null, null]);
    await client.query(`INSERT INTO racingcoach."MarketingAdsSync" (last_import) VALUES (now())
      ON CONFLICT (singleton) DO UPDATE SET last_import = now()`);
    return `Imported ${saved.rowCount} of ${rows.length} campaign-days. Google Ads rows take priority.`;
  });
}

export async function syncAds(scheduled = false) {
  const config = adsConfig();
  if (!config) throw new AdsError('Google Ads credentials or account IDs are missing or invalid.');
  await ensureUserSchema();
  const result = await transaction(async client => {
    const lock = await client.query(`SELECT pg_try_advisory_xact_lock(hashtext('racingcoach.MarketingAds')) AS acquired`);
    if (!lock.rows[0].acquired) return { message: 'Google Ads sync already running.' };
    if (scheduled) {
      const recent = await client.query(`SELECT FROM racingcoach."MarketingAdsSync" WHERE
        last_sync > now() - interval '6 hours' OR last_attempt > now() - interval '30 minutes'`);
      if (recent.rowCount) return { message: 'Not due yet.' };
    }
    let report;
    try {
      report = await fetchAds(config);
    } catch (error) {
      const reason = error instanceof AdsError ? error.message : 'Google Ads request timed out or returned an invalid report.';
      await client.query(`INSERT INTO racingcoach."MarketingAdsSync" (last_attempt, last_error) VALUES (now(), $1)
        ON CONFLICT (singleton) DO UPDATE SET last_attempt = now(), last_error = $1`, [reason]);
      return { error: reason };
    }
    await client.query(SAVE_ADS, [JSON.stringify(report.rows), 'api', report.start, report.end]);
    await client.query(`INSERT INTO racingcoach."MarketingAdsSync" (last_sync, last_attempt) VALUES (now(), now())
      ON CONFLICT (singleton) DO UPDATE SET last_sync = now(), last_attempt = now(), last_error = NULL`);
    return { message: `Synced ${report.rows.length} Google Ads campaign-days (${report.start} to ${report.end}).` };
  });
  if (result.error) throw new AdsError(result.error);
  return result.message;
}
