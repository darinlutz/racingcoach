import { transaction } from '../db';
import { ensureUserSchema } from '../users';

let initialized: Promise<void> | undefined;
export function ensureStudio(){
  return initialized ??= ensureUserSchema().then(()=>transaction(async c=>{
    await c.query('SELECT pg_advisory_xact_lock(55184210)');
    await c.query(`
      CREATE TABLE IF NOT EXISTS racingcoach."VehicleGenerationPilot" (
        car_key TEXT PRIMARY KEY,
        car_id INTEGER NOT NULL REFERENCES racingcoach."Cars"(id), requested_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(), reference_sha TEXT NOT NULL, state TEXT NOT NULL,
        task_id TEXT UNIQUE, progress INTEGER NOT NULL DEFAULT 0, credits INTEGER,
        next_poll TIMESTAMPTZ NOT NULL DEFAULT now(), message TEXT NOT NULL DEFAULT '',
        raw_key TEXT, model_id INTEGER REFERENCES racingcoach."CarModelAssets"(id) ON DELETE SET NULL
      );
      -- One generation per car (vehicleGeneration/cars.ts): the single-row pilot's row was the Temerario's
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS car_key TEXT;
      UPDATE racingcoach."VehicleGenerationPilot" SET car_key='lamborghinitemerariogt3' WHERE car_key IS NULL;
      ALTER TABLE racingcoach."VehicleGenerationPilot" DROP COLUMN IF EXISTS singleton;
      ALTER TABLE racingcoach."VehicleGenerationPilot" ALTER COLUMN car_key SET NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS vehicle_generation_car ON racingcoach."VehicleGenerationPilot"(car_key);
      -- The Mac's automatic cleanup of each generated model (vehicleGeneration/prepareQueue.ts): pending until a worker
      -- claims it, processing under a lease, then done (prepared_model_id) or failed
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS prepare_status TEXT;
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS prepare_token TEXT;
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS prepare_worker TEXT;
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS prepare_expires TIMESTAMPTZ;
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS prepare_attempts INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS prepare_error TEXT;
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS prepare_swap BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS prepared_model_id INTEGER
        REFERENCES racingcoach."CarModelAssets"(id) ON DELETE SET NULL;
      -- A template's cars (vehicleGeneration/cars.ts): the other cars its model is shared with, and every car path it
      -- answers to, its own GT3 car's included; given to its generated and prepared versions
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS shared_car_ids INTEGER[] NOT NULL DEFAULT '{}';
      ALTER TABLE racingcoach."VehicleGenerationPilot" ADD COLUMN IF NOT EXISTS car_keys TEXT[];
      CREATE TABLE IF NOT EXISTS racingcoach."CarEnhancements" (
        id SERIAL PRIMARY KEY, model_id INTEGER NOT NULL REFERENCES racingcoach."CarModelAssets"(id) ON DELETE CASCADE,
        source_hash TEXT NOT NULL, source_config JSONB NOT NULL, settings JSONB NOT NULL, agents TEXT[] NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by INTEGER NOT NULL,
        base_publication INTEGER NOT NULL, approval TEXT NOT NULL DEFAULT 'pending', approved_by INTEGER, approved_at TIMESTAMPTZ,
        iteration INTEGER NOT NULL DEFAULT 0, root_id INTEGER, report JSONB NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS enhancement_source ON racingcoach."CarEnhancements"(model_id,id DESC);
      CREATE TABLE IF NOT EXISTS racingcoach."CarEnhancementJobs" (
        id INTEGER PRIMARY KEY REFERENCES racingcoach."CarEnhancements"(id) ON DELETE CASCADE, status TEXT NOT NULL,
        token TEXT, worker TEXT, expires TIMESTAMPTZ, started TIMESTAMPTZ, ended TIMESTAMPTZ, attempts INTEGER NOT NULL DEFAULT 0,
        error TEXT NOT NULL DEFAULT '', capabilities JSONB
      );
      CREATE TABLE IF NOT EXISTS racingcoach."CarEnhancementExecutions" (
        job INTEGER REFERENCES racingcoach."CarEnhancementJobs"(id) ON DELETE CASCADE, agent TEXT, status TEXT NOT NULL,
        progress INTEGER NOT NULL, message TEXT NOT NULL, started TIMESTAMPTZ DEFAULT now(), updated TIMESTAMPTZ DEFAULT now(),
        output JSONB, logs JSONB DEFAULT '[]', PRIMARY KEY(job,agent)
      );
      CREATE TABLE IF NOT EXISTS racingcoach."CarEnhancementArtifacts" (
        revision INTEGER REFERENCES racingcoach."CarEnhancements"(id) ON DELETE CASCADE,
        name TEXT, storage_key TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, info JSONB,
        PRIMARY KEY(revision,name)
      );
      CREATE TABLE IF NOT EXISTS racingcoach."CarEnhancementValidation" (
        revision INTEGER PRIMARY KEY REFERENCES racingcoach."CarEnhancements"(id) ON DELETE CASCADE,
        passed BOOLEAN NOT NULL, report JSONB NOT NULL, checked_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS racingcoach."CarEnhancementPublications" (
        id SERIAL PRIMARY KEY, model_id INTEGER NOT NULL, revision INTEGER NOT NULL REFERENCES racingcoach."CarEnhancements"(id) ON DELETE CASCADE,
        published_by INTEGER NOT NULL, published_at TIMESTAMPTZ DEFAULT now(), previous INTEGER
      );
      CREATE INDEX IF NOT EXISTS enhancement_history ON racingcoach."CarEnhancementPublications"(model_id,id DESC);
      CREATE TABLE IF NOT EXISTS racingcoach."CarEnhancementPresets" (name TEXT PRIMARY KEY, settings JSONB NOT NULL);
      CREATE TABLE IF NOT EXISTS racingcoach."CarEnhancementWorkers" (id TEXT PRIMARY KEY, seen TIMESTAMPTZ NOT NULL, capabilities JSONB NOT NULL);
      CREATE TABLE IF NOT EXISTS racingcoach."CarEnhancementQueue" (id INTEGER PRIMARY KEY, paused BOOLEAN NOT NULL);
      INSERT INTO racingcoach."CarEnhancementQueue" VALUES(1,false) ON CONFLICT DO NOTHING;
      CREATE TABLE IF NOT EXISTS racingcoach."CarEnhancementRequests" (digest TEXT PRIMARY KEY, received TIMESTAMPTZ DEFAULT now());
    `);
  })).catch(error=>{initialized=undefined;throw error});
}
