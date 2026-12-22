// Visual Coaching's progress, saved lessons and practice (docs/visual-coaching.md, Phase 6): which lesson a progress
// row is about, how Driver Rating picks the teaching level, and how a practice exercise is judged against its
// baseline. Pure, no I/O.
//
// Rating integrity: nothing here, or anywhere in Visual Coaching, ever changes Driver Rating. The rating is read to
// choose a teaching level only, and a practice result is reported beside it, never as its cause.

import type { EvidenceMetric, EvidenceUnit } from './evidence.ts';
import { DIFFICULTIES, type LessonTemplate } from './lessonSchema.ts';
import type { LessonSource } from './payload.ts';

export type Difficulty = (typeof DIFFICULTIES)[number];

// ---- Which lesson -------------------------------------------------------------------------------------------------

// A lesson's identity for progress and bookmarks. A template lesson is the corner's lesson of that kind for the car
// (rebuilt from the driver's fastest lap each time, so not tied to one lap); an AI lesson is its saved row.
export function lessonKeyOf(source: LessonSource): string {
  return source.kind === 'generated'
    ? `g:${source.id}`
    : `t:${source.trackKey.toLowerCase()}|${source.car}|${source.areaIndex}|${source.template}`;
}

export const MAX_LESSON_KEY = 400;

// ---- Teaching level from Driver Rating ----------------------------------------------------------------------------

// Where each teaching level starts on Driver Rating's 1.0-10.0 scale (the spec's initial defaults). Editable by an
// Admin ("SiteSettings" key visual_coaching_levels).
export type LevelBands = Record<Difficulty, number>;
export const DEFAULT_LEVEL_BANDS: LevelBands = { foundation: 1.0, developing: 3.0, intermediate: 5.0, advanced: 7.0, expert: 8.5 };

export function levelBandProblems(value: unknown): string[] {
  if (!value || typeof value !== 'object') return ['Expected an object of levels'];
  const v = value as Record<string, unknown>;
  const problems: string[] = [];
  let last = -Infinity;
  for (const level of DIFFICULTIES) {
    const n = v[level];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 1 || n > 10 || Math.round(n * 10) !== n * 10) {
      problems.push(`${level} must be a rating from 1.0 to 10.0 with one decimal place`);
      continue;
    }
    if (n <= last) problems.push(`${level} must start above the level before it`);
    last = n;
  }
  if (v.foundation !== 1) problems.push('foundation must start at 1.0');
  for (const key of Object.keys(v)) if (!(DIFFICULTIES as readonly string[]).includes(key)) problems.push(`Unknown level ${key}`);
  return problems;
}

export const parseLevelBands = (value: unknown): LevelBands => (levelBandProblems(value).length === 0 ? (value as LevelBands) : DEFAULT_LEVEL_BANDS);

// The driver's teaching level; null without a rating (no level is assumed then)
export function levelFor(rating: number | null, bands: LevelBands = DEFAULT_LEVEL_BANDS): Difficulty | null {
  if (rating === null || !Number.isFinite(rating)) return null;
  let level: Difficulty = 'foundation';
  for (const d of DIFFICULTIES) if (rating >= bands[d]) level = d;
  return level;
}

// How demanding each lesson's technique is, by the spec's skill progression: brake-to-throttle transitions, braking
// reference points, apex accuracy and steering consistency are Developing; trail braking Intermediate; corner-specific
// time optimization Advanced. A lesson's finding can make it easier (smooth steering, completing the corner cleanly).
const TEMPLATE_LEVEL: Record<LessonTemplate, Difficulty> = {
  'steering-comparison': 'developing',
  'racing-line-comparison': 'developing',
  'brake-throttle-comparison': 'developing',
  'trail-braking': 'intermediate',
  'corner-time-loss': 'advanced',
};
const FOUNDATION_FINDINGS: Partial<Record<LessonTemplate, string[]>> = {
  'steering-comparison': ['corrections', 'abrupt'],
  'brake-throttle-comparison': ['coasting'],
};

