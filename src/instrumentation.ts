// Runs once when a Next.js server instance starts (Next.js's instrumentation hook). Starts the hourly lap retention
// cleanup (src/lib/lapRetention.ts), the daily purge of expired cookie consent records
// (src/lib/cookieConsentRecords.ts), the one-time broadcast video purge (src/lib/broadcastVideoPurge.ts) and the privacy request
// worker (src/lib/privacyJobs.ts) in the Node.js server only.
//
// Only on the live server (src/lib/serverEnvironment.ts): they delete laps, purge records and call paid services, so a
// local `npm run dev` must never run them against any database, least of all production's. BACKGROUND_JOBS=on turns
// them on elsewhere (the browser tests do, against their own database).
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // This poller only collects a task an admin already authorized, including in local development.
  if (process.env.MESHY_API_KEY) {
    const { startPilotPolling } = await import('./lib/vehicleGeneration/pilot');
    startPilotPolling();
  }
  const { backgroundJobsEnabled, monitorsEnabled } = await import('./lib/serverEnvironment');
  if (!backgroundJobsEnabled()) {
    console.log('Background jobs are off: not the live server (BACKGROUND_JOBS=on turns them on)');
  } else {
    const { startMarketingJobs } = await import('./lib/marketing/delivery');
    const { startAdsSync } = await import('./lib/marketing/adsSync');
    startMarketingJobs();
    startAdsSync();
    const { startLapRetentionSchedule } = await import('./lib/lapRetention');
    startLapRetentionSchedule();
    const { startConsentRecordPurge } = await import('./lib/cookieConsentRecords');
    startConsentRecordPurge();
    // Once: deletes the removed Broadcast Video Library's files from object storage and drops its tables
    const { purgeBroadcastVideos } = await import('./lib/broadcastVideoPurge');
    setTimeout(() => {
      void purgeBroadcastVideos().catch((error) => console.error('Broadcast video purge failed:', error instanceof Error ? error.message : error));
    }, 60_000).unref();
    const { startPrivacyJobs } = await import('./lib/privacyJobs');
    startPrivacyJobs();
    // The lap telemetry store's cleanup queue, reconciliation and counters (src/lib/telemetryStorageJobs.ts)
    const { startTelemetryStorageJobs } = await import('./lib/telemetryStorageJobs');
    startTelemetryStorageJobs();
    // Once per database: re-measures pit road ends from the owner's stored pit laps (src/lib/virtualCircuit/pitRemeasure.ts)
    const { startPitRemeasure } = await import('./lib/virtualCircuit/pitRemeasure');
    startPitRemeasure();
    // Deletes AI inference events older than 90 days (src/lib/localAi/store.ts)
    const { startLocalAiJobs } = await import('./lib/localAi/store');
    startLocalAiJobs();
    // Ends AI avatar sessions whose browser went away, so none runs on at Runway (src/lib/avatars/store.ts)
    const { startAvatarSweep } = await import('./lib/avatars/store');
    startAvatarSweep();
    // The Memory Service's job worker and schedule: extraction, embeddings, Mem0 sync, cleanup (src/lib/memory/jobs.ts)
    const { startMemoryJobs } = await import('./lib/memory/jobs');
    startMemoryJobs();
    // Driver Rating: assesses settled sessions, runs Admins' backfills and clears expired evidence (src/lib/driverRating/jobs.ts)
    const { startDriverRatingJobs } = await import('./lib/driverRating/jobs');
    startDriverRatingJobs();
    // Agent Studio's durable queue worker and its retention sweep (src/lib/agentStudio/queue.ts)
    const { startAgentStudioJobs } = await import('./lib/agentStudio/queue');
    startAgentStudioJobs();
    // Deletes AI Lab audit entries older than a year (src/lib/aiLab/store.ts), daily
    const { purgeOldAudit } = await import('./lib/aiLab/store');
    const purgeAudit = () => purgeOldAudit().catch((error) => console.error('Failed to purge the AI Lab audit log:', error));
    setTimeout(purgeAudit, 10 * 60_000).unref?.();
    setInterval(purgeAudit, 24 * 60 * 60_000).unref?.();
  }
  // Error and spend monitoring (src/lib/errorMonitor.ts, src/lib/spendMonitor.ts): on the live site only, so a
  // local server never emails the owner about its own errors or switches the live site's paid services off
  if (monitorsEnabled()) {
    const { startErrorMonitor } = await import('./lib/errorMonitor');
    startErrorMonitor();
    const { startSpendMonitor } = await import('./lib/spendMonitor');
    startSpendMonitor();
    // The daily Collector Status email at 6:48 AM Eastern Time (src/lib/collectorDigest.ts)
    const { startCollectorDigest } = await import('./lib/collectorDigest');
    startCollectorDigest();
  }
}

// Errors no route caught (a thrown handler, a failed server render): counted by the error monitor with the path,
// never the query string
export async function onRequestError(error: unknown, request: { path: string; method: string }) {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { recordError } = await import('./lib/errorMonitor');
  recordError(`${request.method} ${request.path.split('?')[0]}`, [error]);
}
