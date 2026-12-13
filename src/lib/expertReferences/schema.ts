// The Expert Reference Library's tables (docs/expert-references.md), created on first use by
// ensureExpertReferenceSchema (store.ts) once "Users", "Cars", "Tracks" and "TelemetryObjectCleanup" exist. Additive
// only. Telemetry is never stored here: each reference's files are objects in the telemetry bucket (objects.ts) and a
// row holds only their keys, sizes and checksums, a short driving line for the library's thumbnail, and metadata.
//
// "ExpertReferenceLaps": one imported lap, private to the account that imported it (visibility 'private') unless the
//   owner shares it with every Admin ('admins'). Deleting the account deletes its references, and the trigger queues
//   their objects for the cleanup worker (telemetryCleanup.ts) in the same statement.
// "ExpertReferenceConditions": the lap's weather, track and session conditions, every field with where it came from.
// "ExpertReferenceImports": every import attempt (preview, import, duplicate, failure, cancellation), with what the
//   decoder found, for Import History and Diagnostics.
// "TelemetryProviders", "TelemetryChannelMappings": the providers and their channels, seeded from the code
//   (providers.ts, channels.ts); an Admin can turn a provider off and change a channel's validation status and notes.

export const EXPERT_REFERENCE_PREFIX = 'expert-references/';
export const OBJECT_KINDS = ['raw', 'decoded', 'normalized', 'csv', 'conditions', 'validation'] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];
export const OBJECT_FILE: Record<ObjectKind, string> = {
  raw: 'raw.txt.gz',
  decoded: 'decoded.json.gz',
  normalized: 'normalized.json.gz',
  csv: 'lap.csv.gz',
  conditions: 'conditions.json',
  validation: 'validation.json',
};

// The object key of one of a reference's files. Throws on anything that isn't a stable ID, so no input can climb out
// of the owner's prefix.
export function referenceObjectKey(ownerId: number, referenceId: string, kind: ObjectKind): string {
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0) throw new Error('Invalid owner');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(referenceId)) throw new Error('Invalid reference id');
  return `${EXPERT_REFERENCE_PREFIX}u${ownerId}/${referenceId}/${OBJECT_FILE[kind]}`;
}
export const isExpertReferenceObjectKey = (key: string) =>
  /^expert-references\/u\d+\/[0-9a-f-]{36}\/(raw\.txt\.gz|decoded\.json\.gz|normalized\.json\.gz|lap\.csv\.gz|conditions\.json|validation\.json)$/.test(key);

const KEY_COLUMNS = ['raw_key', 'decoded_key', 'normalized_key', 'csv_key', 'conditions_key', 'validation_key'];

