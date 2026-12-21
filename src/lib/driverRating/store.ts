import type { PoolClient } from 'pg';
import { query, transaction, withClient } from '@/lib/db';
import { readRatingLaps, type RatingLapRow } from '@/lib/collectorLaps';
import { ensureUserSchema } from '@/lib/users';
import {
  replayRating,
  snapshot as snapshotOf,
  type AssessedSession,
  type ContextRef,
  type RatingSnapshot,
  type RatingState,
} from './aggregate';
import { DEFAULT_DRIVER_RATING_CONFIG, METHODOLOGY_VERSION, configProblems, parseDriverRatingConfig, type DriverRatingConfig } from './config';
import { buildSessionInput, readRatingCatalog, type RatingCatalog } from './evidence';
import type { ChangeReason } from './recommendations';
import { assessSession, scoreSession, sessionIdentity, type LapEvidence, type SessionMetrics, type SessionResult } from './session';
import { decideSessions, findSessions, type FoundSession, type KnownSession } from './sessionFinder';

// Driver Rating's storage and processing (docs/driver-rating.md): configuration versions, session assessments, the
// rating rebuilt from them, its history and the audit log. Every change to one driver's rating happens under that
// driver's advisory lock, in one transaction with its history rows, so two servers (or a scan and an Admin's
// recalculation) can never interleave. The numbers come only from the deterministic engine (session.ts, aggregate.ts).

// ---------------------------------------------------------------- settings

export const RATING_MODES = ['off', 'admins', 'everyone'] as const;
export type RatingMode = (typeof RATING_MODES)[number];

export type DriverRatingSettings = {
  // Off: nothing is processed or shown. Admins: only Admins' sessions are assessed and only they see the card.
  // Everyone: every driver
  mode: RatingMode;
  // When processing first started: sessions driven before it are assessed only by an Admin's backfill
  activatedAt: string | null;
};

const SETTINGS_KEY = 'driver_rating';
const SCAN_KEY = 'driver_rating_scan';
const DEFAULT_SETTINGS: DriverRatingSettings = { mode: 'off', activatedAt: null };

let settingsCache: { at: number; value: DriverRatingSettings } | null = null;
const SETTINGS_TTL_MS = 30_000;

export async function readRatingSettings(): Promise<DriverRatingSettings> {
  if (settingsCache && Date.now() - settingsCache.at < SETTINGS_TTL_MS) return settingsCache.value;
  await ensureUserSchema();
  const [row] = await query<{ value: string }>('SELECT value FROM racingcoach."SiteSettings" WHERE key = $1', [SETTINGS_KEY]);
  let value = DEFAULT_SETTINGS;
  if (row) {
    try {
      const parsed = JSON.parse(row.value) as Partial<DriverRatingSettings>;
      value = {
        mode: RATING_MODES.includes(parsed.mode as RatingMode) ? (parsed.mode as RatingMode) : 'off',
        activatedAt: typeof parsed.activatedAt === 'string' ? parsed.activatedAt : null,
      };
    } catch {
      value = DEFAULT_SETTINGS;
    }
  }
  settingsCache = { at: Date.now(), value };
  return value;
}

export async function saveRatingSettings(mode: RatingMode, actorId: number): Promise<DriverRatingSettings> {
  const current = await readRatingSettings();
  const value: DriverRatingSettings = { mode, activatedAt: current.activatedAt ?? (mode !== 'off' ? new Date().toISOString() : null) };
  await query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [SETTINGS_KEY, JSON.stringify(value), actorId]
  );
  // Processing starts from the newest lap there is: older laps wait for a backfill
  if (current.mode === 'off' && mode !== 'off') {
    await query(
      `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by)
       SELECT $1, json_build_object('lastLapId', COALESCE(max(id), 0))::text, $2 FROM racingcoach."CollectorLaps"
       ON CONFLICT (key) DO NOTHING`,
      [SCAN_KEY, actorId]
    );
  }
  settingsCache = { at: Date.now(), value };
  await audit(actorId, null, 'settings', { from: current.mode, to: mode });
  return value;
}

// Whether this driver's sessions are rated and their card shown
export const ratedFor = (settings: DriverRatingSettings, role: string | null | undefined) =>
  settings.mode === 'everyone' || (settings.mode === 'admins' && role === 'Admin');

// ---------------------------------------------------------------- configurations

export type ConfigVersion = { version: number; config: DriverRatingConfig; methodology: string; note: string; active: boolean; createdAt: string; activatedAt: string | null };

