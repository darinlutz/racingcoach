import { query } from '@/lib/db';
import { ensureUserSchema } from '@/lib/users';
import { replayRating, snapshot as snapshotOf, type AssessedSession, type ContextRef } from './aggregate';
import { configProblems, parseDriverRatingConfig } from './config';
import { scoreSession, type SessionMetrics, type SessionResult } from './session';
import { activeConfig, readRatingSettings } from './store';

// Admin > Driver Rating's reads (docs/driver-rating.md): the overview, the inspector and the Rating Simulator. Only the
// Admin routes call these; the simulator replays stored measurements under another configuration and writes nothing.

export async function readOverview() {
  await ensureUserSchema();
  const settings = await readRatingSettings();
  const active = await activeConfig();
  const [counts] = await query<{
    unrated: number;
    average: number | null;
    reference: number;
    rated: number;
    assessed: number;
    insufficient: number;
    failed: number;
    queued: number;
    coaching_ai: number;
    coaching_fallback: number;
  }>(
    `SELECT
       (SELECT count(*) FROM racingcoach."Users" u LEFT JOIN racingcoach."DriverRatingStates" s ON s.user_id=u.id WHERE s.displayed IS NULL)::int AS unrated,
       (SELECT avg(displayed) FROM racingcoach."DriverRatingStates")::float AS average,
       (SELECT count(*) FROM racingcoach."DriverSessionAssessments" WHERE status='assessed' AND metrics #>> '{pace,status}'='measured')::int AS reference,
       (SELECT count(*) FROM racingcoach."DriverRatingStates" WHERE displayed IS NOT NULL)::int AS rated,
       (SELECT count(*) FROM racingcoach."DriverSessionAssessments" WHERE status = 'assessed')::int AS assessed,
       (SELECT count(*) FROM racingcoach."DriverSessionAssessments" WHERE status = 'insufficient')::int AS insufficient,
       (SELECT count(*) FROM racingcoach."DriverSessionAssessments" WHERE status = 'failed')::int AS failed,
       (SELECT count(*) FROM racingcoach."DriverRatingQueue")::int AS queued,
       (SELECT count(*) FROM racingcoach."DriverCoachingAssessments" WHERE status = 'ai' AND created_at > now() - interval '30 days')::int AS coaching_ai,
       (SELECT count(*) FROM racingcoach."DriverCoachingAssessments" WHERE status = 'fallback' AND created_at > now() - interval '30 days')::int AS coaching_fallback`
  );
  const recent = await query<{user_id: number; displayed: number; at: string}>(
    `SELECT user_id, displayed::float, updated_at::text AS at FROM racingcoach."DriverRatingStates"
     WHERE displayed IS NOT NULL ORDER BY updated_at DESC LIMIT 10`
  );
  const histogram = await query<{rating: number; drivers: number}>(
    `SELECT floor(displayed)::int AS rating, count(*)::int AS drivers FROM racingcoach."DriverRatingStates"
     WHERE displayed IS NOT NULL GROUP BY 1 ORDER BY 1`
  );
  const distribution = await query<{ classification: string; confidence: string | null; drivers: number }>(
    `SELECT classification, confidence, count(*)::int AS drivers FROM racingcoach."DriverRatingStates"
     WHERE displayed IS NOT NULL GROUP BY classification, confidence`
  );
  const reasons = await query<{ code: string; sessions: number }>(
    `SELECT r->>'code' AS code, count(*)::int AS sessions FROM racingcoach."DriverSessionAssessments", jsonb_array_elements(reasons) r
     WHERE status = 'insufficient' GROUP BY 1 ORDER BY 2 DESC LIMIT 10`
  );
  const recentFailures = await query<{ user_id: number; session_key: string; error: string | null; attempts: number; updated_at: Date }>(
    `SELECT user_id, session_key, error, attempts, updated_at FROM racingcoach."DriverSessionAssessments"
     WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 10`
  );
  return {
    settings,
    activeVersion: active.version,
    methodology: active.methodology,
    counts: {
      unrated: counts.unrated,
      average: counts.average?.toFixed(1) ?? "—",
      reference: `${counts.reference} / ${counts.assessed}`,
      rated: counts.rated,
      assessed: counts.assessed,
      insufficient: counts.insufficient,
      failed: counts.failed,
      queued: counts.queued,
      coachingAi: counts.coaching_ai,
      coachingFallback: counts.coaching_fallback,
    },
    recent, histogram, distribution,
    insufficientReasons: reasons,
    recentFailures: recentFailures.map((f) => ({ ...f, updated_at: f.updated_at.toISOString() })),
  };
}

