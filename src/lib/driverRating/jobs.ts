import { query, transaction, withClient } from '@/lib/db';
import { ensureUserSchema } from '@/lib/users';
import { refreshCoaching } from './coach';
import { writeProgressNotes } from '../progressNotes/progressNote';
import { readRatingCatalog } from './evidence';
import { audit, dequeue, enqueueNewLaps, processDriver, rebuildRating, readRatingSettings, settledQueue, stripExpiredEvidence, ratedFor } from './store';

// Driver Rating's background work (docs/driver-rating.md), started by src/instrumentation.ts on the live server only:
// - the scan, every 2 minutes: drivers with new laps join the queue; once nothing new has arrived for 20 minutes their
//   settled sessions are assessed and the rating rebuilt, then the Coach's Assessment refreshed (never awaited by the
//   numbers), and the progress note written for each session just assessed (progressNotes/);
// - the Admin's jobs (backfill, rebuild, recalculate), a few drivers per tick, resumable from their cursor;
// - hourly, clearing the per-lap evidence of sessions whose laps have expired, and old jobs and audit rows.
// Nothing runs while Driver Rating is off.

const SCAN_MS = 2 * 60_000;
const JOB_TICK_MS = 30_000;
const HOURLY_MS = 60 * 60_000;
const DRIVERS_PER_SCAN = 20;
const DRIVERS_PER_JOB_TICK = 5;

let started = false;
let scanning = false;
let working = false;

async function roleOf(userId: number): Promise<string | null> {
  const [row] = await query<{ role: string | null }>(`SELECT role FROM racingcoach."Users" WHERE id = $1`, [userId]);
  return row ? row.role : null;
}

export async function runScan(): Promise<{ queued: number; processed: number }> {
  const settings = await readRatingSettings();
  if (settings.mode === 'off') return { queued: 0, processed: 0 };
  await ensureUserSchema();
  const queued = await enqueueNewLaps();
  let processed = 0;
  const users = await settledQueue(DRIVERS_PER_SCAN);
  const catalog = users.length > 0 ? await readRatingCatalog() : undefined;
  for (const userId of users) {
    const startedAt = new Date();
    if (!ratedFor(settings, await roleOf(userId))) {
      await dequeue(userId, startedAt, false);
      continue;
    }
    try {
      const [queuedDriver] = await query<{ include_history: boolean }>(
        'SELECT include_history FROM racingcoach."DriverRatingQueue" WHERE user_id=$1', [userId]
      );
      const result = await processDriver(userId, { catalog, includeBeforeActivation: queuedDriver?.include_history });
      processed += 1;
      await dequeue(userId, startedAt, result.locked || (result.skipped.unsettled ?? 0) > 0);
      if (result.rebuild?.changed) void refreshCoaching(userId);
      // The progress note for each session just assessed, after the rating it reports was rebuilt; never awaited
      const keys = result.assessed.filter((a) => a.status !== 'failed').map((a) => a.key);
      if (keys.length > 0) void writeProgressNotes(userId, keys);
    } catch (error) {
      console.error(`Driver rating: processing user ${userId} failed:`, error);
      await dequeue(userId, startedAt, true).catch(() => {});
    }
  }
  return { queued, processed };
}

// ---------------------------------------------------------------- Admin jobs

export type JobKind = 'backfill' | 'rebuild' | 'recalculate';
export type JobProgress = { drivers: number; sessionsFound: number; assessed: number; insufficient: number; failed: number; changed: number; done: boolean };

const EMPTY_PROGRESS: JobProgress = { drivers: 0, sessionsFound: 0, assessed: 0, insufficient: 0, failed: 0, changed: 0, done: false };

