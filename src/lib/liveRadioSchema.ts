// RacingCoach Live Radio's usage records (docs/live-radio.md), run by ensureUserSchema (users.ts). Additive only.
//
// One row per connection to the ElevenLabs Race Engineer agent: who connected, when, for how long (by the server's
// clock from the browser's heartbeats, and ElevenLabs' own figure once it's read back), how it ended and the latencies
// the browser measured. That's what the monthly allowance, the one-connection-at-a-time rule and the Admin page's
// figures need. No audio and no transcript: the conversation's words stay in the browser (and with ElevenLabs, under
// the agent's own retention settings). Tied to the account, deleted with it, in the privacy inventory's aiUsage
// category (usage records).
export const LIVE_RADIO_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS racingcoach."LiveRadioSessions" (
     id UUID PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
     conversation_id TEXT,
     agent_id TEXT NOT NULL,
     tier TEXT NOT NULL,
     mode TEXT,
     profile TEXT,
     started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     ended_at TIMESTAMPTZ,
     end_reason TEXT,
     max_seconds INTEGER NOT NULL,
     connect_ms INTEGER,
     turns INTEGER NOT NULL DEFAULT 0,
     interruptions INTEGER NOT NULL DEFAULT 0,
     tool_calls INTEGER NOT NULL DEFAULT 0,
     tool_errors INTEGER NOT NULL DEFAULT 0,
     latency_ms INTEGER[] NOT NULL DEFAULT '{}',
     provider_seconds REAL,
     provider_cost REAL,
     provider_checked_at TIMESTAMPTZ
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS live_radio_conversation ON racingcoach."LiveRadioSessions" (conversation_id) WHERE conversation_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS live_radio_user ON racingcoach."LiveRadioSessions" (user_id, started_at)`,
  `CREATE INDEX IF NOT EXISTS live_radio_open ON racingcoach."LiveRadioSessions" (user_id) WHERE ended_at IS NULL`,
  // The driver's own Communication Profile choice for the radio ('' is automatic, by session type)
  `ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS live_radio_profile TEXT NOT NULL DEFAULT ''`,
  // The Communication Decision Log (src/lib/liveRadio/commsStore.ts): every unsolicited message the radio decision
  // engine considered for a driver and what it decided, with the reason and its scores, for Admin > Live Radio. What
  // RacingCoach found (structured facts and the message it would have asked the engineer to say), never what was said
  // aloud or the driver's words. Kept 30 days; in the privacy inventory's aiUsage category.
  `CREATE TABLE IF NOT EXISTS racingcoach."LiveRadioDecisions" (
     id BIGSERIAL PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
     radio_session_id UUID,
     at TIMESTAMPTZ NOT NULL DEFAULT now(),
     lap INTEGER,
     category TEXT NOT NULL,
     insight_key TEXT NOT NULL,
     message TEXT NOT NULL,
     priority INTEGER NOT NULL,
     score REAL,
     severity REAL,
     confidence REAL,
     novelty REAL,
     actionability REAL,
     workload TEXT NOT NULL,
     profile TEXT NOT NULL,
     decision TEXT NOT NULL,
     reason TEXT NOT NULL,
     breakdown JSONB
   )`,
  `CREATE INDEX IF NOT EXISTS live_radio_decisions_at ON racingcoach."LiveRadioDecisions" (at)`,
  `CREATE INDEX IF NOT EXISTS live_radio_decisions_user ON racingcoach."LiveRadioDecisions" (user_id, at)`,
];
