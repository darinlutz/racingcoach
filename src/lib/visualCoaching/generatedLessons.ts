// The Visual Lesson Generator's saved lessons and their generation (docs/visual-coaching.md, Phase 3). Server only.
// Asking for a lesson builds the corner's candidate lessons at once (no AI), reuses a lesson already written from the
// same evidence, else records a queued row and returns; the AI call runs in the background on this server, so the
// driver can leave the page, and the row says how it went. A row still queued or generating after
// STALE_GENERATION_MS was cut short by a restart and reads as failed (interrupted). Every read is the owner's only
// and filters expires_at (the lap's).

import { query } from '../db';
import type { Language } from '../i18n/languages';
import type { VisualCoachingText } from '../i18n/dictionaries/visualCoachingText';
import type { AiRateLimit } from '../rateLimits';
import type { Units } from '../units';
import { ensureUserSchema } from '../users';
import { generateLessonText } from './generator';
import {
  currentStatus, GENERATOR_VERSION, STALE_GENERATION_MS, type GenerationError, type GenerationStatus,
} from './generatorRules';
import { validateLesson, type LessonDefinition, type LessonTemplate } from './lessonSchema';
import { cornerCandidates, LessonNotAvailableError, storedLessonPayload, type Viewer } from './lessonSource';
import { driverLevel } from './progressStore';
import type { Difficulty } from './progressRules.ts';
import type { GeneratedLessonSummary, LessonPayload } from './payload';

type Row = {
  id: number;
  status: GenerationStatus;
  error: string | null;
  track_key: string;
  car: string;
  area_index: number;
  area_name: string;
  requested_template: string | null;
  template: string | null;
  driver_lap_id: number;
  reference_id: string;
  evidence_fingerprint: string;
  definition: LessonDefinition | null;
  rationale: string | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
};

const COLUMNS = `id, status, error, track_key, car, area_index, area_name, requested_template, template, driver_lap_id, reference_id,
  evidence_fingerprint, definition, rationale, created_at, updated_at, completed_at`;

// A driver's saved lessons shown at most
const LIST_LIMIT = 50;

function summaryOf(row: Row): GeneratedLessonSummary {
  const now = currentStatus(row.status, row.updated_at);
  const def = row.status === 'ready' ? row.definition : null;
  return {
    id: row.id,
    status: now.status,
    error: (now.error ?? row.error) as GenerationError | null,
    areaIndex: row.area_index,
    areaName: row.area_name,
    requestedTemplate: row.requested_template as LessonTemplate | null,
    template: (row.template as LessonTemplate | null) ?? null,
    title: def?.title ?? null,
    rationale: row.rationale,
    priority: def?.priority ?? null,
    difficulty: def?.difficulty ?? null,
    durationMs: def?.durationMs ?? null,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
  };
}

