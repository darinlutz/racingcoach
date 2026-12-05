import { query } from '@/lib/db';
import { DEFAULT_TILE_PRICE_PER_1000 } from '@/lib/spendRules';
import { ensureUserSchema } from '@/lib/users';
import {
  estimatedMonthCost,
  monthStart,
  scrubMapError as scrub,
  parseMapServices,
  tierOf,
  type MapServicesSettings,
  type MapTier,
  type MonthUsage,
} from './mapAccess';

// 3D Map Services' server side (docs/track-3d-analysis.md, phase 7): the Admins' settings ("SiteSettings" key
// map_services, read through parseMapServices, cached 10 s per server) and the usage records ("MapUsageEvents",
// mapUsageSchema.ts) the safeguards and the Admin page's report read.

const KEY = 'map_services';
const CACHE_MS = 10_000;
const KEEP_DAYS = 400;
let cached: { at: number; settings: MapServicesSettings; updatedAt: string | null } | null = null;

export async function getMapServices(): Promise<{ settings: MapServicesSettings; updatedAt: string | null }> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached;
  await ensureUserSchema();
  const rows = await query<{ value: string; updated_at: Date }>('SELECT value, updated_at FROM racingcoach."SiteSettings" WHERE key = $1', [KEY]);
  let raw: unknown = null;
  try {
    raw = rows[0] ? JSON.parse(rows[0].value) : null;
  } catch {
    raw = null;
  }
  cached = { at: Date.now(), settings: parseMapServices(raw), updatedAt: rows[0]?.updated_at.toISOString() ?? null };
  return cached;
}

export async function setMapServices(settings: MapServicesSettings, userId: number): Promise<void> {
  await ensureUserSchema();
  const value = JSON.stringify(parseMapServices(settings));
  await query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [KEY, value, userId]
  );
  cached = null;
}

export const esriDefaultPer1000 = () => Number(process.env.MAP_TILE_PRICE_PER_1000) || DEFAULT_TILE_PRICE_PER_1000;

// This month's usage (UTC calendar month), site-wide and for one user
export async function monthUsage(userId: number | null, now = new Date()): Promise<MonthUsage> {
  await ensureUserSchema();
  const [row] = await query<{ sessions: number; photoreal: number; tiles: number; user_sessions: number; user_photoreal: number }>(
    `SELECT count(*)::int AS sessions,
            count(*) FILTER (WHERE photoreal)::int AS photoreal,
            coalesce(sum(imagery_tiles), 0)::int AS tiles,
            count(*) FILTER (WHERE user_id = $2)::int AS user_sessions,
            count(*) FILTER (WHERE photoreal AND user_id = $2)::int AS user_photoreal
     FROM racingcoach."MapUsageEvents" WHERE kind = 'session' AND started_at >= $1`,
    [monthStart(now), userId]
  );
  return {
    esriTiles: row?.tiles ?? 0,
    sessions: row?.sessions ?? 0,
    photorealSessions: row?.photoreal ?? 0,
    userSessions: row?.user_sessions ?? 0,
    userPhotorealSessions: row?.user_photoreal ?? 0,
  };
}

export async function monthCost(settings: MapServicesSettings, usage: MonthUsage) {
  return estimatedMonthCost(usage, settings, esriDefaultPer1000());
}

type SessionStart = {
  sessionId: string;
  user: { id: number; membershipLevel: string; role: string };
  mode: string;
  trackKey: string | null;
  simulator: string | null;
  graphics: string | null;
  photoreal: boolean;
};

// A map session opening. Its id is the browser's, so a repeated start is one session
export async function startMapSession(s: SessionStart): Promise<void> {
  await ensureUserSchema();
  await query(
    `INSERT INTO racingcoach."MapUsageEvents" (user_id, tier, kind, session_id, mode, track_key, simulator, graphics, photoreal)
     VALUES ($1, $2, 'session', $3, $4, $5, $6, $7, $8)
     ON CONFLICT (session_id) WHERE kind = 'session' DO NOTHING`,
    [s.user.id, tierLabel(s.user), s.sessionId, s.mode, s.trackKey, s.simulator, s.graphics, s.photoreal]
  );
}

