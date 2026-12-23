// The Visual Coaching admin area's figures (docs/visual-coaching.md, Phase 7): the Overview, from the rows Visual
// Coaching already writes, and the Lesson Inspector's view of one AI lesson. Admins only (the routes check); it never
// gives a driver's name or email address, only their account number, and never a lap's telemetry.

import { query } from '../db';
import { ensureUserSchema } from '../users';
import { monthWindow, narrationCostUsd, type VisualCoachingSettings } from './entitlementRules.ts';
import { readMonthUsage } from './entitlements';

const n = (v: unknown) => (v == null ? 0 : Number(v));
const orNull = (v: unknown) => (v == null ? null : Number(v));

export type VisualCoachingOverview = Awaited<ReturnType<typeof readVisualCoachingOverview>>;

// This calendar month's figures (UTC), and a few across all time
export async function readVisualCoachingOverview(settings: VisualCoachingSettings, now = new Date()) {
  await ensureUserSchema();
  const { start } = monthWindow(now);
  const [lessons, templates, progress, narration, practice, usage, storage] = await Promise.all([
    query<{ total: string; ready: string; failed: string; avg_ms: string | null; drivers: string }>(
      `SELECT count(*) AS total, count(*) FILTER (WHERE status = 'ready') AS ready, count(*) FILTER (WHERE status = 'failed') AS failed,
              avg(generation_ms) FILTER (WHERE status = 'ready') AS avg_ms, count(DISTINCT user_id) AS drivers
       FROM racingcoach."VisualLessons" WHERE created_at >= $1`,
      [start]
    ),
    // The lessons drivers opened this month, by template (rule-built and AI lessons together)
    query<{ template: string; opened: string; completed: string }>(
      `SELECT template, count(*) AS opened, count(*) FILTER (WHERE completed_at IS NOT NULL) AS completed
       FROM racingcoach."VisualLessonProgress" WHERE last_viewed_at >= $1 GROUP BY template ORDER BY count(*) DESC`,
      [start]
    ),
    query<{ opened: string; completed: string; avg_duration_ms: string | null; drivers: string; saved: string }>(
      `SELECT count(*) FILTER (WHERE last_viewed_at >= $1) AS opened, count(*) FILTER (WHERE completed_at >= $1) AS completed,
              avg(duration_ms) FILTER (WHERE last_viewed_at >= $1 AND duration_ms > 0) AS avg_duration_ms,
              count(DISTINCT user_id) FILTER (WHERE last_viewed_at >= $1) AS drivers, count(*) FILTER (WHERE saved) AS saved
       FROM racingcoach."VisualLessonProgress"`,
      [start]
    ),
    query<{ clips: string; chars: string; elevenlabs: string; avg_ms: string | null; measured: string }>(
      `SELECT count(*) AS clips, COALESCE(sum(characters), 0) AS chars, count(*) FILTER (WHERE provider = 'elevenlabs') AS elevenlabs,
              avg(generation_ms) AS avg_ms, count(*) FILTER (WHERE alignment = 'measured') AS measured
       FROM racingcoach."VisualLessonNarration" WHERE created_at >= $1`,
      [start]
    ),
    query<{ started: string; achieved: string; stopped: string; active: string; avg_closed: string | null }>(
      `SELECT count(*) FILTER (WHERE assigned_at >= $1) AS started, count(*) FILTER (WHERE status = 'achieved' AND completed_at >= $1) AS achieved,
              count(*) FILTER (WHERE status = 'stopped' AND updated_at >= $1) AS stopped, count(*) FILTER (WHERE status = 'active') AS active,
              avg((evaluation->>'gapClosedPct')::float8) FILTER (WHERE evaluation->>'gapClosedPct' IS NOT NULL AND evaluated_at >= $1) AS avg_closed
       FROM racingcoach."VisualCoachingPractice" WHERE expires_at > now()`,
      [start]
    ),
    readMonthUsage(null, now),
    // Narration audio kept now, in Postgres and in the bucket
    query<{ clips: string; bytes: string; inline_bytes: string }>(
      `SELECT count(*) AS clips, COALESCE(sum(audio_bytes), 0) AS bytes,
              COALESCE(sum(audio_bytes) FILTER (WHERE storage_provider = 'postgres'), 0) AS inline_bytes
       FROM racingcoach."VisualLessonNarration"`
    ),
  ]);
  const l = lessons[0];
  const finished = n(l?.ready) + n(l?.failed);
  const chars = n(narration[0]?.chars);
  const aiLessons = n(l?.ready);
  return {
    month: start.toISOString().slice(0, 7),
    aiLessons: {
      asked: n(l?.total),
      ready: aiLessons,
      failed: n(l?.failed),
      successPct: finished ? Math.round((100 * n(l?.ready)) / finished) : null,
      avgGenerationMs: orNull(l?.avg_ms),
      drivers: n(l?.drivers),
      // The AI cost of the generator and the Coach together, and per AI lesson (an estimate: the Coach's share is in it)
      avgCostUsd: aiLessons ? usage.aiCostUsd / aiLessons : null,
    },
    lessons: {
      opened: n(progress[0]?.opened),
      completed: n(progress[0]?.completed),
      avgDurationMs: orNull(progress[0]?.avg_duration_ms),
      drivers: n(progress[0]?.drivers),
      saved: n(progress[0]?.saved),
      byTemplate: templates.map((t) => ({ template: t.template, opened: n(t.opened), completed: n(t.completed) })),
    },
    narration: {
      clips: n(narration[0]?.clips),
      characters: chars,
      elevenLabsClips: n(narration[0]?.elevenlabs),
      measuredClips: n(narration[0]?.measured),
      avgGenerationMs: orNull(narration[0]?.avg_ms),
      costUsd: narrationCostUsd(chars, settings),
    },
    storage: { clips: n(storage[0]?.clips), bytes: n(storage[0]?.bytes), inlineBytes: n(storage[0]?.inline_bytes) },
    practice: {
      started: n(practice[0]?.started),
      achieved: n(practice[0]?.achieved),
      stopped: n(practice[0]?.stopped),
      active: n(practice[0]?.active),
      avgGapClosedPct: orNull(practice[0]?.avg_closed),
    },
    cost: {
      aiUsd: usage.aiCostUsd,
      limitUsd: settings.monthlyAiCostLimitUsd,
      siteAiLessons: usage.siteAiLessons,
      siteAiLessonsLimit: settings.siteAiLessonsPerMonth,
      siteNarrationCharacters: usage.siteNarrationCharacters,
      siteNarrationCharactersLimit: settings.siteNarrationCharactersPerMonth,
    },
  };
}

