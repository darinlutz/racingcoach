import { backgroundJobsEnabled } from '../serverEnvironment';
import { adsConfig } from './adsReport';
import { syncAds } from './ads';

const jobs = globalThis as typeof globalThis & { marketingAdsTimer?: NodeJS.Timeout };

export function startAdsSync(): void {
  if (jobs.marketingAdsTimer || !backgroundJobsEnabled() || !adsConfig()) return;
  const run = () => syncAds(true).catch(() => console.error('Google Ads sync failed; check Admin marketing status.'));
  setTimeout(run, 60_000).unref();
  jobs.marketingAdsTimer = setInterval(run, 30 * 60_000);
  jobs.marketingAdsTimer.unref();
}