const tierLabel = (user: { role: string; membershipLevel: string }): string => (user.role === 'Admin' ? 'Admin' : tierOf(user));

type Heartbeat = {
  sessionId: string;
  userId: number;
  mode: string;
  graphics: string | null;
  photoreal: boolean;
  tiles: { imagery: number; terrain: number; photoreal: number };
  fallbackTo: string | null;
  ended: boolean;
};

// The session's latest state: tile counts only grow (the browser's running totals, each capped), photoreal stays
// set once used, and an ended session takes no more heartbeats
export async function updateMapSession(h: Heartbeat): Promise<boolean> {
  const rows = await query<{ id: string }>(
    `UPDATE racingcoach."MapUsageEvents"
     SET last_seen_at = now(), mode = $3, graphics = coalesce($4, graphics), photoreal = photoreal OR $5,
         imagery_tiles = greatest(imagery_tiles, $6), terrain_tiles = greatest(terrain_tiles, $7),
         photoreal_tiles = greatest(photoreal_tiles, $8), fallback_to = coalesce($9, fallback_to),
         ended_at = CASE WHEN $10 THEN now() ELSE NULL END
     WHERE kind = 'session' AND session_id = $1 AND user_id = $2 AND ended_at IS NULL
       AND started_at > now() - interval '1 day'
     RETURNING id`,
    [h.sessionId, h.userId, h.mode, h.graphics, h.photoreal, h.tiles.imagery, h.tiles.terrain, h.tiles.photoreal, h.fallbackTo, h.ended]
  );
  return rows.length > 0;
}

export async function recordMapError(e: { sessionId: string | null; user: { id: number; membershipLevel: string; role: string }; mode: string; provider: string; message: string; fallbackTo: string | null }) {
  await ensureUserSchema();
  await query(
    `INSERT INTO racingcoach."MapUsageEvents" (user_id, tier, kind, session_id, mode, provider, message, fallback_to)
     VALUES ($1, $2, 'error', $3, $4, $5, $6, $7)`,
    [e.user.id, tierLabel(e.user), e.sessionId, e.mode, e.provider, scrub(e.message), e.fallbackTo]
  );
}

export async function purgeOldMapUsage(): Promise<number> {
  await ensureUserSchema();
  const rows = await query<{ id: string }>(
    `DELETE FROM racingcoach."MapUsageEvents" WHERE started_at < now() - make_interval(days => $1) RETURNING id`,
    [KEEP_DAYS]
  );
  return rows.length;
}

export type MapUsageReport = {
  month: string;
  usage: MonthUsage;
  cost: { google: number; esri: number; cesium: number; total: number };
  sessionsToday: number;
  reportedTiles: { imagery: number; terrain: number; photoreal: number };
  averageSessionSeconds: number | null;
  byTier: { tier: string; sessions: number; photoreal: number; users: number }[];
  byMode: { mode: string; sessions: number }[];
  topUsers: { userId: number | null; name: string | null; tier: string; sessions: number; photoreal: number; seconds: number }[];
  providers: { provider: string; errors24h: number; errorsMonth: number; fallbacks: number; lastError: string | null; lastErrorAt: string | null }[];
  recentErrors: { at: string; provider: string; mode: string; tier: string; message: string | null; fallbackTo: string | null }[];
};

