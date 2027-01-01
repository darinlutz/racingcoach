// AI Race Director's tables (docs/ai-race-director.md), created by ensureUserSchema so export, erasure and account
// deletion always find them. Additive only. Everything here is one driver's own and cascades with their account; other
// drivers appear only as iRacing's session info lists them. A race's timeline is in the private telemetry bucket
// (race-director/u{user}/{race}/...) when that's configured, else in the row; a deleted or replaced chunk's object is
// queued in "TelemetryObjectCleanup" by the triggers, like a lap's.

export const RACE_DIRECTOR_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorRaces" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    race_key TEXT NOT NULL CHECK (length(race_key) <= 100),
    simulator TEXT NOT NULL DEFAULT 'iracing',
    subsession_id BIGINT,
    session_num INTEGER NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    meta JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'recording' CHECK (status IN ('recording', 'analyzing', 'ready', 'failed')),
    status_detail TEXT,
    saw_finish BOOLEAN NOT NULL DEFAULT false,
    summary JSONB,
    detector_version INTEGER,
    analysis_ms INTEGER,
    analyzed_at TIMESTAMPTZ,
    replay_match JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, race_key)
  )`,
  `CREATE INDEX IF NOT EXISTS race_director_races_user ON racingcoach."RaceDirectorRaces" (user_id, started_at DESC)`,
  // A race the driver deleted, so the collector sending its details again doesn't bring it back
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorDeleted" (
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    race_key TEXT NOT NULL,
    deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, race_key)
  )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorChunks" (
    race_id UUID NOT NULL REFERENCES racingcoach."RaceDirectorRaces"(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 100000),
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    from_ms BIGINT NOT NULL,
    to_ms BIGINT NOT NULL,
    storage_provider TEXT NOT NULL CHECK (storage_provider IN ('postgres', 'r2')),
    storage_bucket TEXT,
    storage_key TEXT,
    data BYTEA,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (race_id, seq),
    CONSTRAINT race_director_chunks_storage CHECK (
      (storage_provider = 'postgres' AND data IS NOT NULL) OR (storage_provider = 'r2' AND storage_key IS NOT NULL AND storage_bucket IS NOT NULL)
    )
  )`,
  `CREATE INDEX IF NOT EXISTS race_director_chunks_user ON racingcoach."RaceDirectorChunks" (user_id)`,
  `CREATE INDEX IF NOT EXISTS race_director_chunks_object ON racingcoach."RaceDirectorChunks" (storage_bucket, storage_key) WHERE storage_key IS NOT NULL`,
  `CREATE OR REPLACE FUNCTION racingcoach.queue_race_director_chunk_object() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     INSERT INTO racingcoach."TelemetryObjectCleanup" (storage_provider, storage_bucket, storage_key, user_id, reason)
     VALUES (OLD.storage_provider, OLD.storage_bucket, OLD.storage_key, OLD.user_id, 'deleted')
     ON CONFLICT (storage_bucket, storage_key) DO UPDATE SET reason = 'deleted',
       not_before = LEAST(racingcoach."TelemetryObjectCleanup".not_before, now());
     RETURN NULL;
   END $$`,
  `DROP TRIGGER IF EXISTS race_director_chunk_object_deleted ON racingcoach."RaceDirectorChunks"`,
  `CREATE TRIGGER race_director_chunk_object_deleted AFTER DELETE ON racingcoach."RaceDirectorChunks"
     FOR EACH ROW WHEN (OLD.storage_provider = 'r2') EXECUTE FUNCTION racingcoach.queue_race_director_chunk_object()`,
  `DROP TRIGGER IF EXISTS race_director_chunk_object_replaced ON racingcoach."RaceDirectorChunks"`,
  `CREATE TRIGGER race_director_chunk_object_replaced AFTER UPDATE ON racingcoach."RaceDirectorChunks"
     FOR EACH ROW WHEN (OLD.storage_provider = 'r2' AND OLD.storage_key IS DISTINCT FROM NEW.storage_key)
     EXECUTE FUNCTION racingcoach.queue_race_director_chunk_object()`,
  // detected is what the detector found (NULL for an event the driver added), edits what the driver changed. Analyzing
  // the race again replaces the first and never touches the second: an edited event it no longer finds stays, as gone
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorEvents" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    race_id UUID NOT NULL REFERENCES racingcoach."RaceDirectorRaces"(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    t DOUBLE PRECISION NOT NULL,
    detected JSONB,
    edits JSONB NOT NULL DEFAULT '{}'::jsonb,
    custom JSONB,
    gone BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT race_director_events_source CHECK ((detected IS NULL) <> (custom IS NULL))
  )`,
  `CREATE INDEX IF NOT EXISTS race_director_events_race ON racingcoach."RaceDirectorEvents" (race_id, t)`,
  `CREATE INDEX IF NOT EXISTS race_director_events_user ON racingcoach."RaceDirectorEvents" (user_id)`,
  // Highlight storyboards: what was asked for and the scenes chosen, as the driver edited them
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorProductions" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    race_id UUID NOT NULL REFERENCES racingcoach."RaceDirectorRaces"(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    preset TEXT NOT NULL,
    options JSONB NOT NULL,
    scenes JSONB NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS race_director_productions_race ON racingcoach."RaceDirectorProductions" (race_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS race_director_productions_user ON racingcoach."RaceDirectorProductions" (user_id)`,
  // A storyboard's commentary: its lines as written and edited (commentary.ts), in the language they were written in
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorScripts" (
    production_id UUID PRIMARY KEY REFERENCES racingcoach."RaceDirectorProductions"(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT true,
    color BOOLEAN NOT NULL DEFAULT true,
    reporter BOOLEAN NOT NULL DEFAULT true,
    language TEXT NOT NULL,
    segments JSONB NOT NULL DEFAULT '[]'::jsonb,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS race_director_scripts_user ON racingcoach."RaceDirectorScripts" (user_id)`,
  // Each line spoken once and kept: content_hash is its words, voice, language and delivery
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorSpeech" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    race_id UUID NOT NULL REFERENCES racingcoach."RaceDirectorRaces"(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    content_hash TEXT NOT NULL,
    provider TEXT NOT NULL,
    duration_ms INTEGER NOT NULL CHECK (duration_ms > 0),
    bytes INTEGER NOT NULL,
    storage_provider TEXT NOT NULL CHECK (storage_provider IN ('postgres', 'r2')),
    storage_bucket TEXT,
    storage_key TEXT,
    audio BYTEA,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (race_id, content_hash),
    CONSTRAINT race_director_speech_storage CHECK (
      (storage_provider = 'postgres' AND audio IS NOT NULL) OR (storage_provider = 'r2' AND storage_key IS NOT NULL AND storage_bucket IS NOT NULL)
    )
  )`,
  `CREATE INDEX IF NOT EXISTS race_director_speech_user ON racingcoach."RaceDirectorSpeech" (user_id)`,
  `CREATE INDEX IF NOT EXISTS race_director_speech_object ON racingcoach."RaceDirectorSpeech" (storage_bucket, storage_key) WHERE storage_key IS NOT NULL`,
  `DROP TRIGGER IF EXISTS race_director_speech_object_deleted ON racingcoach."RaceDirectorSpeech"`,
  `CREATE TRIGGER race_director_speech_object_deleted AFTER DELETE ON racingcoach."RaceDirectorSpeech"
     FOR EACH ROW WHEN (OLD.storage_provider = 'r2') EXECUTE FUNCTION racingcoach.queue_race_director_chunk_object()`,
  // The AI's assessment of an incident, one an event, in the language it was written in. basis: what it rested on
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorReviews" (
    event_id UUID PRIMARY KEY REFERENCES racingcoach."RaceDirectorEvents"(id) ON DELETE CASCADE,
    race_id UUID NOT NULL REFERENCES racingcoach."RaceDirectorRaces"(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    other_car INTEGER,
    language TEXT NOT NULL,
    basis TEXT NOT NULL,
    assessment JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS race_director_reviews_race ON racingcoach."RaceDirectorReviews" (race_id)`,
  `CREATE INDEX IF NOT EXISTS race_director_reviews_user ON racingcoach."RaceDirectorReviews" (user_id)`,
  // Finished videos the driver uploaded (videoStore.ts), in the general object store under race-videos/. A video outlives
  // its race, so what its card says of the race is copied. target: what the collector made it for
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorVideos" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    race_id UUID REFERENCES racingcoach."RaceDirectorRaces"(id) ON DELETE SET NULL,
    production_id UUID REFERENCES racingcoach."RaceDirectorProductions"(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready')),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    target TEXT NOT NULL DEFAULT 'none',
    bytes BIGINT NOT NULL CHECK (bytes > 0),
    sha256 TEXT NOT NULL,
    seconds DOUBLE PRECISION NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    fps DOUBLE PRECISION NOT NULL,
    track TEXT,
    track_config TEXT,
    car TEXT,
    raced_at TIMESTAMPTZ,
    storage_provider TEXT NOT NULL DEFAULT 'r2' CHECK (storage_provider = 'r2'),
    storage_bucket TEXT NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    upload_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    uploaded_at TIMESTAMPTZ,
    UNIQUE (user_id, sha256, bytes),
    CONSTRAINT race_director_videos_ready CHECK (status <> 'ready' OR uploaded_at IS NOT NULL)
  )`,
  `CREATE INDEX IF NOT EXISTS race_director_videos_user ON racingcoach."RaceDirectorVideos" (user_id, uploaded_at DESC)`,
  `CREATE INDEX IF NOT EXISTS race_director_videos_race ON racingcoach."RaceDirectorVideos" (race_id)`,
  `CREATE INDEX IF NOT EXISTS race_director_videos_production ON racingcoach."RaceDirectorVideos" (production_id)`,
  `DROP TRIGGER IF EXISTS race_director_video_object_deleted ON racingcoach."RaceDirectorVideos"`,
  `CREATE TRIGGER race_director_video_object_deleted AFTER DELETE ON racingcoach."RaceDirectorVideos"
     FOR EACH ROW EXECUTE FUNCTION racingcoach.queue_race_director_chunk_object()`,
  // A video's link, made and stopped by its driver. The token opens that one video and nothing else, and is kept as it is
  // so its driver can copy it again
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorShares" (
    video_id UUID PRIMARY KEY REFERENCES racingcoach."RaceDirectorVideos"(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    allow_download BOOLEAN NOT NULL DEFAULT false,
    expires_at TIMESTAMPTZ,
    opened INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS race_director_shares_user ON racingcoach."RaceDirectorShares" (user_id)`,
  // Each video the collector set out to make on the driver's PC, as it last reported it (renderStore.ts): what the limit on
  // videos counts, and the Admin page's figures. The video itself stays on the PC unless its driver uploads it.
  // problem: the collector's code. branded: null when it wasn't asked for
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorRenders" (
    user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
    job_id UUID NOT NULL,
    race_id UUID REFERENCES racingcoach."RaceDirectorRaces"(id) ON DELETE SET NULL,
    production_id UUID REFERENCES racingcoach."RaceDirectorProductions"(id) ON DELETE SET NULL,
    state TEXT NOT NULL CHECK (state IN ('filming', 'unfilmed', 'done', 'failed')),
    problem TEXT,
    scenes INTEGER NOT NULL DEFAULT 0,
    filmed INTEGER NOT NULL DEFAULT 0,
    seconds DOUBLE PRECISION,
    width INTEGER,
    height INTEGER,
    bytes BIGINT,
    film_ms INTEGER,
    edit_ms INTEGER,
    graphics BOOLEAN NOT NULL DEFAULT false,
    spoken INTEGER NOT NULL DEFAULT 0,
    branded BOOLEAN,
    target TEXT NOT NULL DEFAULT 'none',
    collector_version TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, job_id)
  )`,
  `CREATE INDEX IF NOT EXISTS race_director_renders_created ON racingcoach."RaceDirectorRenders" (created_at)`,
  `CREATE INDEX IF NOT EXISTS race_director_renders_race ON racingcoach."RaceDirectorRenders" (race_id)`,
  `CREATE INDEX IF NOT EXISTS race_director_renders_production ON racingcoach."RaceDirectorRenders" (production_id)`,
  // How often something happened, by day (metrics.ts): refused uploads by reason, and replays matched or not. No user
  `CREATE TABLE IF NOT EXISTS racingcoach."RaceDirectorDaily" (
    day DATE NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
    metric TEXT NOT NULL,
    n BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, metric)
  )`,
];
