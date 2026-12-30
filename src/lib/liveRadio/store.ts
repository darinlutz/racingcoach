import { randomUUID } from 'node:crypto';
import { query } from '../db';
import { ensureUserSchema } from '../users';
import { conversationUsage } from './elevenLabsAgent';
import { billedSeconds, monthStart, settledUsage, STALE_SESSION_SECONDS } from './rules';
import { parseLiveRadioSettings, type LiveRadioSettings, type LiveRadioTier } from './settings';

// RacingCoach Live Radio's storage (docs/live-radio.md): its settings ("SiteSettings" key live_radio) and each
// connection to the Race Engineer agent (racingcoach."LiveRadioSessions", liveRadioSchema.ts, run by ensureUserSchema).
// A session belongs to one account; every read and write here takes the account's ID with the session's, so a session
// ID from a browser can never reach another account's row.

const SETTINGS_KEY = 'live_radio';
const SETTINGS_CACHE_MS = 30_000;
// Latency samples kept per session, the newest
const MAX_LATENCY_SAMPLES = 400;

const store = globalThis as unknown as { liveRadioStore?: { settings: { at: number; value: LiveRadioSettings } | null } };
const s = (store.liveRadioStore ??= { settings: null });

export async function getLiveRadioSettings(): Promise<LiveRadioSettings> {
  const now = Date.now();
  if (s.settings && now - s.settings.at < SETTINGS_CACHE_MS) return s.settings.value;
  try {
    await ensureUserSchema();
    const rows = await query<{ value: string }>('SELECT value FROM racingcoach."SiteSettings" WHERE key = $1', [SETTINGS_KEY]);
    s.settings = { at: now, value: parseLiveRadioSettings(rows[0] ? JSON.parse(rows[0].value) : {}) };
  } catch (error) {
    console.error('Live Radio settings unavailable, using the defaults:', error);
    s.settings = { at: now, value: s.settings?.value ?? parseLiveRadioSettings({}) };
  }
  return s.settings.value;
}

export async function setLiveRadioSettings(raw: unknown, userId: number): Promise<LiveRadioSettings> {
  const value = parseLiveRadioSettings(raw);
  await ensureUserSchema();
  await query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [SETTINGS_KEY, JSON.stringify(value), userId]
  );
  s.settings = { at: Date.now(), value };
  return value;
}

type SessionRow = {
  id: string;
  started_at: Date;
  last_seen_at: Date;
  ended_at: Date | null;
  provider_seconds: number | null;
};

// Seconds of Live Radio the account used this calendar month (UTC). Sessions whose browser went quiet are closed first,
// counted to their last heartbeat
export async function usedSecondsThisMonth(userId: number, now = new Date()): Promise<number> {
  await ensureUserSchema();
  await closeStaleSessions(userId);
  const rows = await query<SessionRow>(
    `SELECT id, started_at, last_seen_at, ended_at, provider_seconds FROM racingcoach."LiveRadioSessions"
     WHERE user_id = $1 AND started_at >= $2`,
    [userId, monthStart(now)]
  );
  return rows.reduce(
    (sum, r) => sum + billedSeconds({ startedAt: r.started_at, lastSeenAt: r.last_seen_at, endedAt: r.ended_at, providerSeconds: r.provider_seconds }),
    0
  );
}

async function closeStaleSessions(userId: number): Promise<void> {
  await query(
    `UPDATE racingcoach."LiveRadioSessions" SET ended_at = last_seen_at, end_reason = 'stale'
     WHERE user_id = $1 AND ended_at IS NULL AND last_seen_at < now() - make_interval(secs => $2)`,
    [userId, STALE_SESSION_SECONDS]
  );
}