// The Admin page's usage report for this month (UTC). Durations: from opening to the last heartbeat
export async function mapUsageReport(settings: MapServicesSettings, now = new Date()): Promise<MapUsageReport> {
  await ensureUserSchema();
  const since = monthStart(now);
  const usage = await monthUsage(null, now);
  const [totals] = await query<{ today: number; imagery: number; terrain: number; photoreal: number; avg: number | null }>(
    `SELECT count(*) FILTER (WHERE started_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS today,
            coalesce(sum(imagery_tiles), 0)::int AS imagery, coalesce(sum(terrain_tiles), 0)::int AS terrain,
            coalesce(sum(photoreal_tiles), 0)::int AS photoreal,
            avg(extract(epoch FROM last_seen_at - started_at)) FILTER (WHERE last_seen_at > started_at)::float AS avg
     FROM racingcoach."MapUsageEvents" WHERE kind = 'session' AND started_at >= $1`,
    [since]
  );
  const [byTier, byMode, topUsers, providers, recentErrors] = await Promise.all([
    query<{ tier: string; sessions: number; photoreal: number; users: number }>(
      `SELECT tier, count(*)::int AS sessions, count(*) FILTER (WHERE photoreal)::int AS photoreal, count(DISTINCT user_id)::int AS users
       FROM racingcoach."MapUsageEvents" WHERE kind = 'session' AND started_at >= $1 GROUP BY tier ORDER BY sessions DESC`,
      [since]
    ),
    query<{ mode: string; sessions: number }>(
      `SELECT mode, count(*)::int AS sessions FROM racingcoach."MapUsageEvents"
       WHERE kind = 'session' AND started_at >= $1 GROUP BY mode ORDER BY sessions DESC`,
      [since]
    ),
    query<{ user_id: number | null; name: string | null; tier: string; sessions: number; photoreal: number; seconds: number }>(
      `SELECT e.user_id, u.user_name AS name, max(e.tier) AS tier, count(*)::int AS sessions,
              count(*) FILTER (WHERE e.photoreal)::int AS photoreal,
              coalesce(sum(extract(epoch FROM e.last_seen_at - e.started_at)), 0)::int AS seconds
       FROM racingcoach."MapUsageEvents" e LEFT JOIN racingcoach."Users" u ON u.id = e.user_id
       WHERE e.kind = 'session' AND e.started_at >= $1
       GROUP BY e.user_id, u.user_name ORDER BY sessions DESC LIMIT 20`,
      [since]
    ),
    query<{ provider: string; errors24h: number; errorsmonth: number; fallbacks: number; last_error: string | null; last_at: Date | null }>(
      `SELECT provider, count(*) FILTER (WHERE started_at > now() - interval '24 hours')::int AS errors24h,
              count(*)::int AS errorsmonth, count(fallback_to)::int AS fallbacks,
              (array_agg(message ORDER BY started_at DESC))[1] AS last_error, max(started_at) AS last_at
       FROM racingcoach."MapUsageEvents" WHERE kind = 'error' AND started_at >= $1 GROUP BY provider`,
      [since]
    ),
    query<{ started_at: Date; provider: string; mode: string; tier: string; message: string | null; fallback_to: string | null }>(
      `SELECT started_at, provider, mode, tier, message, fallback_to FROM racingcoach."MapUsageEvents"
       WHERE kind = 'error' ORDER BY started_at DESC LIMIT 25`
    ),
  ]);
  return {
    month: since.toISOString().slice(0, 7),
    usage,
    cost: await monthCost(settings, usage),
    sessionsToday: totals?.today ?? 0,
    reportedTiles: { imagery: totals?.imagery ?? 0, terrain: totals?.terrain ?? 0, photoreal: totals?.photoreal ?? 0 },
    averageSessionSeconds: totals?.avg ?? null,
    byTier,
    byMode,
    topUsers: topUsers.map((u) => ({ userId: u.user_id, name: u.name, tier: u.tier, sessions: u.sessions, photoreal: u.photoreal, seconds: u.seconds })),
    providers: providers.map((p) => ({
      provider: p.provider,
      errors24h: p.errors24h,
      errorsMonth: p.errorsmonth,
      fallbacks: p.fallbacks,
      lastError: p.last_error,
      lastErrorAt: p.last_at?.toISOString() ?? null,
    })),
    recentErrors: recentErrors.map((e) => ({
      at: e.started_at.toISOString(),
      provider: e.provider,
      mode: e.mode,
      tier: e.tier,
      message: e.message,
      fallbackTo: e.fallback_to,
    })),
  };
}

export type { MapTier };
