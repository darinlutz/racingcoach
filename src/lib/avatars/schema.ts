// AI avatars' usage records (docs/ai-avatars.md), run by ensureUserSchema. Additive only.
//
// One row per character session at Runway: who, which character, when it was live by the server's clock, how it ended,
// what it's estimated to have cost and the latencies the browser measured. Never audio, video or words. Deleted with the
// account, in the privacy inventory's aiUsage category.
export const AVATAR_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS racingcoach."AvatarSessions" (
     id UUID PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
     character_key TEXT NOT NULL,
     character_id TEXT NOT NULL,
     provider TEXT NOT NULL DEFAULT 'runway',
     provider_session_id TEXT,
     tier TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'starting' CHECK (status IN ('starting', 'live', 'ended', 'failed')),
     max_seconds INTEGER NOT NULL,
     started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     live_at TIMESTAMPTZ,
     last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     ended_at TIMESTAMPTZ,
     end_reason TEXT,
     error_code TEXT,
     error_message TEXT,
     init_ms INTEGER,
     response_ms INTEGER[] NOT NULL DEFAULT '{}',
     replies INTEGER NOT NULL DEFAULT 0,
     interruptions INTEGER NOT NULL DEFAULT 0,
     last_exchange_id INTEGER,
     estimated_credits REAL,
     estimated_cost_usd REAL,
     provider_cost_usd REAL,
     provider_cleared_at TIMESTAMPTZ
   )`,
  `CREATE INDEX IF NOT EXISTS avatar_sessions_user ON racingcoach."AvatarSessions" (user_id, started_at)`,
  `CREATE INDEX IF NOT EXISTS avatar_sessions_started ON racingcoach."AvatarSessions" (started_at)`,
  `CREATE INDEX IF NOT EXISTS avatar_sessions_open ON racingcoach."AvatarSessions" (last_seen_at) WHERE ended_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS avatar_sessions_uncleared ON racingcoach."AvatarSessions" (ended_at)
     WHERE ended_at IS NOT NULL AND provider_session_id IS NOT NULL AND provider_cleared_at IS NULL`,
  // The driver's own Enable Visual AI Coach switch; NULL follows the site's default
  `ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS visual_coach_enabled BOOLEAN`,
];