export async function listGeneratedLessons(userId: number, filter: { trackKey: string; car: string | null }): Promise<GeneratedLessonSummary[]> {
  await ensureUserSchema();
  // The driver's lessons past their lap's retention go as they're next listed
  await query('DELETE FROM racingcoach."VisualLessons" WHERE user_id = $1 AND expires_at <= now()', [userId]);
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM racingcoach."VisualLessons"
     WHERE user_id = $1 AND expires_at > now() AND track_key = $2 AND ($3::text IS NULL OR car = $3)
     ORDER BY created_at DESC LIMIT ${LIST_LIMIT}`,
    [userId, filter.trackKey, filter.car]
  );
  return rows.map(summaryOf);
}

async function readOwn(userId: number, id: number): Promise<Row | null> {
  await ensureUserSchema();
  const [row] = await query<Row>(`SELECT ${COLUMNS} FROM racingcoach."VisualLessons" WHERE id = $1 AND user_id = $2 AND expires_at > now()`, [id, userId]);
  return row ?? null;
}

export async function deleteGeneratedLesson(userId: number, id: number): Promise<boolean> {
  await ensureUserSchema();
  const rows = await query('DELETE FROM racingcoach."VisualLessons" WHERE id = $1 AND user_id = $2 RETURNING id', [id, userId]);
  return rows.length > 0;
}

export class GeneratedLessonError extends Error {
  constructor(public reason: 'notFound' | 'notReady' | 'stale' | 'invalid') {
    super(reason);
  }
}

// A ready lesson, measured again from its laps (storedLessonPayload)
export async function generatedLessonPayload(viewer: Viewer, id: number, units: Units): Promise<LessonPayload> {
  const row = await readOwn(viewer.id, id);
  if (!row) throw new GeneratedLessonError('notFound');
  if (row.status !== 'ready' || !row.definition) throw new GeneratedLessonError('notReady');
  const payload = await storedLessonPayload(
    viewer,
    {
      trackKey: row.track_key,
      car: row.car,
      areaIndex: row.area_index,
      driverLapId: row.driver_lap_id,
      referenceId: row.reference_id,
      fingerprint: row.evidence_fingerprint,
      definition: row.definition,
    },
    units
  );
  return { ...payload, generated: { id: row.id, rationale: row.rationale, createdAt: row.created_at.toISOString() }, source: { kind: 'generated', id: row.id } };
}

export type LessonRequest = { trackKey: string; car: string | null; areaIndex: number; template: LessonTemplate | null };

type Prepared = Awaited<ReturnType<typeof cornerCandidates>>;

// The lesson already written (or being written) from exactly this evidence, in this language and these units
async function existingLesson(userId: number, p: Prepared, request: LessonRequest, language: Language, units: Units): Promise<Row | null> {
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM racingcoach."VisualLessons"
     WHERE user_id = $1 AND driver_lap_id = $2 AND reference_id = $3 AND area_index = $4 AND requested_template IS NOT DISTINCT FROM $5
       AND language = $6 AND units = $7 AND evidence_fingerprint = $8 AND generator_version = $9 AND expires_at > now()
       AND (status = 'ready' OR (status IN ('queued', 'generating') AND updated_at > now() - make_interval(secs => $10)))
     ORDER BY created_at DESC LIMIT 1`,
    [userId, p.driverLapId, p.referenceId, request.areaIndex, request.template, language, units, p.fingerprint, GENERATOR_VERSION, STALE_GENERATION_MS / 1000]
  );
  return rows[0] ?? null;
}

// Whether the driver already has a lesson being written (one at a time)
async function inFlight(userId: number): Promise<boolean> {
  const rows = await query(
    `SELECT 1 FROM racingcoach."VisualLessons"
     WHERE user_id = $1 AND status IN ('queued', 'generating') AND updated_at > now() - make_interval(secs => $2) LIMIT 1`,
    [userId, STALE_GENERATION_MS / 1000]
  );
  return rows.length > 0;
}

export type PrepareResult =
  | { kind: 'existing'; lesson: GeneratedLessonSummary }
  | { kind: 'busy' }
  | { kind: 'new'; prepared: Prepared };

// Step one, before any AI call: the corner's candidates (LessonNotAvailableError when the laps can't make a lesson),
// a lesson already written from them, or whether one is still being written
export async function prepareGeneratedLesson(
  viewer: Viewer,
  request: LessonRequest,
  text: VisualCoachingText,
  units: Units,
  language: Language
): Promise<PrepareResult> {
  await ensureUserSchema();
  const prepared = await cornerCandidates(viewer, request, text, units, language);
  if (request.template && !prepared.candidates.some((c) => c.template === request.template)) throw new LessonNotAvailableError('noTemplate');
  const existing = await existingLesson(viewer.id, prepared, request, language, units);
  if (existing) return { kind: 'existing', lesson: summaryOf(existing) };
  if (await inFlight(viewer.id)) return { kind: 'busy' };
  return { kind: 'new', prepared };
}