export const EXPERT_REFERENCE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS racingcoach."TelemetryProviders" (
     id TEXT PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{2,32}$'),
     display_name TEXT NOT NULL,
     enabled BOOLEAN NOT NULL DEFAULT true,
     decoder_version TEXT NOT NULL,
     capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
     import_methods TEXT[] NOT NULL DEFAULT '{}',
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL
   )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."TelemetryChannelMappings" (
     provider_id TEXT NOT NULL REFERENCES racingcoach."TelemetryProviders"(id) ON DELETE CASCADE,
     provider_channel TEXT NOT NULL,
     canonical_channel TEXT NOT NULL,
     channel_group TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('continuous', 'discrete', 'boolean')),
     data_type TEXT NOT NULL,
     source_unit TEXT NOT NULL,
     normalized_unit TEXT NOT NULL,
     conversion TEXT NOT NULL,
     registry_validation TEXT NOT NULL CHECK (registry_validation IN ('validated', 'observed', 'unverified')),
     validation_status TEXT NOT NULL CHECK (validation_status IN ('validated', 'observed', 'unverified')),
     description TEXT NOT NULL,
     evidence TEXT NOT NULL,
     simulators TEXT[] NOT NULL DEFAULT '{}',
     notes TEXT CHECK (char_length(notes) <= 2000),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
     PRIMARY KEY (provider_id, provider_channel)
   )`,
  `CREATE TABLE IF NOT EXISTS racingcoach."ExpertReferenceLaps" (
     id UUID PRIMARY KEY,
     owner_user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
     provider_id TEXT NOT NULL REFERENCES racingcoach."TelemetryProviders"(id),
     simulator TEXT NOT NULL,
     car_id INTEGER REFERENCES racingcoach."Cars"(id) ON DELETE SET NULL,
     car_name TEXT NOT NULL,
     track_id INTEGER REFERENCES racingcoach."Tracks"(id) ON DELETE SET NULL,
     track_name TEXT NOT NULL,
     track_key TEXT,
     track_category TEXT,
     expert_driver_name TEXT NOT NULL CHECK (char_length(expert_driver_name) BETWEEN 1 AND 120),
     source_url TEXT CHECK (char_length(source_url) <= 2048),
     source_identifiers JSONB NOT NULL DEFAULT '{}'::jsonb,
     dataset_key TEXT NOT NULL,
     lap_time_ms INTEGER CHECK (lap_time_ms > 0),
     lap_time_source TEXT NOT NULL,
     track_length_m DOUBLE PRECISION,
     lap_distance_m DOUBLE PRECISION,
     full_lap BOOLEAN,
     sample_count INTEGER NOT NULL CHECK (sample_count > 0),
     spatial_resolution_m DOUBLE PRECISION,
     channel_count INTEGER NOT NULL,
     available_channels TEXT[] NOT NULL DEFAULT '{}',
     missing_channels TEXT[] NOT NULL DEFAULT '{}',
     position_source TEXT NOT NULL,
     line_thumbnail JSONB,
     summary JSONB NOT NULL DEFAULT '{}'::jsonb,
     storage_provider TEXT NOT NULL,
     storage_bucket TEXT NOT NULL,
     raw_key TEXT NOT NULL,
     decoded_key TEXT,
     normalized_key TEXT NOT NULL,
     csv_key TEXT,
     conditions_key TEXT,
     validation_key TEXT,
     raw_bytes INTEGER NOT NULL,
     stored_bytes INTEGER NOT NULL,
     raw_sha256 TEXT NOT NULL,
     content_hash TEXT NOT NULL,
     decoder_version TEXT NOT NULL,
     provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
     validation_status TEXT NOT NULL CHECK (validation_status IN ('valid', 'warnings', 'invalid', 'unvalidated')),
     validation JSONB NOT NULL DEFAULT '{}'::jsonb,
     validated_at TIMESTAMPTZ,
     visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'admins')),
     permission_scope TEXT NOT NULL DEFAULT 'privateCoaching' CHECK (permission_scope IN ('privateCoaching', 'internalTesting')),
     permission_notes TEXT CHECK (char_length(permission_notes) <= 2000),
     redistribution TEXT NOT NULL DEFAULT 'notAuthorized' CHECK (redistribution IN ('notAuthorized', 'authorized', 'unknown')),
     surface TEXT,
     air_temp_c DOUBLE PRECISION,
     track_temp_c DOUBLE PRECISION,
     sky TEXT,
     session_type TEXT,
     setup_type TEXT,
     tire_compound TEXT,
     notes TEXT CHECK (char_length(notes) <= 4000),
     is_preferred BOOLEAN NOT NULL DEFAULT false,
     is_archived BOOLEAN NOT NULL DEFAULT false,
     imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     UNIQUE (owner_user_id, content_hash)
   )`,
  `ALTER TABLE racingcoach."ExpertReferenceLaps" ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false`,
  `CREATE INDEX IF NOT EXISTS expert_reference_laps_owner ON racingcoach."ExpertReferenceLaps" (owner_user_id, imported_at DESC)`,
  `CREATE INDEX IF NOT EXISTS expert_reference_laps_shared ON racingcoach."ExpertReferenceLaps" (imported_at DESC) WHERE visibility = 'admins'`,
  // One preferred reference per owner, simulator, car, layout and surface (wet and dry can each have one)
  `CREATE UNIQUE INDEX IF NOT EXISTS expert_reference_laps_preferred ON racingcoach."ExpertReferenceLaps"
     (owner_user_id, simulator, car_id, track_id, COALESCE(surface, 'unknown')) WHERE is_preferred AND NOT is_archived`,
  `CREATE TABLE IF NOT EXISTS racingcoach."ExpertReferenceConditions" (
     reference_id UUID PRIMARY KEY REFERENCES racingcoach."ExpertReferenceLaps"(id) ON DELETE CASCADE,
     fields JSONB NOT NULL DEFAULT '{}'::jsonb,
     provider_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL
   )`,
  // The lap's setup, when its provider gave it (VRS's getCarSetups): the file name, its SHA-1 and iRacing's CarSetup
  // values as session info writes them. Here rather than on the laps table, so listing references never reads them
  `ALTER TABLE racingcoach."ExpertReferenceConditions"
     ADD COLUMN IF NOT EXISTS setup_name TEXT CHECK (char_length(setup_name) <= 200),
     ADD COLUMN IF NOT EXISTS setup_sha1 TEXT CHECK (setup_sha1 ~ '^[0-9a-f]{40}$'),
     ADD COLUMN IF NOT EXISTS setup_values TEXT CHECK (char_length(setup_values) <= 65536)`,
  `CREATE TABLE IF NOT EXISTS racingcoach."ExpertReferenceImports" (
     id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     owner_user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
     provider_id TEXT NOT NULL,
     method TEXT NOT NULL CHECK (method IN ('file', 'url', 'browserExtension')),
     file_name TEXT CHECK (char_length(file_name) <= 300),
     file_format TEXT,
     file_bytes INTEGER,
     raw_sha256 TEXT,
     decoder_version TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('previewed', 'imported', 'duplicate', 'failed', 'cancelled')),
     reference_id UUID REFERENCES racingcoach."ExpertReferenceLaps"(id) ON DELETE SET NULL,
     requested_samples INTEGER,
     returned_samples INTEGER,
     datasets_found INTEGER,
     distinct_datasets INTEGER,
     diagnostics JSONB NOT NULL DEFAULT '{}'::jsonb,
     error_code TEXT,
     error_message TEXT CHECK (char_length(error_message) <= 1000),
     duration_ms INTEGER,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     completed_at TIMESTAMPTZ
   )`,
  `CREATE INDEX IF NOT EXISTS expert_reference_imports_owner ON racingcoach."ExpertReferenceImports" (owner_user_id, created_at DESC)`,
  // Each Admin's own choices: live_target, whether the collector's live target (overlay, brake beeps, Target
  // Telemetry window) comes from the best matching expert reference instead of their Target Lap (liveTarget.ts)
  `CREATE TABLE IF NOT EXISTS racingcoach."ExpertReferenceSettings" (
     user_id INTEGER PRIMARY KEY REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
     live_target BOOLEAN NOT NULL DEFAULT false,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  // A deleted reference's objects go to the cleanup queue in the same statement, whatever deleted it (Delete, Delete
  // Account's cascade, an erasure); the worker deletes each once no reference row names it. Only bucket objects:
  // the local development store has no worker, and store.ts deletes its files itself.
  `CREATE OR REPLACE FUNCTION racingcoach.queue_expert_reference_objects() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     INSERT INTO racingcoach."TelemetryObjectCleanup" (storage_provider, storage_bucket, storage_key, user_id, reason)
     SELECT OLD.storage_provider, OLD.storage_bucket, k, OLD.owner_user_id, 'deleted'
     FROM unnest(ARRAY[${KEY_COLUMNS.map((c) => `OLD.${c}`).join(', ')}]) AS k
     WHERE k IS NOT NULL
     ON CONFLICT (storage_bucket, storage_key) DO UPDATE
       SET reason = 'deleted', not_before = LEAST(racingcoach."TelemetryObjectCleanup".not_before, now());
     RETURN NULL;
   END $$`,
  `DROP TRIGGER IF EXISTS expert_reference_objects_deleted ON racingcoach."ExpertReferenceLaps"`,
  `CREATE TRIGGER expert_reference_objects_deleted AFTER DELETE ON racingcoach."ExpertReferenceLaps"
   FOR EACH ROW WHEN (OLD.storage_provider = 'r2')
   EXECUTE FUNCTION racingcoach.queue_expert_reference_objects()`,
];

// For the cleanup worker: an object is still needed while a reference row names it
export const EXPERT_REFERENCE_REFERENCE_SQL = `SELECT 1 FROM racingcoach."ExpertReferenceLaps" WHERE storage_bucket = $1 AND $2 IN (${KEY_COLUMNS.join(', ')})`;