export function lessonLevel(template: LessonTemplate, finding: string): Difficulty {
  return FOUNDATION_FINDINGS[template]?.includes(finding) ? 'foundation' : TEMPLATE_LEVEL[template];
}

// A lesson against the driver's level. Never a reason to hide a lesson: the spec has the level change how it's taught
// and ordered, not whether the driver may see it.
export type LevelFit = 'review' | 'match' | 'stretch' | 'beyond' | 'unknown';
export function levelFit(lesson: Difficulty, driver: Difficulty | null): LevelFit {
  if (driver === null) return 'unknown';
  const gap = DIFFICULTIES.indexOf(lesson) - DIFFICULTIES.indexOf(driver);
  return gap < 0 ? 'review' : gap === 0 ? 'match' : gap === 1 ? 'stretch' : 'beyond';
}
// Ordering among lessons of the same priority: the driver's level, then the next one up, then review, then beyond
export const FIT_ORDER: Record<LevelFit, number> = { match: 0, stretch: 1, unknown: 1, review: 2, beyond: 3 };

// ---- Practice ------------------------------------------------------------------------------------------------------

// What a practice asks of the driver at each level: how many clean laps it's judged on, and how much of the gap to the
// reference closing counts as the target. Higher levels ask for more of the gap (the spec's "progressively more
// difficult advancement"), and more laps, so a lucky lap can't pass it.
export type PracticePlan = { laps: number; closeShare: number };
export const PRACTICE_PLANS: Record<Difficulty, PracticePlan> = {
  foundation: { laps: 5, closeShare: 0.25 },
  developing: { laps: 5, closeShare: 0.35 },
  intermediate: { laps: 5, closeShare: 0.5 },
  advanced: { laps: 6, closeShare: 0.65 },
  expert: { laps: 8, closeShare: 0.8 },
};
export const planFor = (level: Difficulty | null): PracticePlan => PRACTICE_PLANS[level ?? 'developing'];

// The baseline: the driver's own clean laps before the practice, newest first
export const BASELINE_LAPS = 5;
export const MIN_BASELINE_LAPS = 3;
// Laps after the practice is assigned that are looked at, newest first
export const MAX_EVALUATION_LAPS = 12;

// Which way is better for each metric a practice can measure. Most are judged by the gap to the reference lap,
// measured against the same reference every time; time is lower, speed higher, corrections and coasting fewer.
export type MetricGoal = 'lower' | 'higher' | 'closer';
export const METRIC_GOAL: Record<EvidenceMetric, MetricGoal> = {
  areaTime: 'lower',
  phaseTime: 'lower',
  entrySpeed: 'higher',
  minSpeed: 'higher',
  exitSpeed: 'higher',
  steeringReversals: 'lower',
  coastDistance: 'lower',
  peakSteering: 'closer',
  peakSteeringRate: 'closer',
  steeringGap: 'closer',
  turnIn: 'closer',
  brakePoint: 'closer',
  peakBrake: 'closer',
  brakeRelease: 'closer',
  throttlePickup: 'closer',
  fullThrottle: 'closer',
  brakeAtTurnIn: 'closer',
  trailBrakeDistance: 'closer',
  releaseTime: 'closer',
  lineOffset: 'closer',
};

// The smallest change of the median worth calling a change at all, by unit, so rounding and noise aren't progress
export const MIN_CHANGE: Record<EvidenceUnit, number> = {
  s: 0.02, 'm/s': 0.15, deg: 1, 'deg/s': 10, count: 0.5, m: 1, pct: 0.02, position: 2, offset: 0.2,
};

// The driver's shortfall against the reference: 0 at the reference, more is further away. For lower/higher metrics a
// driver ahead of the reference has a negative gap (nothing left to close).
export function gapOf(goal: MetricGoal, driver: number, reference: number): number {
  return goal === 'lower' ? driver - reference : goal === 'higher' ? reference - driver : Math.abs(driver - reference);
}

