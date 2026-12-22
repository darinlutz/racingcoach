// Visual Coaching progress, saved lessons and practice (docs/visual-coaching.md, Phase 6). Server only. Every read
// and write takes the signed-in driver's own ID; a lesson is named by its source and rebuilt on the server before
// anything about it is stored, so nothing the page sends is taken as a fact. Driver Rating is only ever read here.

import { query } from '../db';
import { compareConditions } from '../expertReferences/conditions.ts';
import { ratedFor, readRatingSettings } from '../driverRating/store';
import { ensureUserSchema } from '../users';
import type { Viewer } from './lessonSource';
import { measurePracticeLaps, type PracticeLapValue } from './lessonSource';
import { EVIDENCE_METRICS, type EvidenceMetric, type EvidenceUnit } from './evidence.ts';
import type { LessonPayload, LessonSource } from './payload.ts';
import {
  BASELINE_LAPS, COMPLETE_SHARE, DEFAULT_LEVEL_BANDS, MAX_EVALUATION_LAPS, METRIC_GOAL, completionPct, evaluatePractice, gapOf,
  lessonKeyOf, levelBandProblems, levelFor, lessonLevel, parseLevelBands, planFor,
  type Difficulty, type LevelBands, type MeasuredLap, type MetricGoal, type PracticeEvaluation, type PracticePlan,
} from './progressRules.ts';

// ---- Teaching levels -----------------------------------------------------------------------------------------------

const LEVELS_KEY = 'visual_coaching_levels';
let levelsCache: { at: number; value: LevelBands } | null = null;

export async function readLevelBands(): Promise<LevelBands> {
  if (levelsCache && Date.now() - levelsCache.at < 30_000) return levelsCache.value;
  await ensureUserSchema();
  const [row] = await query<{ value: string }>('SELECT value FROM racingcoach."SiteSettings" WHERE key = $1', [LEVELS_KEY]);
  let value = DEFAULT_LEVEL_BANDS;
  if (row) {
    try {
      value = parseLevelBands(JSON.parse(row.value));
    } catch {
      value = DEFAULT_LEVEL_BANDS;
    }
  }
  levelsCache = { at: Date.now(), value };
  return value;
}

export async function saveLevelBands(value: unknown, actorId: number): Promise<{ problems: string[]; value: LevelBands | null }> {
  const problems = levelBandProblems(value);
  if (problems.length) return { problems, value: null };
  await query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [LEVELS_KEY, JSON.stringify(value), actorId]
  );
  levelsCache = { at: Date.now(), value: value as LevelBands };
  return { problems: [], value: value as LevelBands };
}

// The driver's Driver Rating (read only) and the teaching level it gives; nulls while they have no rating or Driver
// Rating isn't on for them
export async function driverLevel(viewer: Viewer): Promise<{ rating: number | null; level: Difficulty | null; bands: LevelBands }> {
  const [settings, bands] = await Promise.all([readRatingSettings(), readLevelBands()]);
  if (!ratedFor(settings, viewer.role)) return { rating: null, level: null, bands };
  const [row] = await query<{ displayed: string | null }>(`SELECT displayed FROM racingcoach."DriverRatingStates" WHERE user_id = $1`, [viewer.id]);
  const rating = row?.displayed != null ? Number(row.displayed) : null;
  return { rating, level: levelFor(rating, bands), bands };
}

// ---- What a lesson is ----------------------------------------------------------------------------------------------

type LessonFacts = {
  key: string;
  source: LessonSource;
  generatedId: number | null;
  trackKey: string;
  car: string;
  areaIndex: number;
  areaName: string;
  template: string;
  finding: string;
  title: string;
  difficulty: Difficulty;
  durationMs: number;
};

// From a lesson the server has just rebuilt and validated (lessonFromSource), never from the page
export async function lessonFacts(userId: number, payload: LessonPayload): Promise<LessonFacts | null> {
  const source = payload.source;
  if (!source) return null;
  const def = payload.definition;
  let areaIndex: number;
  if (source.kind === 'template') areaIndex = source.areaIndex;
  else {
    const [row] = await query<{ area_index: number }>(`SELECT area_index FROM racingcoach."VisualLessons" WHERE id = $1 AND user_id = $2`, [source.id, userId]);
    if (!row) return null;
    areaIndex = row.area_index;
  }
  return {
    key: lessonKeyOf(source),
    source,
    generatedId: source.kind === 'generated' ? source.id : null,
    trackKey: def.track.key.toLowerCase(),
    car: def.car,
    areaIndex,
    areaName: def.area.name,
    template: def.template,
    finding: def.finding,
    title: def.title,
    difficulty: lessonLevel(def.template, def.finding),
    durationMs: def.durationMs,
  };
}