// Step two, once the call is allowed (aiRateLimit): the queued row, and the generation started in the background.
// Null when the lap has gone meanwhile.
export async function startGeneratedLesson(
  viewer: Viewer,
  request: LessonRequest,
  prepared: Prepared,
  limit: AiRateLimit,
  language: Language,
  units: Units
): Promise<GeneratedLessonSummary | null> {
  const [row] = await query<Row>(
    `INSERT INTO racingcoach."VisualLessons"
       (user_id, driver_lap_id, reference_id, track_key, car, area_index, area_name, requested_template, language, units,
        evidence_fingerprint, generator_version, expires_at)
     SELECT $1, l.id, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, l.expires_at
     FROM racingcoach."CollectorLaps" l WHERE l.id = $2 AND l.user_id = $1 AND l.expires_at > now()
     RETURNING ${COLUMNS}`,
    [
      viewer.id, prepared.driverLapId, prepared.referenceId, prepared.track.key, prepared.car, request.areaIndex, prepared.area.name,
      request.template, language, units, prepared.fingerprint, GENERATOR_VERSION,
    ]
  );
  if (!row) return null;
  // The driver's teaching level from Driver Rating, read only (none without a rating)
  const level = await driverLevel(viewer).then((l) => l.level).catch(() => null);
  void runGeneration(row.id, prepared, request, limit, language, level);
  return summaryOf(row);
}

async function finish(id: number, values: { status: 'ready' | 'failed'; error?: GenerationError | null; template?: string | null; definition?: LessonDefinition | null; rationale?: string | null; dropped?: string[]; model?: string | null; rewrites?: number | null; ms: number }) {
  await query(
    `UPDATE racingcoach."VisualLessons"
     SET status = $2, error = $3, template = COALESCE($4, template), definition = $5, rationale = $6, dropped = $7::jsonb,
         model = $8, rewrites = $9, generation_ms = $10, updated_at = now(), completed_at = now()
     WHERE id = $1`,
    [
      id, values.status, values.error ?? null, values.template ?? null, values.definition ? JSON.stringify(values.definition) : null,
      values.rationale ?? null, JSON.stringify(values.dropped ?? []), values.model ?? null, values.rewrites ?? null, values.ms,
    ]
  );
}

async function runGeneration(id: number, prepared: Prepared, request: LessonRequest, limit: AiRateLimit, language: Language, level: Difficulty | null) {
  const started = Date.now();
  try {
    await query(`UPDATE racingcoach."VisualLessons" SET status = 'generating', updated_at = now() WHERE id = $1`, [id]);
    const result = await limit.track(() =>
      generateLessonText({
        candidates: prepared.candidates,
        evidence: prepared.evidence,
        track: prepared.track.name,
        car: prepared.car,
        area: prepared.area.name,
        template: request.template,
        formatters: prepared.formatters,
        language,
        driverLevel: level,
      })
    );
    // Validated again as a whole, exactly as a player will
    const problems = validateLesson(result.definition, prepared.validation);
    if (problems.length > 0) {
      console.error(`Visual Lesson Generator: lesson ${id} failed validation:`, problems.slice(0, 5));
      await finish(id, { status: 'failed', error: 'invalid', template: result.definition.template, model: result.model, rewrites: result.rewrites, ms: Date.now() - started });
      return;
    }
    if (result.dropped.length) console.warn(`Visual Lesson Generator: lesson ${id} kept the template's own wording for ${result.dropped.join(', ')}`);
    await finish(id, {
      status: 'ready',
      template: result.definition.template,
      definition: result.definition,
      rationale: result.rationale,
      dropped: result.dropped,
      model: result.model,
      rewrites: result.rewrites,
      ms: Date.now() - started,
    });
  } catch (error) {
    console.error(`Visual Lesson Generator: lesson ${id} failed:`, error instanceof Error ? error.message : error);
    await limit.refund();
    await finish(id, { status: 'failed', error: 'aiFailed', ms: Date.now() - started }).catch((e) =>
      console.error('Visual Lesson Generator: could not record the failure:', e instanceof Error ? e.message : e)
    );
  }
}
