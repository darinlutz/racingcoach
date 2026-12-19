import { query } from '../db';
import { ensureUserSchema } from '../users';
import { isCommProfile, parseCommsSettings, type CommProfile, type CommsSettings } from './comms';
import type { Decision } from './radioEngine';

// Live Radio's Communication Intelligence storage (docs/live-radio.md): the Admin's settings ("SiteSettings" key
// live_radio_comms), each driver's Communication Profile choice ("Users".live_radio_profile) and the Communication
// Decision Log (racingcoach."LiveRadioDecisions", liveRadioSchema.ts). Decisions are written in batches a few seconds
// apart, never in the radio's way; a failed write is logged and dropped.

const SETTINGS_KEY = 'live_radio_comms';
const CACHE_MS = 30_000;
// The log keeps 30 days
const KEEP_DAYS = 30;

const g = globalThis as unknown as {
  liveRadioComms?: { settings: { at: number; value: CommsSettings } | null; queue: unknown[][]; flushing: boolean; purgedAt: number };
};
const s = (g.liveRadioComms ??= { settings: null, queue: [], flushing: false, purgedAt: 0 });

export async function getCommsSettings(): Promise<CommsSettings> {
  const now = Date.now();
  if (s.settings && now - s.settings.at < CACHE_MS) return s.settings.value;
  try {
    await ensureUserSchema();
    const rows = await query<{ value: string }>('SELECT value FROM racingcoach."SiteSettings" WHERE key = $1', [SETTINGS_KEY]);
    s.settings = { at: now, value: parseCommsSettings(rows[0] ? JSON.parse(rows[0].value) : {}) };
  } catch (error) {
    console.error('Live Radio communication settings unavailable, using the defaults:', error);
    s.settings = { at: now, value: s.settings?.value ?? parseCommsSettings({}) };
  }
  return s.settings.value;
}

export async function setCommsSettings(raw: unknown, userId: number): Promise<CommsSettings> {
  const value = parseCommsSettings(raw);
  await ensureUserSchema();
  await query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [SETTINGS_KEY, JSON.stringify(value), userId]
  );
  s.settings = { at: Date.now(), value };
  return value;
}

// The driver's own profile choice; null is automatic
export async function getProfileChoice(userId: number): Promise<CommProfile | null> {
  await ensureUserSchema();
  const rows = await query<{ live_radio_profile: string }>('SELECT live_radio_profile FROM racingcoach."Users" WHERE id = $1', [userId]);
  const value = rows[0]?.live_radio_profile;
  return isCommProfile(value) ? value : null;
}

export async function setProfileChoice(userId: number, profile: CommProfile | null): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET live_radio_profile = $2 WHERE id = $1', [userId, profile ?? '']);
}

// ---- The Communication Decision Log ----

export function logDecisions(userId: number, radioSessionId: string | null, decisions: readonly Decision[]): void {
  for (const d of decisions) {
    const i = d.insight;
    s.queue.push([
      userId,
      radioSessionId,
      new Date(d.at),
      d.insight.lap,
      i.category,
      i.key.slice(0, 200),
      i.message.slice(0, 1000),
      i.priority,
      d.score?.total ?? null,
      d.score?.severity ?? i.severity,
      i.confidence,
      d.score?.novelty ?? null,
      d.score?.actionability ?? i.actionability,
      d.workload,
      d.profile,
      d.outcome,
      d.reason.slice(0, 500),
      JSON.stringify({ score: d.score, facts: i.facts, corner: i.corner ?? null }),
    ]);
  }
  if (s.queue.length > 2000) s.queue.splice(0, s.queue.length - 2000);
  if (!s.flushing) {
    s.flushing = true;
    setTimeout(() => void flush(), 3_000).unref?.();
  }
}

async function flush(): Promise<void> {
  const rows = s.queue.splice(0, 200);
  try {
    if (rows.length) {
      await ensureUserSchema();
      const values: unknown[] = [];
      const tuples = rows.map((r) => {
        const base = values.length;
        values.push(...r);
        return `(${r.map((_, j) => `$${base + j + 1}${j === 17 ? '::jsonb' : ''}`).join(', ')})`;
      });
      await query(
        `INSERT INTO racingcoach."LiveRadioDecisions"
           (user_id, radio_session_id, at, lap, category, insight_key, message, priority, score, severity, confidence, novelty,
            actionability, workload, profile, decision, reason, breakdown)
         VALUES ${tuples.join(', ')}`,
        values
      );
    }
    if (Date.now() - s.purgedAt > 3_600_000) {
      s.purgedAt = Date.now();
      await query(`DELETE FROM racingcoach."LiveRadioDecisions" WHERE at < now() - make_interval(days => $1)`, [KEEP_DAYS]);
    }
  } catch (error) {
    console.error('Live Radio decision log write failed:', error instanceof Error ? error.message : error);
  } finally {
    s.flushing = false;
    if (s.queue.length) {
      s.flushing = true;
      setTimeout(() => void flush(), 3_000).unref?.();
    }
  }
}