// ---- Playback progress and bookmarks -------------------------------------------------------------------------------

const upsertLesson = `INSERT INTO racingcoach."VisualLessonProgress"
    (user_id, lesson_key, source, generated_lesson_id, track_key, car, area_index, area_name, template, title, difficulty, duration_ms)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
  ON CONFLICT (user_id, lesson_key) DO UPDATE SET source = EXCLUDED.source, title = EXCLUDED.title, area_name = EXCLUDED.area_name,
    difficulty = EXCLUDED.difficulty, duration_ms = EXCLUDED.duration_ms, updated_at = now()`;
const lessonParams = (userId: number, f: LessonFacts) => [
  userId, f.key, JSON.stringify(f.source), f.generatedId, f.trackKey, f.car, f.areaIndex, f.areaName, f.template, f.title, f.difficulty, f.durationMs,
];

export type ProgressEvent = 'open' | 'position';

// A lesson opened (a view) or played to a position. Completion only ever goes up; a lesson played to its end counts
// as complete from then on, however it's watched later.
export async function recordProgress(userId: number, facts: LessonFacts, event: ProgressEvent, positionMs: number) {
  await ensureUserSchema();
  const position = Math.max(0, Math.min(facts.durationMs, Math.round(positionMs)));
  const pct = completionPct(position, facts.durationMs);
  await query(upsertLesson, lessonParams(userId, facts));
  await query(
    `UPDATE racingcoach."VisualLessonProgress" SET
       view_count = view_count + $3,
       first_viewed_at = COALESCE(first_viewed_at, now()),
       last_viewed_at = now(),
       last_position_ms = $4,
       completion_pct = GREATEST(completion_pct, $5),
       completed_at = COALESCE(completed_at, CASE WHEN $5 >= $6 THEN now() END),
       updated_at = now()
     WHERE user_id = $1 AND lesson_key = $2`,
    [userId, facts.key, event === 'open' ? 1 : 0, position, pct, Math.round(COMPLETE_SHARE * 100)]
  );
}

export async function setSaved(userId: number, facts: LessonFacts, saved: boolean) {
  await ensureUserSchema();
  await query(upsertLesson, lessonParams(userId, facts));
  await query(
    `UPDATE racingcoach."VisualLessonProgress" SET saved = $3, saved_at = CASE WHEN $3 THEN now() END, updated_at = now()
     WHERE user_id = $1 AND lesson_key = $2`,
    [userId, facts.key, saved]
  );
}

// Unsaving by key alone (a saved lesson whose laps are gone can't be rebuilt, but can still be removed)
// Whether the driver has this lesson bookmarked now
export async function isSaved(userId: number, key: string): Promise<boolean> {
  const [row] = await query<{ saved: boolean }>(`SELECT saved FROM racingcoach."VisualLessonProgress" WHERE user_id = $1 AND lesson_key = $2`, [userId, key]);
  return row?.saved === true;
}

export async function unsaveByKey(userId: number, key: string): Promise<boolean> {
  await ensureUserSchema();
  const rows = await query(
    `UPDATE racingcoach."VisualLessonProgress" SET saved = false, saved_at = NULL, updated_at = now() WHERE user_id = $1 AND lesson_key = $2 RETURNING 1`,
    [userId, key]
  );
  return rows.length > 0;
}