// A driver by account ID or email address (exact, case ignored)
export async function findDriver(term: string): Promise<{ id: number; userName: string; email: string; role: string | null } | null> {
  await ensureUserSchema();
  const id = /^\d+$/.test(term.trim()) ? Number(term.trim()) : null;
  const [row] = await query<{ id: number; user_name: string; email_address: string; role: string | null }>(
    `SELECT id, user_name, email_address, role FROM racingcoach."Users" WHERE ($1::int IS NOT NULL AND id = $1) OR lower(email_address) = lower($2) LIMIT 1`,
    [id, term.trim()]
  );
  return row ? { id: row.id, userName: row.user_name, email: row.email_address, role: row.role } : null;
}

// Everything about one driver's rating, for the inspector
export async function inspectDriver(userId: number) {
  await ensureUserSchema();
  const [state] = await query(`SELECT * FROM racingcoach."DriverRatingStates" WHERE user_id = $1`, [userId]);
  const sessions = await query(
    `SELECT id, session_key, simulator, car, track, session_type, started_at, ended_at, lap_count, position_laps, status, reasons, metrics,
            result, evidence, evidence_expires_at, combo, config_version, attempts, error, next_attempt_at, updated_at
     FROM racingcoach."DriverSessionAssessments" WHERE user_id = $1 ORDER BY ended_at DESC LIMIT 200`,
    [userId]
  );
  const history = await query(
    `SELECT id, assessment_id, revision, reason, at, previous_displayed, new_displayed, previous_rating, new_rating, underlying, classification,
            confidence, categories, contributions, step, config_version, superseded_at
     FROM racingcoach."DriverRatingHistory" WHERE user_id = $1 ORDER BY at DESC, id DESC LIMIT 300`,
    [userId]
  );
  const contexts = await query(
    `SELECT kind, key, label, mean, evidence, sessions, laps, last_at FROM racingcoach."DriverContextPerformance" WHERE user_id = $1 ORDER BY kind, mean DESC`,
    [userId]
  );
  const coaching = await query(
    `SELECT revision, language, status, assessment, facts, recommendations, created_at FROM racingcoach."DriverCoachingAssessments"
     WHERE user_id = $1 ORDER BY created_at DESC LIMIT 5`,
    [userId]
  );
  const auditRows = await query(
    `SELECT actor_id, action, details, created_at FROM racingcoach."DriverRatingAudit" WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [userId]
  );
  return { state: state ?? null, sessions, history, contexts, coaching, audit: auditRows };
}

type StoredSession = { session_key: string; ended_at: Date; combo: string; contexts: ContextRef[]; lap_count: number; metrics: SessionMetrics };

// The driver's rating under a candidate configuration beside the active one's, from their stored measurements: nothing
// is written, so production ratings never change
export async function simulateDriver(userId: number, candidate: unknown) {
  const problems = configProblems(candidate);
  if (problems.length > 0) return { problems };
  const config = parseDriverRatingConfig(candidate);
  const active = (await activeConfig()).config;
  const rows = await query<StoredSession>(
    `SELECT session_key, ended_at, combo, contexts, lap_count, metrics FROM racingcoach."DriverSessionAssessments"
     WHERE user_id = $1 AND status IN ('assessed', 'insufficient') AND metrics IS NOT NULL`,
    [userId]
  );
  const run = (c: typeof config) => {
    const sessions: AssessedSession[] = rows.map((r) => ({
      key: r.session_key,
      endedAt: r.ended_at.toISOString(),
      combo: r.combo,
      contexts: r.contexts,
      laps: r.lap_count,
      result: scoreSession(r.metrics, c) as SessionResult,
    }));
    const { state, timeline } = replayRating(sessions, c);
    return {
      snapshot: snapshotOf(state, c),
      categories: Object.fromEntries(Object.entries(state.categories).map(([k, v]) => [k, Math.round(v!.mean * 10) / 10])),
      timeline: timeline.map((t) => ({ at: t.session.endedAt, displayed: t.after.displayed })),
    };
  };
  return { problems: [], sessions: rows.length, active: run(active), candidate: run(config) };
}