export type InspectorRow = {
  id: number;
  userId: number;
  trackKey: string;
  car: string;
  areaName: string;
  template: string | null;
  status: string;
  model: string | null;
  rewrites: number | null;
  generationMs: number | null;
  error: string | null;
  createdAt: string;
};

// The newest AI lessons, any driver's (by account number only), optionally only failed ones
export async function listInspectorLessons(opts: { failedOnly?: boolean; limit?: number } = {}): Promise<InspectorRow[]> {
  await ensureUserSchema();
  const rows = await query<{
    id: number; user_id: number; track_key: string; car: string; area_name: string; template: string | null; status: string;
    model: string | null; rewrites: number | null; generation_ms: number | null; error: string | null; created_at: Date;
  }>(
    `SELECT id, user_id, track_key, car, area_name, template, status, model, rewrites, generation_ms, error, created_at
     FROM racingcoach."VisualLessons" WHERE ($1::boolean IS NOT TRUE OR status = 'failed') AND expires_at > now()
     ORDER BY created_at DESC LIMIT $2`,
    [opts.failedOnly === true, Math.min(Math.max(opts.limit ?? 50, 1), 200)]
  );
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    trackKey: r.track_key,
    car: r.car,
    areaName: r.area_name,
    template: r.template,
    status: r.status,
    model: r.model,
    rewrites: r.rewrites,
    generationMs: r.generation_ms,
    error: r.error,
    createdAt: r.created_at.toISOString(),
  }));
}

// One AI lesson in full, as stored: its definition (the validated lesson, or null when it failed), why the AI chose
// it, what was dropped on validation, the evidence it was written from (by fingerprint), and its narration clips'
// timing (the spoken text and alignment, never the audio)
export async function inspectLesson(id: number) {
  await ensureUserSchema();
  const [row] = await query<{
    id: number; user_id: number; driver_lap_id: number; reference_id: string; track_key: string; car: string; area_index: number;
    area_name: string; requested_template: string | null; template: string | null; language: string; units: string; status: string;
    error: string | null; evidence_fingerprint: string; definition: unknown; rationale: string | null; dropped: unknown; model: string | null;
    rewrites: number | null; generation_ms: number | null; generator_version: number; created_at: Date; completed_at: Date | null;
  }>(
    `SELECT id, user_id, driver_lap_id, reference_id, track_key, car, area_index, area_name, requested_template, template, language, units,
            status, error, evidence_fingerprint, definition, rationale, dropped, model, rewrites, generation_ms, generator_version,
            created_at, completed_at
     FROM racingcoach."VisualLessons" WHERE id = $1 AND expires_at > now()`,
    [id]
  );
  if (!row) return null;
  const clips = await query<{ id: number; spoken_text: string; provider: string; model: string | null; alignment: string; audio_duration_ms: number; characters: number; generation_ms: number | null; created_at: Date }>(
    `SELECT id, spoken_text, provider, model, alignment, audio_duration_ms, characters, generation_ms, created_at
     FROM racingcoach."VisualLessonNarration" WHERE driver_lap_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 60`,
    [row.driver_lap_id, row.user_id]
  );
  return {
    id: row.id,
    userId: row.user_id,
    lapId: row.driver_lap_id,
    referenceId: row.reference_id,
    trackKey: row.track_key,
    car: row.car,
    areaIndex: row.area_index,
    areaName: row.area_name,
    requestedTemplate: row.requested_template,
    template: row.template,
    language: row.language,
    units: row.units,
    status: row.status,
    error: row.error,
    evidenceFingerprint: row.evidence_fingerprint,
    definition: row.definition,
    rationale: row.rationale,
    dropped: row.dropped,
    model: row.model,
    rewrites: row.rewrites,
    generationMs: row.generation_ms,
    generatorVersion: row.generator_version,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
    narration: clips.map((c) => ({
      id: c.id,
      spokenText: c.spoken_text,
      provider: c.provider,
      model: c.model,
      alignment: c.alignment,
      durationMs: c.audio_duration_ms,
      characters: c.characters,
      generationMs: c.generation_ms,
      createdAt: c.created_at.toISOString(),
    })),
  };
}