export async function createJob(kind: JobKind, options: { userId?: number | null; dryRun?: boolean; assessmentId?: number }, actorId: number): Promise<number> {
  await ensureUserSchema();
  if (options.assessmentId !== undefined) {
    const [match] = await query('SELECT 1 FROM racingcoach."DriverSessionAssessments" WHERE id=$1 AND user_id=$2', [options.assessmentId, options.userId]);
    if (!match || kind !== 'recalculate') throw new Error('Invalid session');
  }
  const [row] = await query<{ id: number }>(
    `INSERT INTO racingcoach."DriverRatingJobs" (kind, user_id, dry_run, requested_by, progress, assessment_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [kind, options.userId ?? null, !!options.dryRun, actorId, JSON.stringify(EMPTY_PROGRESS), options.assessmentId ?? null]
  );
  await audit(actorId, options.userId ?? null, 'jobCreated', { id: row.id, kind, dryRun: !!options.dryRun });
  return row.id;
}

export async function cancelJob(id: number, actorId: number): Promise<boolean> {
  const rows = await query(
    `UPDATE racingcoach."DriverRatingJobs" SET status = 'canceled', finished_at = now(), updated_at = now()
     WHERE id = $1 AND status IN ('queued', 'running') RETURNING id`,
    [id]
  );
  if (rows.length > 0) await audit(actorId, null, 'jobCanceled', { id });
  return rows.length > 0;
}

type JobRow = { session_key: string | null; id: number; kind: JobKind; user_id: number | null; dry_run: boolean; progress: JobProgress; cursor: number; requested_by: number | null };

// The drivers a job covers after the cursor: one driver, or every driver Driver Rating is on for who has laps (backfill,
// recalculate) or a rating (rebuild)
async function nextDrivers(job: JobRow, mode: 'admins' | 'everyone', limit: number): Promise<number[]> {
  if (job.user_id !== null) {
    if (job.cursor >= job.user_id) return [];
    if (mode === 'admins' && (await roleOf(job.user_id)) !== 'Admin') throw new Error('Driver outside current rollout');
    return [job.user_id];
  }
  const adminsOnly = mode === 'admins';
  const rows =
    job.kind === 'rebuild'
      ? await query<{ id: number }>(
          `SELECT s.user_id AS id FROM racingcoach."DriverRatingStates" s JOIN racingcoach."Users" u ON u.id = s.user_id
           WHERE s.user_id > $1 AND (NOT $2 OR u.role = 'Admin') ORDER BY s.user_id LIMIT $3`,
          [job.cursor, adminsOnly, limit]
        )
      : await query<{ id: number }>(
          `SELECT u.id FROM racingcoach."Users" u
           WHERE u.id > $1 AND (NOT $2 OR u.role = 'Admin')
             AND EXISTS (SELECT 1 FROM racingcoach."CollectorLaps" l WHERE l.user_id = u.id AND l.expires_at > now())
           ORDER BY u.id LIMIT $3`,
          [job.cursor, adminsOnly, limit]
        );
  return rows.map((r) => r.id);
}

// One step of the oldest running or queued job; returns whether there was one
export async function runJobTick(): Promise<boolean> {
  const settings = await readRatingSettings();
  const mode = settings.mode;
  if (mode === 'off') return false;
  await ensureUserSchema();
  // SKIP LOCKED protects only the claim transaction. Keep one scheduler across server instances for the full batch.
  return withClient(async client => {
    const { rows } = await client.query("SELECT pg_try_advisory_lock(hashtext('driver_rating_job_tick')) AS locked");
    if (!rows[0].locked) return false;
    try {
      return await processJobBatch(mode);
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext('driver_rating_job_tick'))");
    }
  });
}

async function processJobBatch(mode: 'admins' | 'everyone') {
  const job = await transaction(async (client) => {
    const { rows } = await client.query<JobRow>(
      `SELECT id, kind, user_id, dry_run, progress, cursor, requested_by,
        (SELECT session_key FROM racingcoach."DriverSessionAssessments" WHERE id = assessment_id) AS session_key FROM racingcoach."DriverRatingJobs"
       WHERE status IN ('queued', 'running') ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`
    );
    if (!rows[0]) return null;
    await client.query(
      `UPDATE racingcoach."DriverRatingJobs" SET status = 'running', started_at = COALESCE(started_at, now()), updated_at = now() WHERE id = $1`,
      [rows[0].id]
    );
    return rows[0];
  });
  if (!job) return false;

  const progress: JobProgress = { ...EMPTY_PROGRESS, ...job.progress };
  try {
    const drivers = await nextDrivers(job, mode, DRIVERS_PER_JOB_TICK);
    const catalog = job.kind === 'rebuild' || drivers.length === 0 ? undefined : await readRatingCatalog();
    let cursor = job.cursor;
    for (const userId of drivers) {
      if (job.kind === 'rebuild') {
        const result = job.dry_run ? null : await rebuildRating(userId, 'methodology', job.requested_by);
        if (result?.changed) {
          progress.changed += 1;
          void refreshCoaching(userId);
        }
      } else {
        const result = await processDriver(userId, {
          includeBeforeActivation: true,
          reprocess: job.kind === 'recalculate',
          sessionKey: job.session_key ?? undefined,
          dryRun: job.dry_run,
          reason: job.kind === 'backfill' ? 'backfill' : 'rebuild',
          actorId: job.requested_by,
          catalog,
        });
        if (result.locked) break;
        // A pre-launch session could still be uploading when the backfill reaches it.
        // Preserve eligibility when the normal scan revisits it after the quiet period.
        if (!job.dry_run && result.skipped.unsettled) {
          await query(
            `INSERT INTO racingcoach."DriverRatingQueue" (user_id, include_history) VALUES ($1, true)
             ON CONFLICT (user_id) DO UPDATE SET include_history = true, touched_at = now()`,
            [userId]
          );
        }
        progress.sessionsFound += result.found;
        for (const a of result.assessed) progress[a.status === 'assessed' ? 'assessed' : a.status === 'insufficient' ? 'insufficient' : 'failed'] += 1;
        let changed = result.rebuild?.changed ?? false;
        if (!result.rebuild && job.kind === 'recalculate' && !job.dry_run) changed = (await rebuildRating(userId, 'rebuild', job.requested_by)).changed || changed;
        if (changed) {
          progress.changed += 1;
          void refreshCoaching(userId);
        }
      }
      progress.drivers += 1;
      cursor = userId;
    }
    progress.done = drivers.length === 0;
    if (job.user_id === null) console.log(`Driver Rating job ${job.id} (${job.kind})`, progress);
    await query(
      `UPDATE racingcoach."DriverRatingJobs" SET progress = $2, cursor = $3, updated_at = now(),
         status = CASE WHEN $4 THEN 'completed' ELSE status END, finished_at = CASE WHEN $4 THEN now() ELSE finished_at END
       WHERE id = $1 AND status = 'running'`,
      [job.id, JSON.stringify(progress), cursor, progress.done]
    );
  } catch (error) {
    console.error(`Driver rating job ${job.id} failed:`, error);
    await query(
      `UPDATE racingcoach."DriverRatingJobs" SET status = 'failed', error = $2, finished_at = now(), updated_at = now() WHERE id = $1 AND status = 'running'`,
      [job.id, error instanceof Error ? error.message.slice(0, 1000) : String(error).slice(0, 1000)]
    );
  }
  return true;
}

export async function listJobs(limit = 20) {
  await ensureUserSchema();
  const rows = await query<{
    id: number;
    kind: JobKind;
    user_id: number | null;
    dry_run: boolean;
    status: string;
    progress: JobProgress;
    error: string | null;
    created_at: Date;
    started_at: Date | null;
    finished_at: Date | null;
  }>(
    `SELECT id, kind, user_id, dry_run, status, progress, error, created_at, started_at, finished_at
     FROM racingcoach."DriverRatingJobs" ORDER BY created_at DESC, id DESC LIMIT $1`,
    [limit]
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    userId: r.user_id,
    dryRun: r.dry_run,
    status: r.status,
    progress: { ...EMPTY_PROGRESS, ...r.progress },
    error: r.error,
    createdAt: r.created_at.toISOString(),
    startedAt: r.started_at?.toISOString() ?? null,
    finishedAt: r.finished_at?.toISOString() ?? null,
  }));
}

async function hourly() {
  await ensureUserSchema();
  const stripped = await stripExpiredEvidence();
  await query(`DELETE FROM racingcoach."DriverRatingJobs" WHERE finished_at < now() - interval '90 days'`);
  await query(`DELETE FROM racingcoach."DriverRatingAudit" WHERE created_at < now() - interval '3 years'`);
  if (stripped > 0) console.log(`Driver rating: cleared the evidence of ${stripped} sessions whose laps expired`);
}

export function startDriverRatingJobs() {
  if (started) return;
  started = true;
  const scan = () => {
    if (scanning) return;
    scanning = true;
    runScan()
      .catch((error) => console.error('Driver rating scan failed:', error))
      .finally(() => {
        scanning = false;
      });
  };
  const tick = () => {
    if (working) return;
    working = true;
    runJobTick()
      .catch((error) => console.error('Driver rating job tick failed:', error))
      .finally(() => {
        working = false;
      });
  };
  setTimeout(scan, 90_000).unref?.();
  setInterval(scan, SCAN_MS).unref?.();
  setInterval(tick, JOB_TICK_MS).unref?.();
  setTimeout(() => hourly().catch((e) => console.error('Driver rating cleanup failed:', e)), 5 * 60_000).unref?.();
  setInterval(() => hourly().catch((e) => console.error('Driver rating cleanup failed:', e)), HOURLY_MS).unref?.();
}