export const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// Spread as the median absolute deviation scaled to a standard deviation: one wild lap barely moves it
export function spreadOf(values: number[]): number | null {
  const m = median(values);
  if (m === null || values.length < 2) return null;
  return 1.4826 * (median(values.map((v) => Math.abs(v - m))) ?? 0);
}

export type MeasuredLap = {
  lapId: number;
  completedAt: string;
  driverValue: number;
  referenceValue: number;
  // The lap's recorded conditions against the baseline's newest lap's, and whether its setup was the same
  conditions: 'comparable' | 'different' | 'unknown';
  setupChanged: boolean;
};

export type MetricSummary = {
  laps: number;
  median: number;
  gap: number;
  spread: number | null;
  from: string;
  to: string;
  lapIds: number[];
};

export function summarize(laps: MeasuredLap[], goal: MetricGoal): MetricSummary | null {
  if (laps.length === 0) return null;
  const values = laps.map((l) => l.driverValue);
  const m = median(values)!;
  const ref = median(laps.map((l) => l.referenceValue))!;
  const times = laps.map((l) => l.completedAt).sort();
  return { laps: laps.length, median: m, gap: gapOf(goal, m, ref), spread: spreadOf(values), from: times[0], to: times[times.length - 1], lapIds: laps.map((l) => l.lapId) };
}

export type PracticeVerdict = 'collecting' | 'noChange' | 'improving' | 'achieved' | 'regressed';
export type Confidence = 'low' | 'medium' | 'high';

export type PracticeEvaluation = {
  verdict: PracticeVerdict;
  confidence: Confidence;
  baseline: MetricSummary;
  current: MetricSummary | null;
  // current median minus baseline median, in the metric's unit; positive is toward the goal
  improvement: number | null;
  // Share of the baseline's gap closed, only when there was a gap worth a share (null otherwise)
  gapClosedPct: number | null;
  // The gap still left to the reference (in the metric's unit), null when none is left
  remaining: number | null;
  // The target: the gap the practice asks to get down to
  targetGap: number;
  lapsNeeded: number;
  // Laps measured in conditions unlike the baseline's, or with another setup
  differentConditions: number;
  setupChanges: number;
  // Why confidence isn't high
  caveats: ('fewLaps' | 'inconsistent' | 'conditions' | 'setup' | 'fewBaselineLaps')[];
};

// The practice's laps against its baseline. Medians, never one lap; the change must beat both the unit's floor and
// half the laps' spread before it counts; the verdict says what changed, never why.
export function evaluatePractice(
  baselineLaps: MeasuredLap[],
  practiceLaps: MeasuredLap[],
  { goal, unit, plan }: { goal: MetricGoal; unit: EvidenceUnit; plan: PracticePlan }
): PracticeEvaluation | null {
  const baseline = summarize(baselineLaps, goal);
  if (!baseline) return null;
  const targetGap = baseline.gap > 0 ? baseline.gap * (1 - plan.closeShare) : 0;
  const current = summarize(practiceLaps, goal);
  const differentConditions = practiceLaps.filter((l) => l.conditions === 'different').length;
  const setupChanges = practiceLaps.filter((l) => l.setupChanged).length;
  const caveats: PracticeEvaluation['caveats'] = [];
  if (baseline.laps < MIN_BASELINE_LAPS) caveats.push('fewBaselineLaps');
  if (!current || current.laps < plan.laps) {
    caveats.push('fewLaps');
    return {
      verdict: 'collecting', confidence: 'low', baseline, current, improvement: null, gapClosedPct: null,
      remaining: baseline.gap > 0 ? baseline.gap : null, targetGap, lapsNeeded: plan.laps - (current?.laps ?? 0),
      differentConditions, setupChanges, caveats,
    };
  }
  // Positive is better: the gap shrinking
  const improvement = baseline.gap - current.gap;
  const pooled = Math.max(baseline.spread ?? 0, current.spread ?? 0);
  const threshold = Math.max(MIN_CHANGE[unit], pooled / 2);
  const gapClosedPct = baseline.gap > MIN_CHANGE[unit] ? Math.round((improvement / baseline.gap) * 100) : null;
  const verdict: PracticeVerdict =
    improvement <= -threshold ? 'regressed'
    : improvement < threshold ? 'noChange'
    : current.gap <= targetGap ? 'achieved'
    : 'improving';
  if (baseline.spread !== null && current.spread !== null && pooled > 2 * Math.abs(improvement) && verdict !== 'noChange') caveats.push('inconsistent');
  if (differentConditions > practiceLaps.length / 2) caveats.push('conditions');
  if (setupChanges > practiceLaps.length / 2) caveats.push('setup');
  const confidence: Confidence = caveats.length === 0 ? 'high' : caveats.length === 1 && !caveats.includes('fewBaselineLaps') ? 'medium' : 'low';
  return {
    verdict, confidence, baseline, current, improvement, gapClosedPct,
    remaining: current.gap > MIN_CHANGE[unit] ? current.gap : null, targetGap, lapsNeeded: 0,
    differentConditions, setupChanges, caveats,
  };
}