export type DecisionFilter = { days?: number; decision?: string | null; category?: string | null; userId?: number | null; sessionId?: string | null; limit?: number };

export type DecisionRow = {
  id: number;
  at: string;
  userId: number;
  userName: string | null;
  radioSessionId: string | null;
  lap: number | null;
  category: string;
  key: string;
  message: string;
  priority: number;
  score: number | null;
  severity: number | null;
  confidence: number | null;
  novelty: number | null;
  actionability: number | null;
  workload: string;
  profile: string;
  decision: string;
  reason: string;
  breakdown: unknown;
};

export type DecisionSummary = {
  total: number;
  byDecision: Record<string, number>;
  byCategory: Record<string, number>;
  byProfile: Record<string, number>;
  sessions: number;
  // Transmitted messages per radio hour, over sessions with any decision
  transmittedPerHour: number | null;
  averageScoreTransmitted: number | null;
};

const clampInt = (n: unknown, lo: number, hi: number, d: number) => (typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi ? n : d);

export async function readDecisions(filter: DecisionFilter): Promise<{ rows: DecisionRow[]; summary: DecisionSummary }> {
  await ensureUserSchema();
  const days = clampInt(filter.days, 1, 30, 7);
  const limit = clampInt(filter.limit, 1, 1000, 300);
  const where = ['d.at >= now() - make_interval(days => $1)'];
  const params: unknown[] = [days];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (filter.decision) add('d.decision = ?', filter.decision);
  if (filter.category) add('d.category = ?', filter.category);
  if (filter.userId) add('d.user_id = ?', filter.userId);
  if (filter.sessionId && /^[0-9a-f-]{36}$/i.test(filter.sessionId)) add('d.radio_session_id = ?::uuid', filter.sessionId);
  const clause = where.join(' AND ');
  const rows = await query<{
    id: string; at: Date; user_id: number; user_name: string | null; radio_session_id: string | null; lap: number | null; category: string;
    insight_key: string; message: string; priority: number; score: number | null; severity: number | null; confidence: number | null;
    novelty: number | null; actionability: number | null; workload: string; profile: string; decision: string; reason: string; breakdown: unknown;
  }>(
    `SELECT d.*, u.user_name FROM racingcoach."LiveRadioDecisions" d
     LEFT JOIN racingcoach."Users" u ON u.id = d.user_id
     WHERE ${clause} ORDER BY d.at DESC, d.id DESC LIMIT ${limit}`,
    params
  );
  const agg = await query<{ decision: string; category: string; profile: string; n: number; avg_score: number | null }>(
    `SELECT decision, category, profile, count(*)::int AS n, avg(score)::real AS avg_score FROM racingcoach."LiveRadioDecisions" d
     WHERE ${clause} GROUP BY decision, category, profile`,
    params
  );
  const hours = await query<{ sessions: number; hours: number | null }>(
    `SELECT count(DISTINCT s.id)::int AS sessions,
            sum(EXTRACT(EPOCH FROM (COALESCE(s.ended_at, s.last_seen_at) - s.started_at)) / 3600)::real AS hours
     FROM racingcoach."LiveRadioSessions" s
     WHERE s.id IN (SELECT DISTINCT d.radio_session_id FROM racingcoach."LiveRadioDecisions" d WHERE ${clause} AND d.radio_session_id IS NOT NULL)`,
    params
  );
  const summary: DecisionSummary = { total: 0, byDecision: {}, byCategory: {}, byProfile: {}, sessions: hours[0]?.sessions ?? 0, transmittedPerHour: null, averageScoreTransmitted: null };
  let scoreSum = 0;
  let scored = 0;
  for (const a of agg) {
    summary.total += a.n;
    summary.byDecision[a.decision] = (summary.byDecision[a.decision] ?? 0) + a.n;
    summary.byCategory[a.category] = (summary.byCategory[a.category] ?? 0) + a.n;
    summary.byProfile[a.profile] = (summary.byProfile[a.profile] ?? 0) + a.n;
    if (a.decision === 'transmitted' && a.avg_score != null) {
      scoreSum += a.avg_score * a.n;
      scored += a.n;
    }
  }
  const h = hours[0]?.hours ?? 0;
  if (h > 0.01) summary.transmittedPerHour = Math.round(((summary.byDecision.transmitted ?? 0) / h) * 10) / 10;
  if (scored) summary.averageScoreTransmitted = Math.round(scoreSum / scored);
  return {
    rows: rows.map((r) => ({
      id: Number(r.id),
      at: r.at.toISOString(),
      userId: r.user_id,
      userName: r.user_name,
      radioSessionId: r.radio_session_id,
      lap: r.lap,
      category: r.category,
      key: r.insight_key,
      message: r.message,
      priority: r.priority,
      score: r.score,
      severity: r.severity,
      confidence: r.confidence,
      novelty: r.novelty,
      actionability: r.actionability,
      workload: r.workload,
      profile: r.profile,
      decision: r.decision,
      reason: r.reason,
      breakdown: r.breakdown,
    })),
    summary,
  };
}