let configCache: { at: number; value: ConfigVersion } | null = null;
const CONFIG_TTL_MS = 60_000;

type ConfigRow = { version: number; config: unknown; methodology: string; note: string; active: boolean; created_at: Date; activated_at: Date | null };
const toVersion = (row: ConfigRow): ConfigVersion => ({
  version: row.version,
  config: parseDriverRatingConfig(row.config),
  methodology: row.methodology,
  note: row.note,
  active: row.active,
  createdAt: row.created_at.toISOString(),
  activatedAt: row.activated_at?.toISOString() ?? null,
});

// The active configuration; the built-in one becomes version 1 the first time it's asked for
export async function activeConfig(): Promise<ConfigVersion> {
  if (configCache && Date.now() - configCache.at < CONFIG_TTL_MS) return configCache.value;
  await ensureUserSchema();
  let [row] = await query<ConfigRow>(`SELECT * FROM racingcoach."DriverRatingConfigs" WHERE active`);
  if (!row) {
    await query(
      `INSERT INTO racingcoach."DriverRatingConfigs" (config, methodology, note, active, activated_at)
       SELECT $1, $2, 'Built-in configuration', true, now()
       WHERE NOT EXISTS (SELECT 1 FROM racingcoach."DriverRatingConfigs" WHERE active)
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(DEFAULT_DRIVER_RATING_CONFIG), METHODOLOGY_VERSION]
    );
    [row] = await query<ConfigRow>(`SELECT * FROM racingcoach."DriverRatingConfigs" WHERE active`);
  }
  const value = toVersion(row);
  configCache = { at: Date.now(), value };
  return value;
}

// A rolling rebuild may leave a driver on an earlier version for several batches.
export async function ratingConfigVersion(version: number): Promise<ConfigVersion> {
  if (configCache?.value.version === version) return configCache.value;
  const [row] = await query<ConfigRow>(`SELECT * FROM racingcoach."DriverRatingConfigs" WHERE version = $1`, [version]);
  if (!row) throw new Error('Missing stored Driver Rating configuration');
  return toVersion(row);
}

export async function listConfigs(): Promise<ConfigVersion[]> {
  await activeConfig();
  const rows = await query<ConfigRow>(`SELECT * FROM racingcoach."DriverRatingConfigs" ORDER BY active DESC, version DESC LIMIT 50`);
  return rows.map(toVersion);
}

export class ConfigInvalidError extends Error {
  constructor(public problems: string[]) {
    super(problems.join('; '));
  }
}

// Saves a new version (never changes an old one); activating it makes every rating be rebuilt under it, which the
// Admin starts separately (a recalculation job)
export async function saveConfig(value: unknown, note: string, actorId: number): Promise<ConfigVersion> {
  const problems = configProblems(value);
  if (problems.length > 0) throw new ConfigInvalidError(problems);
  const config = parseDriverRatingConfig(value);
  const [row] = await query<ConfigRow>(
    `INSERT INTO racingcoach."DriverRatingConfigs" (config, methodology, note, created_by) VALUES ($1, $2, $3, $4) RETURNING *`,
    [JSON.stringify(config), METHODOLOGY_VERSION, note.slice(0, 500), actorId]
  );
  await audit(actorId, null, 'configSaved', { version: row.version, note: note.slice(0, 500) });
  return toVersion(row);
}

export async function activateConfig(version: number, actorId: number, queueRebuild = false): Promise<(ConfigVersion & { jobId?: number }) | null> {
  const activated = await transaction(async (client) => {
    const { rows } = await client.query<ConfigRow>(`SELECT * FROM racingcoach."DriverRatingConfigs" WHERE version = $1 FOR UPDATE`, [version]);
    if (!rows[0]) return null;
    await client.query(`UPDATE racingcoach."DriverRatingConfigs" SET active = false WHERE active AND version <> $1`, [version]);
    const { rows: updated } = await client.query<ConfigRow>(
      `UPDATE racingcoach."DriverRatingConfigs" SET active = true, activated_at = now() WHERE version = $1 RETURNING *`,
      [version]
    );
    await audit(actorId, null, 'configActivated', { version }, client);
    if (!queueRebuild) return toVersion(updated[0]);
    const { rows: [job] } = await client.query<{id: number}>(
      `INSERT INTO racingcoach."DriverRatingJobs" (kind, requested_by) VALUES ('rebuild', $1) RETURNING id`, [actorId]
    );
    await audit(actorId, null, 'jobCreated', { id: job.id, kind: 'rebuild', version }, client);
    return { ...toVersion(updated[0]), jobId: job.id };
  });
  configCache = null;
  return activated;
}

// ---------------------------------------------------------------- audit

export async function audit(actorId: number | null, userId: number | null, action: string, details: Record<string, unknown>, client?: PoolClient) {
  const sql = `INSERT INTO racingcoach."DriverRatingAudit" (actor_id, user_id, action, details) VALUES ($1, $2, $3, $4)`;
  const params = [actorId, userId, action, JSON.stringify(details)];
  if (client) await client.query(sql, params);
  else await query(sql, params).catch((error) => console.error('Driver rating audit failed:', error));
}

// ---------------------------------------------------------------- assessments

type AssessmentRow = {
  id: number;
  session_key: string;
  fingerprint: string;
  lap_count: number;
  position_laps: number;
  simulator: string;
  car: string;
  track: string;
  track_key: string | null;
  started_at: Date;
  ended_at: Date;
  status: 'assessed' | 'insufficient' | 'failed';
  attempts: number;
  next_attempt_at: Date | null;
};

async function readKnownSessions(userId: number): Promise<KnownSession[]> {
  const rows = await query<AssessmentRow>(
    `SELECT id, session_key, fingerprint, lap_count, position_laps, simulator, car, track, track_key, started_at, ended_at, status,
            attempts, next_attempt_at
     FROM racingcoach."DriverSessionAssessments" WHERE user_id = $1`,
    [userId]
  );
  return rows.map((r) => ({
    key: r.session_key,
    simulator: r.simulator,
    car: r.car,
    track: r.track,
    trackKey: r.track_key,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    lapCount: r.lap_count,
    positionLaps: r.position_laps,
    fingerprint: r.fingerprint,
    status: r.status,
    attempts: r.attempts,
    nextAttemptAt: r.next_attempt_at,
  }));
}

export const SETTLE_MS = 20 * 60_000;
export const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 5 * 60_000;

// The per-lap evidence the Admin inspector shows, kept only while the laps are
type Evidence = { laps: LapEvidence[]; referenceId: string | null };

export type AssessmentOutcome = { key: string; status: 'assessed' | 'insufficient' | 'failed'; why: string; performance: number | null };

async function saveAssessment(
  userId: number,
  storedKey: string,
  session: FoundSession<RatingLapRow>,
  outcome: { status: 'assessed' | 'insufficient'; metrics: SessionMetrics; result: SessionResult; evidence: Evidence; combo: string; contexts: ContextRef[] } | { status: 'failed'; error: string },
  configVersion: number
) {
  const evidenceExpiresAt = new Date(Math.max(...session.laps.map((l) => l.expiresAt.getTime())));
  if (outcome.status === 'failed') {
    await query(
      `INSERT INTO racingcoach."DriverSessionAssessments"
         (user_id, session_key, fingerprint, lap_count, position_laps, simulator, car, track, track_key, session_type, started_at, ended_at,
          status, attempts, error, next_attempt_at)
       VALUES ($1, $2, '', 0, 0, $3, $4, $5, $6, $7, $8, $9, 'failed', 1, $10, now() + $11 * interval '1 millisecond')
       ON CONFLICT (user_id, session_key) DO UPDATE SET
         status = CASE WHEN "DriverSessionAssessments".status = 'failed' THEN 'failed' ELSE "DriverSessionAssessments".status END,
         attempts = "DriverSessionAssessments".attempts + 1, error = EXCLUDED.error,
         next_attempt_at = now() + $11 * power(2, "DriverSessionAssessments".attempts) * interval '1 millisecond', updated_at = now()`,
      [userId, storedKey, session.simulator, session.car, session.track, session.trackKey, session.sessionType, session.startedAt, session.endedAt, outcome.error.slice(0, 1000), RETRY_BASE_MS]
    );
    return;
  }
  await query(
    `INSERT INTO racingcoach."DriverSessionAssessments"
       (user_id, session_key, fingerprint, lap_count, position_laps, simulator, car, track, track_key, session_type, started_at, ended_at,
        status, reasons, metrics, result, combo, contexts, evidence, evidence_expires_at, config_version, attempts, error, next_attempt_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, 0, NULL, NULL)
     ON CONFLICT (user_id, session_key) DO UPDATE SET
       fingerprint = EXCLUDED.fingerprint, lap_count = EXCLUDED.lap_count, position_laps = EXCLUDED.position_laps,
       simulator = EXCLUDED.simulator, car = EXCLUDED.car, track = EXCLUDED.track, track_key = EXCLUDED.track_key,
       session_type = EXCLUDED.session_type, started_at = EXCLUDED.started_at, ended_at = EXCLUDED.ended_at,
       status = EXCLUDED.status, reasons = EXCLUDED.reasons, metrics = EXCLUDED.metrics, result = EXCLUDED.result,
       combo = EXCLUDED.combo, contexts = EXCLUDED.contexts, evidence = EXCLUDED.evidence,
       evidence_expires_at = EXCLUDED.evidence_expires_at, config_version = EXCLUDED.config_version,
       attempts = 0, error = NULL, next_attempt_at = NULL, updated_at = now()`,
    [
      userId,
      storedKey,
      session.fingerprint,
      session.lapCount,
      session.positionLaps,
      session.simulator,
      session.car,
      session.track,
      session.trackKey,
      session.sessionType,
      session.startedAt,
      session.endedAt,
      outcome.status,
      JSON.stringify(outcome.result.reasons),
      JSON.stringify(outcome.metrics),
      JSON.stringify(outcome.result),
      outcome.combo,
      JSON.stringify(outcome.contexts),
      JSON.stringify(outcome.evidence),
      evidenceExpiresAt,
      configVersion,
    ]
  );
}

// Assesses one found session (no rating change yet); never throws
async function assessOne(
  userId: number,
  storedKey: string,
  session: FoundSession<RatingLapRow>,
  catalog: RatingCatalog,
  config: ConfigVersion,
  dryRun: boolean
): Promise<AssessmentOutcome> {
  try {
    const input = await buildSessionInput(userId, session, catalog);
    const { metrics, laps, result } = assessSession(input, config.config);
    const identity = sessionIdentity(input, metrics.wet);
    if (!dryRun) {
      await saveAssessment(
        userId,
        storedKey,
        session,
        {
          status: result.status,
          metrics,
          result,
          evidence: { laps, referenceId: input.reference?.id ?? null },
          combo: identity.combo,
          contexts: identity.contexts,
        },
        config.version
      );
    }
    return { key: storedKey, status: result.status, why: result.status === 'assessed' ? 'assessed' : (result.reasons[0]?.code ?? 'insufficient'), performance: result.performance };
  } catch (error) {
    console.error(`Driver rating: assessing session ${storedKey} of user ${userId} failed:`, error);
    if (!dryRun) await saveAssessment(userId, storedKey, session, { status: 'failed', error: error instanceof Error ? error.message : String(error) }, config.version).catch(() => {});
    return { key: storedKey, status: 'failed', why: 'error', performance: null };
  }
}

// ---------------------------------------------------------------- the rating

export type RebuildResult = { changed: boolean; snapshot: RatingSnapshot; previousDisplayed: number | null; revision: number; historyRows: number };

type StoredAssessed = { id: number; session_key: string; ended_at: Date; lap_count: number; combo: string; contexts: ContextRef[]; metrics: SessionMetrics; result: SessionResult; config_version: number | null };

const sameNumber = (a: number | null | undefined, b: number | null | undefined) => (a ?? null) === (b ?? null) || (a != null && b != null && Math.abs(a - b) < 1e-9);

// Rebuilds the driver's rating from their stored assessments under the active configuration, in one transaction
// under their lock. A session that simply comes after the last one appends one history row; anything else (a late
// session, a reassessed one, a new configuration, an Admin's rebuild) marks the old rows superseded and writes the
// timeline again, the reason on every new row.
export async function rebuildRating(userId: number, reason: ChangeReason, actorId: number | null = null, configOverride?: ConfigVersion): Promise<RebuildResult> {
  const config = configOverride ?? (await activeConfig());
  return transaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('driver_rating'), $1)`, [userId]);
    const { rows: assessed } = await client.query<StoredAssessed>(
      `SELECT id, session_key, ended_at, lap_count, combo, contexts, metrics, result, config_version
       FROM racingcoach."DriverSessionAssessments" WHERE user_id = $1 AND status IN ('assessed', 'insufficient') AND metrics IS NOT NULL`,
      [userId]
    );
    // Scored again under the active configuration wherever it was scored under another
    const sessions: (AssessedSession & { id: number })[] = [];
    for (const row of assessed) {
      let result = row.result;
      if (row.config_version !== config.version) {
        result = scoreSession(row.metrics, config.config);
        await client.query(
          `UPDATE racingcoach."DriverSessionAssessments" SET result = $2, status = $3, reasons = $4, config_version = $5, updated_at = now() WHERE id = $1`,
          [row.id, JSON.stringify(result), result.status, JSON.stringify(result.reasons), config.version]
        );
      }
      if (result.status === 'assessed') {
        sessions.push({ id: row.id, key: row.session_key, endedAt: row.ended_at.toISOString(), combo: row.combo, contexts: row.contexts, laps: row.lap_count, result });
      }
    }
    const idByKey = new Map(sessions.map((s) => [s.key, s.id]));
    const { state, timeline } = replayRating(sessions, config.config);
    const snap = snapshotOf(state, config.config);

    const { rows: current } = await client.query<{ revision: number; displayed: string | null; rating: number | null }>(
      `SELECT revision, displayed, rating FROM racingcoach."DriverRatingStates" WHERE user_id = $1`,
      [userId]
    );
    const previousDisplayed = current[0]?.displayed != null ? Number(current[0].displayed) : null;
    const { rows: history } = await client.query<{ id: number; assessment_id: number | null; new_rating: number | null; config_version: number; categories: Record<string, number>; confidence: string | null }>(
      `SELECT id, assessment_id, new_rating, config_version, categories, confidence FROM racingcoach."DriverRatingHistory"
       WHERE user_id = $1 AND superseded_at IS NULL AND assessment_id IS NOT NULL ORDER BY at, id`,
      [userId]
    );

    const matches = (i: number) =>
      history[i].assessment_id === idByKey.get(timeline[i].session.key) && sameNumber(history[i].new_rating, timeline[i].after.rating) &&
      history[i].config_version === config.version && history[i].confidence === timeline[i].after.confidence &&
      Object.keys(history[i].categories).length === Object.keys(timeline[i].categories).length &&
      Object.entries(timeline[i].categories).every(([key, score]) => history[i].categories[key] === score);
    const prefixMatches = history.length <= timeline.length && history.every((_, i) => matches(i));
    const unchanged = prefixMatches && history.length === timeline.length && sameNumber(previousDisplayed, snap.displayed);
    let revision = current[0]?.revision ?? 0;
    let historyRows = 0;
    if (!unchanged) {
      revision += 1;
      let toWrite = timeline;
      let rowReason: ChangeReason = reason;
      if (prefixMatches && reason === 'session') {
        toWrite = timeline.slice(history.length);
      } else {
        if (reason === 'session') rowReason = 'correction';
        await client.query(`UPDATE racingcoach."DriverRatingHistory" SET superseded_at = now() WHERE user_id = $1 AND superseded_at IS NULL`, [userId]);
      }
      for (const entry of toWrite) {
        await client.query(
          `INSERT INTO racingcoach."DriverRatingHistory"
             (user_id, assessment_id, revision, reason, at, previous_rating, new_rating, previous_displayed, new_displayed, underlying,
              classification, confidence, categories, contributions, step, config_version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
          [
            userId,
            idByKey.get(entry.session.key) ?? null,
            revision,
            rowReason,
            entry.session.endedAt,
            entry.before.rating,
            entry.after.rating,
            entry.before.displayed,
            entry.after.displayed,
            entry.after.underlying,
            entry.after.classification,
            entry.after.confidence,
            JSON.stringify(entry.categories),
            JSON.stringify(entry.contributions),
            JSON.stringify(entry.step),
            config.version,
          ]
        );
        historyRows += 1;
      }
      // A rewrite that changed nothing session by session (e.g. every session expired? never: assessments are kept)
      // still records why the rating moved when the displayed rating differs
      if (toWrite.length === 0 && !sameNumber(previousDisplayed, snap.displayed)) {
        await client.query(
          `INSERT INTO racingcoach."DriverRatingHistory"
             (user_id, revision, reason, at, previous_displayed, new_displayed, new_rating, underlying, classification, confidence, config_version)
           VALUES ($1, $2, $3, now(), $4, $5, $6, $7, $8, $9, $10)`,
          [userId, revision, rowReason, previousDisplayed, snap.displayed, snap.rating, snap.underlying, snap.classification, snap.confidence, config.version]
        );
        historyRows += 1;
      }
    }

    await client.query(
      `INSERT INTO racingcoach."DriverRatingStates"
         (user_id, revision, config_version, state, snapshot, underlying, rating, displayed, classification, confidence, laps, sessions, last_session_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now())
       ON CONFLICT (user_id) DO UPDATE SET revision = EXCLUDED.revision, config_version = EXCLUDED.config_version, state = EXCLUDED.state,
         snapshot = EXCLUDED.snapshot, underlying = EXCLUDED.underlying, rating = EXCLUDED.rating, displayed = EXCLUDED.displayed,
         classification = EXCLUDED.classification, confidence = EXCLUDED.confidence, laps = EXCLUDED.laps, sessions = EXCLUDED.sessions,
         last_session_at = EXCLUDED.last_session_at, updated_at = now()`,
      [
        userId,
        Math.max(revision, 1),
        config.version,
        JSON.stringify(state),
        JSON.stringify(snap),
        snap.underlying,
        snap.rating,
        snap.displayed,
        snap.classification,
        snap.confidence,
        state.laps,
        state.sessions,
        state.lastSessionAt,
      ]
    );
    await client.query(`DELETE FROM racingcoach."DriverContextPerformance" WHERE user_id = $1`, [userId]);
    for (const context of Object.values(state.contexts)) {
      await client.query(
        `INSERT INTO racingcoach."DriverContextPerformance" (user_id, kind, key, label, mean, evidence, sessions, laps, last_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [userId, context.kind, context.key, context.label.slice(0, 300), context.mean, context.evidence, context.sessions, context.laps, context.lastAt]
      );
    }
    if (reason !== 'session') {
      await audit(actorId, userId, 'rebuild', { reason, configVersion: config.version, displayed: snap.displayed, previousDisplayed }, client);
    }
    return { changed: !unchanged, snapshot: snap, previousDisplayed, revision: Math.max(revision, 1), historyRows };
  });
}

// ---------------------------------------------------------------- processing one driver

export type ProcessOptions = {
  // Assess sessions driven before processing started (a backfill)
  includeBeforeActivation?: boolean;
  reprocess?: boolean;
  sessionKey?: string;
  dryRun?: boolean;
  reason?: ChangeReason;
  actorId?: number | null;
  now?: Date;
  catalog?: RatingCatalog;
};

export type ProcessResult = { found: number; assessed: AssessmentOutcome[]; skipped: Record<string, number>; rebuild: RebuildResult | null; locked: boolean };

// Finds the driver's settled sessions that need assessing, assesses them and rebuilds the rating when anything
// changed. Holds the driver's session-level lock throughout, so only one process works on a driver at a time; a driver
// another server is already working on is skipped (locked) and picked up at the next scan.
export async function processDriver(userId: number, options: ProcessOptions = {}): Promise<ProcessResult> {
  const settings = await readRatingSettings();
  const config = await activeConfig();
  const now = options.now ?? new Date();
  const activatedAt = options.includeBeforeActivation || !settings.activatedAt ? null : new Date(settings.activatedAt);
  return withClient(async (lockClient) => {
    const { rows } = await lockClient.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock(hashtext('driver_rating_process'), $1) AS locked`, [userId]);
    if (!rows[0]?.locked) return { found: 0, assessed: [], skipped: {}, rebuild: null, locked: true };
    try {
      // A day before activation, so a session that began just before it is found whole
      const [retry] = await query(`SELECT 1 FROM racingcoach."DriverSessionAssessments"
        WHERE user_id=$1 AND next_attempt_at <= now() AND attempts < $2 LIMIT 1`, [userId, MAX_ATTEMPTS]);
      const since = activatedAt && !retry ? new Date(activatedAt.getTime() - 86_400_000) : null;
      const laps = await readRatingLaps(userId, since);
      const found = findSessions(laps);
      const known = await readKnownSessions(userId);
      const decisions = decideSessions(found, known, { now, settleMs: SETTLE_MS, activatedAt, maxAttempts: MAX_ATTEMPTS, reprocess: options.reprocess });
      const skipped: Record<string, number> = {};
      const assessed: AssessmentOutcome[] = [];
      const todo = decisions.filter((d) => {
        if (options.sessionKey && (d.action !== 'assess' || d.storedKey !== options.sessionKey)) return false;
        if (d.action === 'skip') skipped[d.why] = (skipped[d.why] ?? 0) + 1;
        return d.action === 'assess';
      });
      if (options.sessionKey && !todo.length) throw new Error('Session laps are incomplete, expired or still uploading');
      const catalog = todo.length > 0 ? (options.catalog ?? (await readRatingCatalog())) : null;
      for (const decision of todo) {
        if (decision.action !== 'assess') continue;
        assessed.push(await assessOne(userId, decision.storedKey, decision.session, catalog!, config, !!options.dryRun));
      }
      const anyChange = assessed.some((a) => a.status !== 'failed');
      let rebuild: RebuildResult | null = null;
      if (anyChange && !options.dryRun) {
        // A session that isn't the newest assessed one, or one assessed again, rewrites the history
        const late = decisions.some((d) => d.action === 'assess' && d.why !== 'new');
        rebuild = await rebuildRating(userId, options.reason ?? (late ? 'correction' : 'session'), options.actorId ?? null, config);
      }
      return { found: options.sessionKey ? todo.length : found.length, assessed, skipped, rebuild, locked: false };
    } finally {
      await lockClient.query(`SELECT pg_advisory_unlock(hashtext('driver_rating_process'), $1)`, [userId]).catch(() => {});
    }
  });
}

// ---------------------------------------------------------------- the scan's queue

// Drivers with laps uploaded since the last scan join the queue (by the laps' primary key, so no new index on the
// laps table is needed); returns how many joined
export async function enqueueNewLaps(): Promise<number> {
  return transaction(async (client) => {
    // Failed reads get another chance even when the driver uploads nothing else.
    await client.query(`INSERT INTO racingcoach."DriverRatingQueue" (user_id, touched_at)
      SELECT DISTINCT user_id, now() - interval '21 minutes' FROM racingcoach."DriverSessionAssessments"
      WHERE next_attempt_at <= now() AND attempts < $1 ON CONFLICT DO NOTHING`, [MAX_ATTEMPTS]);
    const { rows: cursor } = await client.query<{ value: string }>(`SELECT value FROM racingcoach."SiteSettings" WHERE key = $1 FOR UPDATE`, [SCAN_KEY]);
    const lastLapId = cursor[0] ? Number(JSON.parse(cursor[0].value).lastLapId) || 0 : 0;
    const { rows } = await client.query<{ user_id: number; max_id: number }>(
      `SELECT user_id, max(id) AS max_id FROM racingcoach."CollectorLaps" WHERE id > $1 GROUP BY user_id`,
      [lastLapId]
    );
    if (rows.length === 0) return 0;
    for (const row of rows) {
      await client.query(
        `INSERT INTO racingcoach."DriverRatingQueue" (user_id, touched_at) VALUES ($1, now())
         ON CONFLICT (user_id) DO UPDATE SET touched_at = now()`,
        [row.user_id]
      );
    }
    const max = Math.max(...rows.map((r) => Number(r.max_id)));
    await client.query(
      `INSERT INTO racingcoach."SiteSettings" (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [SCAN_KEY, JSON.stringify({ lastLapId: max })]
    );
    return rows.length;
  });
}

// Drivers whose newest laps have settled, oldest first
export async function settledQueue(limit: number): Promise<number[]> {
  const rows = await query<{ user_id: number }>(
    `SELECT user_id FROM racingcoach."DriverRatingQueue" WHERE touched_at < now() - $1 * interval '1 millisecond' ORDER BY touched_at LIMIT $2`,
    [SETTLE_MS, limit]
  );
  return rows.map((r) => r.user_id);
}

// Off the queue, unless more laps arrived while it was worked on (or a session wasn't settled yet)
export async function dequeue(userId: number, startedAt: Date, keep: boolean) {
  if (keep) {
    await query(`UPDATE racingcoach."DriverRatingQueue" SET touched_at = now() WHERE user_id = $1`, [userId]);
    return;
  }
  await query(`DELETE FROM racingcoach."DriverRatingQueue" WHERE user_id = $1 AND touched_at <= $2`, [userId, startedAt]);
}

// The per-lap evidence of sessions whose laps have all expired is cleared (the measurements and scores stay); returns
// how many sessions were cleared
export async function stripExpiredEvidence(): Promise<number> {
  const rows = await query(
    `UPDATE racingcoach."DriverSessionAssessments" SET evidence = NULL, evidence_expires_at = NULL, updated_at = now()
     WHERE evidence IS NOT NULL AND evidence_expires_at < now() RETURNING id`
  );
  return rows.length;
}

export { type RatingState };