// A new connection: any other open one of the account is ended first (one at a time, so reconnecting never adds a
// second conversation), and the new row is written before the token is asked for
export async function startSession(input: { userId: number; agentId: string; tier: LiveRadioTier; mode: string; maxSeconds: number }): Promise<string> {
  await ensureUserSchema();
  await query(
    `UPDATE racingcoach."LiveRadioSessions" SET ended_at = now(), end_reason = 'superseded'
     WHERE user_id = $1 AND ended_at IS NULL`,
    [input.userId]
  );
  const id = randomUUID();
  await query(
    `INSERT INTO racingcoach."LiveRadioSessions" (id, user_id, agent_id, tier, mode, max_seconds) VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, input.userId, input.agentId, input.tier, input.mode, Math.round(input.maxSeconds)]
  );
  return id;
}

export async function attachConversation(userId: number, sessionId: string, conversationId: string | null): Promise<void> {
  await query(`UPDATE racingcoach."LiveRadioSessions" SET conversation_id = $3 WHERE id = $2 AND user_id = $1`, [userId, sessionId, conversationId]);
}

// The token couldn't be had: the row is closed at once and counts nothing
export async function abandonSession(userId: number, sessionId: string): Promise<void> {
  await query(
    `UPDATE racingcoach."LiveRadioSessions" SET ended_at = started_at, last_seen_at = started_at, end_reason = 'tokenFailed'
     WHERE id = $2 AND user_id = $1`,
    [userId, sessionId]
  );
}

export type OpenSession = { id: string; conversationId: string | null; startedAt: Date; maxSeconds: number };

// The account's session if it's still open (not ended, heard from recently); null otherwise
export async function openSession(userId: number, sessionId: string): Promise<OpenSession | null> {
  const rows = await query<{ id: string; conversation_id: string | null; started_at: Date; max_seconds: number }>(
    `SELECT id, conversation_id, started_at, max_seconds FROM racingcoach."LiveRadioSessions"
     WHERE id = $2 AND user_id = $1 AND ended_at IS NULL AND last_seen_at >= now() - make_interval(secs => $3)`,
    [userId, sessionId, STALE_SESSION_SECONDS]
  );
  const r = rows[0];
  return r ? { id: r.id, conversationId: r.conversation_id, startedAt: r.started_at, maxSeconds: r.max_seconds } : null;
}

export type SessionReport = {
  mode?: string;
  profile?: string;
  connectMs?: number | null;
  turns?: number;
  interruptions?: number;
  toolCalls?: number;
  toolErrors?: number;
  // New latency samples since the last report (ms from the end of the driver's speech to the engineer being heard)
  latencyMs?: number[];
};

// A heartbeat or the end of a session, from its browser: the server's clock is what counts, the counters are the
// browser's. Returns false when the session isn't the account's or is already over
export async function reportSession(userId: number, sessionId: string, report: SessionReport, end: { reason: string } | null): Promise<boolean> {
  const latency = (report.latencyMs ?? []).filter((n) => Number.isInteger(n) && n >= 0 && n <= 120_000).slice(-50);
  const rows = await query<{ id: string }>(
    `UPDATE racingcoach."LiveRadioSessions" SET
       last_seen_at = now(),
       ended_at = CASE WHEN $3::text IS NULL THEN NULL ELSE now() END,
       end_reason = COALESCE($3, end_reason),
       mode = COALESCE($4, mode),
       profile = COALESCE($5, profile),
       connect_ms = COALESCE($6, connect_ms),
       turns = GREATEST(turns, COALESCE($7, 0)),
       interruptions = GREATEST(interruptions, COALESCE($8, 0)),
       tool_calls = GREATEST(tool_calls, COALESCE($9, 0)),
       tool_errors = GREATEST(tool_errors, COALESCE($10, 0)),
       latency_ms = (latency_ms || $11::int[])[GREATEST(1, cardinality(latency_ms || $11::int[]) - $12 + 1):]
     WHERE id = $2 AND user_id = $1 AND ended_at IS NULL
     RETURNING id`,
    [
      userId,
      sessionId,
      end?.reason ?? null,
      report.mode ?? null,
      report.profile ?? null,
      report.connectMs ?? null,
      report.turns ?? null,
      report.interruptions ?? null,
      report.toolCalls ?? null,
      report.toolErrors ?? null,
      latency,
      MAX_LATENCY_SAMPLES,
    ]
  );
  if (rows.length && end) scheduleReconciliation(userId, sessionId);
  return rows.length > 0;
}

// ElevenLabs' own duration and cost of a finished conversation, read back a little after it ends (they're written
// once its analysis is done) so usage counts what ElevenLabs billed when that's more than the heartbeats showed
const RECONCILE_DELAYS_MS = [20_000, 120_000];

function scheduleReconciliation(userId: number, sessionId: string, attempt = 0): void {
  const delay = RECONCILE_DELAYS_MS[attempt];
  if (delay == null) return;
  setTimeout(() => {
    void reconcile(userId, sessionId).then(
      (done) => {
        if (!done) scheduleReconciliation(userId, sessionId, attempt + 1);
      },
      (error) => console.warn('Live Radio: could not read the conversation back from ElevenLabs:', error instanceof Error ? error.message : error)
    );
  }, delay).unref?.();
}

async function reconcile(userId: number, sessionId: string): Promise<boolean> {
  const rows = await query<{ conversation_id: string | null }>(
    `SELECT conversation_id FROM racingcoach."LiveRadioSessions" WHERE id = $2 AND user_id = $1`,
    [userId, sessionId]
  );
  const conversationId = rows[0]?.conversation_id;
  if (!conversationId) return true;
  const usage = await conversationUsage(conversationId);
  if (usage?.state !== 'done') return false;
  await query(
    `UPDATE racingcoach."LiveRadioSessions" SET provider_seconds = $3, provider_cost = $4, provider_checked_at = now()
     WHERE id = $2 AND user_id = $1`,
    [userId, sessionId, usage.seconds, usage.cost]
  );
  return true;
}

// Ended sessions ElevenLabs hasn't confirmed yet are looked up before the account may connect again, as what a browser
// reports isn't proof: one that never sends a heartbeat, or says it ended while its conversation runs on, would
// otherwise count next to nothing (settledUsage in rules.ts). The newest SETTLE_SESSIONS each time.
const SETTLE_SESSIONS = 10;

export async function settleSessions(userId: number, now = new Date()): Promise<void> {
  await ensureUserSchema();
  await closeStaleSessions(userId);
  const rows = await query<{ id: string; conversation_id: string; started_at: Date; ended_at: Date; max_seconds: number }>(
    `SELECT id, conversation_id, started_at, ended_at, max_seconds FROM racingcoach."LiveRadioSessions"
     WHERE user_id = $1 AND started_at >= $2 AND ended_at IS NOT NULL AND conversation_id IS NOT NULL AND provider_checked_at IS NULL
     ORDER BY started_at DESC LIMIT ${SETTLE_SESSIONS}`,
    [userId, monthStart(now)]
  );
  await Promise.all(
    rows.map(async (r) => {
      try {
        const usage = await conversationUsage(r.conversation_id);
        const settled = usage && settledUsage(usage, { startedAt: r.started_at, endedAt: r.ended_at, maxSeconds: r.max_seconds }, now);
        if (!settled) return;
        await query(
          `UPDATE racingcoach."LiveRadioSessions" SET provider_seconds = $3, provider_cost = COALESCE($4, provider_cost),
             provider_checked_at = CASE WHEN $5::boolean THEN now() END
           WHERE id = $2 AND user_id = $1 AND provider_checked_at IS NULL`,
          [userId, r.id, settled.seconds, usage.cost, settled.final]
        );
      } catch (error) {
        console.warn('Live Radio: could not settle a session with ElevenLabs:', error instanceof Error ? error.message : error);
      }
    })
  );
}

// ---- Tool executions (server memory, for the Admin page's Engineering Tool Manager) ----

type ToolStats = { count: number; errors: number; samples: number[]; lastAt: number | null; lastError: string | null };
const toolState = globalThis as unknown as { liveRadioTools?: Map<string, ToolStats> };
const tools = (toolState.liveRadioTools ??= new Map());

export function recordToolExecution(name: string, ms: number, error: string | null): void {
  const stats = tools.get(name) ?? { count: 0, errors: 0, samples: [], lastAt: null, lastError: null };
  stats.count += 1;
  stats.lastAt = Date.now();
  stats.samples.push(ms);
  if (stats.samples.length > 500) stats.samples.shift();
  if (error) {
    stats.errors += 1;
    stats.lastError = error.slice(0, 200);
  }
  tools.set(name, stats);
}

export const toolExecutionStats = (): ReadonlyMap<string, ToolStats> => tools;

// ---- The Admin page's figures ----

export type LiveRadioReport = {
  active: number;
  sessions: number;
  minutes: number;
  providerMinutes: number;
  providerCost: number;
  failures: number;
  latencySamples: number[];
  connectSamples: number[];
  byDay: { day: string; sessions: number; minutes: number; medianLatency: number | null }[];
};

export async function liveRadioReport(days = 30): Promise<LiveRadioReport> {
  await ensureUserSchema();
  const rows = await query<{
    started_at: Date;
    last_seen_at: Date;
    ended_at: Date | null;
    end_reason: string | null;
    provider_seconds: number | null;
    provider_cost: number | null;
    latency_ms: number[];
    connect_ms: number | null;
  }>(
    `SELECT started_at, last_seen_at, ended_at, end_reason, provider_seconds, provider_cost, latency_ms, connect_ms
     FROM racingcoach."LiveRadioSessions" WHERE started_at >= now() - make_interval(days => $1) ORDER BY started_at`,
    [days]
  );
  const staleBefore = Date.now() - STALE_SESSION_SECONDS * 1000;
  const byDay = new Map<string, { sessions: number; seconds: number; latency: number[] }>();
  let seconds = 0;
  let providerSeconds = 0;
  let providerCost = 0;
  const latencySamples: number[] = [];
  const connectSamples: number[] = [];
  for (const r of rows) {
    const billed = billedSeconds({ startedAt: r.started_at, lastSeenAt: r.last_seen_at, endedAt: r.ended_at, providerSeconds: r.provider_seconds });
    seconds += billed;
    providerSeconds += r.provider_seconds ?? 0;
    providerCost += r.provider_cost ?? 0;
    latencySamples.push(...r.latency_ms);
    if (r.connect_ms != null) connectSamples.push(r.connect_ms);
    const day = r.started_at.toISOString().slice(0, 10);
    const d = byDay.get(day) ?? { sessions: 0, seconds: 0, latency: [] };
    d.sessions += 1;
    d.seconds += billed;
    d.latency.push(...r.latency_ms);
    byDay.set(day, d);
  }
  const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] : null);
  return {
    active: rows.filter((r) => !r.ended_at && r.last_seen_at.getTime() >= staleBefore).length,
    sessions: rows.length,
    minutes: Math.round(seconds / 6) / 10,
    providerMinutes: Math.round(providerSeconds / 6) / 10,
    providerCost,
    failures: rows.filter((r) => r.end_reason === 'error' || r.end_reason === 'tokenFailed').length,
    latencySamples,
    connectSamples,
    byDay: [...byDay].map(([day, d]) => ({ day, sessions: d.sessions, minutes: Math.round(d.seconds / 6) / 10, medianLatency: median(d.latency) })),
  };
}