// ---- What to do next -----------------------------------------------------------------------------------------------

export type NextCandidate = { key: string; areaIndex: number; template: LessonTemplate; level: Difficulty; deltaSeconds: number | null; completed: boolean };
export type NextReason = 'achieved' | 'continue' | 'biggestLoss';

// The next lesson: after a practice is achieved, the next level up at the same corner, else the biggest loss
// elsewhere; while one is still being practiced, it stays the focus. Lessons already completed come last, and the
// driver's level orders the rest; nothing is withheld.
export function nextLesson(
  candidates: NextCandidate[],
  practice: { areaIndex: number; template: LessonTemplate; verdict: PracticeVerdict } | null,
  driver: Difficulty | null
): { key: string; reason: NextReason } | null {
  if (candidates.length === 0) return null;
  if (practice && practice.verdict !== 'achieved') {
    const same = candidates.find((c) => c.areaIndex === practice.areaIndex && c.template === practice.template);
    if (same) return { key: same.key, reason: 'continue' };
  }
  const rank = (c: NextCandidate) => [c.completed ? 1 : 0, FIT_ORDER[levelFit(c.level, driver)], -(c.deltaSeconds ?? -Infinity)];
  const byRank = (a: NextCandidate, b: NextCandidate) => {
    const [ra, rb] = [rank(a), rank(b)];
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
    return 0;
  };
  if (practice?.verdict === 'achieved') {
    const here = candidates
      .filter((c) => c.areaIndex === practice.areaIndex && c.template !== practice.template && !c.completed)
      .filter((c) => DIFFICULTIES.indexOf(c.level) >= DIFFICULTIES.indexOf(lessonLevelOfTemplate(practice.template)))
      .sort(byRank)[0];
    if (here) return { key: here.key, reason: 'achieved' };
    const elsewhere = candidates.filter((c) => c.areaIndex !== practice.areaIndex).sort(byRank)[0];
    if (elsewhere) return { key: elsewhere.key, reason: 'achieved' };
  }
  const best = [...candidates].sort(byRank)[0];
  return { key: best.key, reason: 'biggestLoss' };
}

const lessonLevelOfTemplate = (template: LessonTemplate) => TEMPLATE_LEVEL[template];

// ---- Playback progress ---------------------------------------------------------------------------------------------

// Played to here counts as complete (the result and practice chapters are the last fifth of most lessons)
export const COMPLETE_SHARE = 0.9;
export function completionPct(positionMs: number, durationMs: number): number {
  if (!(durationMs > 0) || !Number.isFinite(positionMs)) return 0;
  return Math.max(0, Math.min(100, Math.round((positionMs / durationMs) * 100)));
}