export type ProgressRow = {
  key: string;
  source: LessonSource;
  trackKey: string;
  car: string;
  areaIndex: number;
  areaName: string;
  template: string;
  title: string;
  difficulty: Difficulty;
  durationMs: number;
  positionMs: number;
  completionPct: number;
  views: number;
  saved: boolean;
  savedAt: string | null;
  lastViewedAt: string | null;
  completedAt: string | null;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export async function listProgress(userId: number, filter: { trackKey?: string; car?: string } = {}): Promise<ProgressRow[]> {
  await ensureUserSchema();
  const rows = await query<{
    lesson_key: string; source: LessonSource; track_key: string; car: string; area_index: number; area_name: string; template: string;
    title: string; difficulty: Difficulty; duration_ms: number; last_position_ms: number; completion_pct: number; view_count: number;
    saved: boolean; saved_at: Date | null; last_viewed_at: Date | null; completed_at: Date | null;
  }>(
    `SELECT lesson_key, source, track_key, car, area_index, area_name, template, title, difficulty, duration_ms, last_position_ms,
            completion_pct, view_count, saved, saved_at, last_viewed_at, completed_at
     FROM racingcoach."VisualLessonProgress"
     WHERE user_id = $1 AND ($2::text IS NULL OR track_key = $2) AND ($3::text IS NULL OR car = $3)
     ORDER BY updated_at DESC LIMIT 200`,
    [userId, filter.trackKey ?? null, filter.car ?? null]
  );
  return rows.map((r) => ({
    key: r.lesson_key, source: r.source, trackKey: r.track_key, car: r.car, areaIndex: r.area_index, areaName: r.area_name, template: r.template,
    title: r.title, difficulty: r.difficulty, durationMs: r.duration_ms, positionMs: r.last_position_ms, completionPct: r.completion_pct,
    views: r.view_count, saved: r.saved, savedAt: iso(r.saved_at), lastViewedAt: iso(r.last_viewed_at), completedAt: iso(r.completed_at),
  }));
}

// ---- Practice ------------------------------------------------------------------------------------------------------

export class PracticeError extends Error {
  constructor(public reason: 'notMeasurable' | 'noBaseline' | 'active' | 'notFound') {
    super(reason);
  }
}

type StoredBaseline = { laps: MeasuredLap[]; compareTo: { conditions: PracticeLapValue['conditions']; setupName: string | null } | null };

export type PracticeView = {
  id: number;
  key: string;
  source: LessonSource;
  trackKey: string;
  car: string;
  areaIndex: number;
  areaName: string;
  template: string;
  title: string;
  instructions: string;
  metric: EvidenceMetric;
  unit: EvidenceUnit;
  goal: MetricGoal;
  difficulty: Difficulty;
  driverRating: number | null;
  plan: PracticePlan;
  status: 'active' | 'achieved' | 'stopped';
  evaluation: PracticeEvaluation | null;
  assignedAt: string;
  evaluatedAt: string | null;
  completedAt: string | null;
};

const asMeasured = (v: PracticeLapValue, compareTo: StoredBaseline['compareTo']): MeasuredLap => {
  let conditions: MeasuredLap['conditions'] = 'unknown';
  if (compareTo) {
    const c = compareConditions(compareTo.conditions, v.conditions).comparability;
    conditions = c === 'significantlyDifferent' ? 'different' : c === 'insufficientData' ? 'unknown' : 'comparable';
  }
  return {
    lapId: v.lapId, completedAt: v.completedAt, driverValue: v.driverValue, referenceValue: v.referenceValue, conditions,
    setupChanged: !!compareTo?.setupName && !!v.setupName && compareTo.setupName !== v.setupName,
  };
};

// Assign the lesson's practice exercise: its measured value and unit from the lesson's own evidence (the item of the
// practice's metric that's furthest from the reference, e.g. the corner phase losing most time), and a baseline from
// the driver's clean laps up to now
export async function assignPractice(viewer: Viewer, payload: LessonPayload, facts: LessonFacts): Promise<PracticeView> {
  await ensureUserSchema();
  const exercise = payload.definition.practiceExercise;
  const metric = exercise.successMetric;
  const goal = METRIC_GOAL[metric];
  const item = payload.evidence
    .filter((e) => e.metric === metric && e.driverValue !== null && e.referenceValue !== null && Number.isFinite(e.driverValue) && Number.isFinite(e.referenceValue))
    .sort((a, b) => gapOf(goal, b.driverValue!, b.referenceValue!) - gapOf(goal, a.driverValue!, a.referenceValue!))[0];
  if (!item) throw new PracticeError('notMeasurable');
  const [existing] = await query(`SELECT 1 FROM racingcoach."VisualCoachingPractice" WHERE user_id = $1 AND lesson_key = $2 AND status = 'active'`, [viewer.id, facts.key]);
  if (existing) throw new PracticeError('active');
  const referenceId = payload.definition.telemetry.referenceId;
  const now = new Date().toISOString();
  const measured = await measurePracticeLaps(viewer, {
    trackKey: facts.trackKey, car: facts.car, areaIndex: facts.areaIndex, referenceId, evidenceId: item.id, before: now, limit: BASELINE_LAPS,
  });
  if (!measured || measured.values.length === 0) throw new PracticeError('noBaseline');
  const newest = measured.values[0];
  const compareTo = { conditions: newest.conditions, setupName: newest.setupName };
  const baseline: StoredBaseline = { laps: measured.values.map((v) => asMeasured(v, compareTo)), compareTo };
  const { rating, level } = await driverLevel(viewer);
  const plan = planFor(level);
  const [row] = await query<{ id: number }>(
    `INSERT INTO racingcoach."VisualCoachingPractice"
       (user_id, lesson_key, source, track_key, car, area_index, area_name, template, finding, title, instructions, metric, evidence_id,
        unit, goal, reference_id, difficulty, driver_rating, plan, baseline, assigned_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
     ON CONFLICT (user_id, lesson_key) WHERE status = 'active' DO NOTHING
     RETURNING id`,
    [
      viewer.id, facts.key, JSON.stringify(facts.source), facts.trackKey, facts.car, facts.areaIndex, facts.areaName, facts.template, facts.finding,
      exercise.title, exercise.instructions, metric, item.id, item.unit, goal, referenceId, level ?? facts.difficulty, rating,
      JSON.stringify(plan), JSON.stringify(baseline), now,
    ]
  );
  if (!row) throw new PracticeError('active');
  const view = (await listPractice(viewer.id, { id: row.id }))[0];
  return (await evaluateOne(viewer, view)) ?? view;
}

type PracticeRow = {
  id: number; lesson_key: string; source: LessonSource; track_key: string; car: string; area_index: number; area_name: string; template: string;
  title: string; instructions: string; metric: EvidenceMetric; evidence_id: string; unit: EvidenceUnit; goal: MetricGoal; reference_id: string;
  difficulty: Difficulty; driver_rating: string | null; plan: PracticePlan; baseline: StoredBaseline; evaluation: PracticeEvaluation | null;
  status: PracticeView['status']; assigned_at: Date; evaluated_at: Date | null; completed_at: Date | null;
};
const rowsById = new Map<number, PracticeRow>();

export async function listPractice(userId: number, filter: { id?: number; status?: PracticeView['status'] } = {}): Promise<PracticeView[]> {
  await ensureUserSchema();
  const rows = await query<PracticeRow>(
    `SELECT id, lesson_key, source, track_key, car, area_index, area_name, template, title, instructions, metric, evidence_id, unit, goal,
            reference_id, difficulty, driver_rating, plan, baseline, evaluation, status, assigned_at, evaluated_at, completed_at
     FROM racingcoach."VisualCoachingPractice"
     WHERE user_id = $1 AND expires_at > now() AND ($2::int IS NULL OR id = $2) AND ($3::text IS NULL OR status = $3)
     ORDER BY (status = 'active') DESC, assigned_at DESC LIMIT 100`,
    [userId, filter.id ?? null, filter.status ?? null]
  );
  return rows.map((r) => {
    rowsById.set(r.id, r);
    if (rowsById.size > 500) rowsById.delete(rowsById.keys().next().value!);
    return {
      id: r.id, key: r.lesson_key, source: r.source, trackKey: r.track_key, car: r.car, areaIndex: r.area_index, areaName: r.area_name,
      template: r.template, title: r.title, instructions: r.instructions, metric: r.metric, unit: r.unit, goal: r.goal, difficulty: r.difficulty,
      driverRating: r.driver_rating !== null ? Number(r.driver_rating) : null, plan: r.plan, status: r.status, evaluation: r.evaluation,
      assignedAt: r.assigned_at.toISOString(), evaluatedAt: iso(r.evaluated_at), completedAt: iso(r.completed_at),
    };
  });
}

// Re-measure an active practice: the driver's clean laps since it was assigned, against its baseline. Reached once
// the target is met with high or medium confidence, it's marked achieved; it never changes Driver Rating.
async function evaluateOne(viewer: Viewer, practice: PracticeView): Promise<PracticeView | null> {
  const row = rowsById.get(practice.id);
  if (!row || practice.status !== 'active' || !(EVIDENCE_METRICS as readonly string[]).includes(row.metric)) return null;
  const measured = await measurePracticeLaps(viewer, {
    trackKey: row.track_key, car: row.car, areaIndex: row.area_index, referenceId: row.reference_id, evidenceId: row.evidence_id,
    after: row.assigned_at.toISOString(), limit: MAX_EVALUATION_LAPS,
  });
  if (!measured) return null;
  const evaluation = evaluatePractice(row.baseline.laps, measured.values.map((v) => asMeasured(v, row.baseline.compareTo)), {
    goal: row.goal, unit: row.unit, plan: row.plan,
  });
  if (!evaluation) return null;
  const achieved = evaluation.verdict === 'achieved' && evaluation.confidence !== 'low';
  await query(
    `UPDATE racingcoach."VisualCoachingPractice" SET evaluation = $3, evaluated_at = now(), updated_at = now(),
       expires_at = now() + interval '365 days',
       status = CASE WHEN $4 THEN 'achieved' ELSE status END, completed_at = CASE WHEN $4 THEN now() ELSE completed_at END
     WHERE id = $1 AND user_id = $2 AND status = 'active'`,
    [practice.id, viewer.id, JSON.stringify(evaluation), achieved]
  );
  return (await listPractice(viewer.id, { id: practice.id }))[0] ?? null;
}

// Every active practice evaluated again (at most once a minute each, as each reads lap files)
const lastEvaluated = new Map<number, number>();
export async function evaluateActivePractice(viewer: Viewer, onlyId?: number): Promise<PracticeView[]> {
  const active = await listPractice(viewer.id, { status: 'active', id: onlyId });
  const out: PracticeView[] = [];
  for (const p of active) {
    const last = lastEvaluated.get(p.id) ?? 0;
    if (Date.now() - last < 60_000) continue;
    lastEvaluated.set(p.id, Date.now());
    if (lastEvaluated.size > 1000) lastEvaluated.delete(lastEvaluated.keys().next().value!);
    try {
      const updated = await evaluateOne(viewer, p);
      if (updated) out.push(updated);
    } catch (error) {
      console.error('Visual Coaching practice evaluation failed:', error instanceof Error ? error.message : error);
    }
  }
  return out;
}

export async function stopPractice(userId: number, id: number): Promise<boolean> {
  await ensureUserSchema();
  const rows = await query(
    `UPDATE racingcoach."VisualCoachingPractice" SET status = 'stopped', completed_at = now(), updated_at = now()
     WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING 1`,
    [id, userId]
  );
  return rows.length > 0;
}

export async function deletePractice(userId: number, id: number): Promise<boolean> {
  await ensureUserSchema();
  const rows = await query(`DELETE FROM racingcoach."VisualCoachingPractice" WHERE id = $1 AND user_id = $2 RETURNING 1`, [id, userId]);
  return rows.length > 0;
}

// ---- Retention -----------------------------------------------------------------------------------------------------

// Hourly from the privacy sweep: progress neither saved nor touched for a year, and expired practice
export async function purgeVisualCoachingProgress(): Promise<number> {
  await ensureUserSchema();
  const progress = await query(
    `DELETE FROM racingcoach."VisualLessonProgress" WHERE NOT saved AND updated_at < now() - interval '365 days' RETURNING 1`
  );
  const practice = await query(`DELETE FROM racingcoach."VisualCoachingPractice" WHERE expires_at <= now() RETURNING 1`);
  return progress.length + practice.length;
}

// A position while playing, for a lesson already opened (its row has the duration): no rebuild for every update
export async function recordPositionByKey(userId: number, key: string, positionMs: number): Promise<boolean> {
  await ensureUserSchema();
  const rows = await query(
    `UPDATE racingcoach."VisualLessonProgress" SET
       last_position_ms = LEAST(GREATEST($3, 0), duration_ms),
       completion_pct = GREATEST(completion_pct, LEAST(100, GREATEST(0, round(100.0 * $3::float8 / NULLIF(duration_ms, 0))))::smallint),
       completed_at = COALESCE(completed_at, CASE WHEN duration_ms > 0 AND $3 >= duration_ms * $4::float8 THEN now() END),
       last_viewed_at = now(), updated_at = now()
     WHERE user_id = $1 AND lesson_key = $2 RETURNING 1`,
    [userId, key, Math.round(positionMs), COMPLETE_SHARE]
  );
  return rows.length > 0;
}

// My Dashboard's Visual Coaching card: from the stored rows only (never a lap file), so the dashboard stays fast
export type VisualCoachingSummary = {
  focus: { title: string; areaName: string; verdict: PracticeEvaluation['verdict'] | null } | null;
  continueLesson: { title: string; areaName: string; completionPct: number } | null;
  improvement: { title: string; gapClosedPct: number; at: string } | null;
};

export async function readVisualCoachingSummary(userId: number): Promise<VisualCoachingSummary> {
  const [practice, progress] = await Promise.all([listPractice(userId), listProgress(userId)]);
  const active = practice.find((p) => p.status === 'active') ?? null;
  const inProgress = progress.find((r) => r.views > 0 && !r.completedAt) ?? null;
  const improved = practice
    .filter((p) => p.evaluation && (p.evaluation.verdict === 'improving' || p.evaluation.verdict === 'achieved') && p.evaluation.gapClosedPct !== null && p.evaluatedAt)
    .sort((a, b) => b.evaluatedAt!.localeCompare(a.evaluatedAt!))[0];
  return {
    focus: active ? { title: active.title, areaName: active.areaName, verdict: active.evaluation?.verdict ?? null } : null,
    continueLesson: inProgress ? { title: inProgress.title, areaName: inProgress.areaName, completionPct: inProgress.completionPct } : null,
    improvement: improved ? { title: improved.title, gapClosedPct: improved.evaluation!.gapClosedPct!, at: improved.evaluatedAt! } : null,
  };
}
