// The longitudinal Driver Rating (docs/driver-rating.md): each category's historical estimate, updated session by
// session with a confidence-adaptive, recency-weighted average; the estimates combined into the underlying
// performance P; P mapped to the 1.0-10.0 rating by a nonlinear curve; and the higher bands' proficiency requirements.
//
// The state is a fold over the driver's assessed sessions in the order they were driven, so replaying the same
// sessions under the same configuration always gives the same state (replayRating). Pure, no I/O.

import {
  CLASSIFICATIONS,
  CONFIDENCE_LEVELS,
  RATING_CATEGORIES,
  TECHNIQUE_CATEGORIES,
  type BandRequirement,
  type Classification,
  type ConfidenceLevel,
  type DriverRatingConfig,
  type RatingCategory,
} from './config.ts';
import type { Reason, SessionResult } from './session.ts';
import { clamp, round, weighted } from './stats.ts';

export type CategoryEstimate = {
  mean: number;
  // Accumulated evidence (sessions' worth), capped at history.evidenceCap
  evidence: number;
  sessions: number;
  laps: number;
  lastScore: number;
  lastAt: string;
};

export const CONTEXT_KINDS = ['simulator', 'car', 'carClass', 'track', 'layout', 'carTrack', 'conditions'] as const;
export type ContextKind = (typeof CONTEXT_KINDS)[number];
export type ContextRef = { kind: ContextKind; key: string; label: string };
export type ContextEstimate = ContextRef & { mean: number; evidence: number; sessions: number; laps: number; lastAt: string };

export type RatingState = {
  categories: Partial<Record<RatingCategory, CategoryEstimate>>;
  laps: number;
  sessions: number;
  // Distinct car and track layout combinations driven in assessed sessions
  combos: string[];
  // The latest sessions' combinations, for the repetition weighting
  recent: { combo: string; at: string }[];
  contexts: Record<string, ContextEstimate>;
  lastSessionAt: string | null;
};

export const EMPTY_STATE: RatingState = { categories: {}, laps: 0, sessions: 0, combos: [], recent: [], contexts: {}, lastSessionAt: null };

// One assessed session, as the fold takes it
export type AssessedSession = {
  key: string;
  endedAt: string;
  combo: string;
  contexts: ContextRef[];
  laps: number;
  result: SessionResult;
};

export type Limit = { band: Classification; code: string; params?: Record<string, string | number> };

export type RatingSnapshot = {
  // P, 0-100; null before any evidence
  underlying: number | null;
  // The curve's rating before the band requirements
  uncapped: number | null;
  rating: number | null;
  displayed: number | null;
  classification: Classification | null;
  confidence: ConfidenceLevel | null;
  // Requirements of a band the rating would otherwise reach that aren't met
  limits: Limit[];
  // What the next band up asks for that isn't met yet (null at Elite)
  next: { band: Classification; rating: number; unmet: Limit[] } | null;
  technique: number | null;
};

export type Contributions = {
  // Each category's share of the change in P (points of P) and in the rating (rating points)
  categories: Partial<Record<RatingCategory, { underlying: number; rating: number }>>;
  // A category gaining or losing evidence changes which categories P is the mean of
  coverage: { underlying: number; rating: number };
  // The band requirements capping the rating more or less than before
  requirements: number;
};

const RECENT_KEPT = 100;
const DAY_MS = 86_400_000;

export const curveRating = (underlying: number, config: DriverRatingConfig) => 1 + 9 * (clamp(underlying, 0, 100) / 100) ** config.curve.gamma;

// The P a rating needs on the curve (its inverse), for the Rating Simulator and "what's needed for the next band"
export const underlyingFor = (rating: number, config: DriverRatingConfig) => 100 * (clamp((rating - 1) / 9, 0, 1) ** (1 / config.curve.gamma));

// The displayed rating: two decimal places, 1.00 to 10.00. Rounded half up on the hundredths (8.445 shows 8.45)
export const RATING_DECIMALS = 2;
export const displayRating = (rating: number) => clamp(Math.round(rating * 100 + 1e-9) / 100, 1, 10);
// How far under a band's floor a rating held by an unmet requirement sits: half a displayed step, so it shows one step below
export const BAND_HOLD = 0.005;

export function classify(displayed: number, config: DriverRatingConfig): Classification {
  let found: Classification = 'rookie';
  for (const band of CLASSIFICATIONS) if (displayed >= config.bands[band] - 1e-9) found = band;
  return found;
}

export function confidenceLevel(state: Pick<RatingState, 'laps' | 'sessions' | 'combos'> & Partial<Pick<RatingState, 'categories'>>, config: DriverRatingConfig): ConfidenceLevel | null {
  let level: ConfidenceLevel | null = null;
  for (const name of CONFIDENCE_LEVELS) {
    const need = config.confidence[name];
    if (state.laps >= need.laps && state.sessions >= need.sessions && state.combos.length >= need.combos) level = name;
  }
  // Volume alone cannot establish broad proficiency when telemetry is sparse.
  if (state.categories && (level === 'high' || level === 'established')) {
    const coverage = RATING_CATEGORIES.reduce((sum, key) => sum + (state.categories?.[key]?.evidence ? config.weights[key] : 0), 0);
    if (coverage < 50) return 'developing';
    if (coverage < 75) return 'established';
  }
  return level;
}

const meanOf = (state: RatingState, category: RatingCategory) => state.categories[category]?.mean ?? null;

function techniqueOf(state: RatingState): number | null {
  const values = TECHNIQUE_CATEGORIES.map((c) => meanOf(state, c)).filter((v): v is number => v !== null);
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

export function underlyingOf(state: RatingState, config: DriverRatingConfig): number | null {
  return weighted(RATING_CATEGORIES.map((c) => ({ value: (state.categories[c]?.evidence ?? 0) > 0 ? meanOf(state, c) : null, weight: config.weights[c] })));
}

// Every requirement of the band the state doesn't meet
export function unmetRequirements(state: RatingState, band: Classification, requirement: BandRequirement, config: DriverRatingConfig): Limit[] {
  const unmet: Limit[] = [];
  const technique = techniqueOf(state);
  for (const [key, min] of Object.entries(requirement.minCategory) as [RatingCategory | 'technique', number][]) {
    const value = key === 'technique' ? technique : meanOf(state, key);
    if (value === null) {
      if (key === 'pace' && !requirement.requirePaceEvidence) continue;
      unmet.push({ band, code: 'categoryUnmeasured', params: { category: key } });
    } else if (value < min) unmet.push({ band, code: 'categoryBelow', params: { category: key, min, value: round(value, 1) } });
  }
  for (const c of RATING_CATEGORIES) {
    const value = meanOf(state, c);
    if (value !== null && config.weights[c] > 0 && value < requirement.minAnyCategory)
      unmet.push({ band, code: 'categoryWeak', params: { category: c, min: requirement.minAnyCategory, value: round(value, 1) } });
  }
  if (requirement.requirePaceEvidence && meanOf(state, 'pace') === null && !unmet.some((l) => l.params?.category === 'pace'))
    unmet.push({ band, code: 'needsPaceEvidence' });
  if (requirement.requireTechniqueEvidence && technique === null && !unmet.some((l) => l.params?.category === 'technique'))
    unmet.push({ band, code: 'needsTechniqueEvidence' });
  if (state.laps < requirement.minLaps) unmet.push({ band, code: 'needsLaps', params: { n: state.laps, min: requirement.minLaps } });
  if (state.sessions < requirement.minSessions) unmet.push({ band, code: 'needsSessions', params: { n: state.sessions, min: requirement.minSessions } });
  if (state.combos.length < requirement.minCombos) unmet.push({ band, code: 'needsCombos', params: { n: state.combos.length, min: requirement.minCombos } });
  const level = confidenceLevel(state, config);
  if (CONFIDENCE_LEVELS.indexOf(level ?? 'provisional') < CONFIDENCE_LEVELS.indexOf(requirement.minConfidence) || level === null)
    unmet.push({ band, code: 'needsConfidence', params: { level: requirement.minConfidence } });
  return unmet;
}

const GATED_BANDS = ['elite', 'expert', 'highlySkilled'] as const;

export function snapshot(state: RatingState, config: DriverRatingConfig): RatingSnapshot {
  const underlying = underlyingOf(state, config);
  const technique = techniqueOf(state);
  if (underlying === null) return { underlying: null, uncapped: null, rating: null, displayed: null, classification: null, confidence: null, limits: [], next: null, technique };

  const uncapped = curveRating(underlying, config);
  let rating = uncapped;
  const limits: Limit[] = [];
  // From the top down: a rating that would show at or above a band whose requirements aren't met is held just below
  // it (a plateau, never a drop), then checked against the band below
  for (const band of GATED_BANDS) {
    const floor = config.bands[band];
    if (displayRating(rating) < floor - 1e-9) continue;
    const unmet = unmetRequirements(state, band, config.requirements[band], config);
    if (unmet.length > 0) {
      limits.push(...unmet);
      rating = Math.min(rating, floor - BAND_HOLD - 1e-6);
    }
  }
  rating = clamp(rating, 1, 10);
  const displayed = displayRating(rating);
  const classification = classify(displayed, config);
  const index = CLASSIFICATIONS.indexOf(classification);
  const nextBand = index < CLASSIFICATIONS.length - 1 ? CLASSIFICATIONS[index + 1] : null;
  const next = nextBand
    ? {
        band: nextBand,
        rating: config.bands[nextBand],
        unmet: nextBand in config.requirements ? unmetRequirements(state, nextBand, config.requirements[nextBand as keyof DriverRatingConfig['requirements']], config) : [],
      }
    : null;
  return {
    underlying: round(underlying, 4),
    uncapped: round(uncapped, 4),
    rating: round(rating, 4),
    displayed,
    classification,
    confidence: confidenceLevel(state, config),
    limits,
    next,
    technique: technique === null ? null : round(technique, 2),
  };
}

// How much a fully evidenced session moves an estimate: high while evidence is scarce, then 1 / (evidence + 1),
// never below alphaMin, so an established driver's sustained change still shows
export function learningRate(previousEvidence: number, sessionEvidence: number, config: DriverRatingConfig): number {
  if (sessionEvidence <= 0) return 0;
  const averaging = sessionEvidence / (previousEvidence + sessionEvidence);
  return clamp(Math.max(averaging, config.history.alphaMin * Math.min(1, sessionEvidence)), 0, config.history.alphaMax);
}

// The repetition factor: a session of the car and track combination driven most in the window counts less, so
// repeating an easy combination can't carry the rating
export function repetitionWeight(state: RatingState, combo: string, at: string, config: DriverRatingConfig): number {
  const h = config.history;
  const since = Date.parse(at) - h.repetitionWindowDays * DAY_MS;
  const repeats = state.recent.filter((r) => r.combo === combo && Date.parse(r.at) >= since && Date.parse(r.at) <= Date.parse(at)).length;
  return Math.max(h.repetitionFloor, 1 / (1 + h.repetitionFactor * repeats));
}

export type SessionStep = {
  repetition: number;
  // Each updated category's session evidence and learning rate
  alphas: Partial<Record<RatingCategory, { evidence: number; alpha: number; score: number }>>;
};

// The state after one more assessed session (the input isn't changed). A session that isn't assessed changes nothing.
export function applySession(state: RatingState, session: AssessedSession, config: DriverRatingConfig): { state: RatingState; step: SessionStep } {
  const step: SessionStep = { repetition: 1, alphas: {} };
  if (session.result.status !== 'assessed') return { state, step };
  const h = config.history;
  const repetition = repetitionWeight(state, session.combo, session.endedAt, config);
  step.repetition = round(repetition, 4);
  const categories = { ...state.categories };
  for (const c of RATING_CATEGORIES) {
    const r = session.result.categories[c];
    if (r.status !== 'available' || r.score === null) continue;
    const evidence = r.confidence * Math.min(1, r.evidenceLaps / h.sessionEvidenceLaps) * repetition;
    if (evidence <= 0) continue;
    const previous = categories[c];
    const alpha = previous ? learningRate(previous.evidence, evidence, config) : 1;
    categories[c] = {
      mean: round(previous ? previous.mean + alpha * (r.score - previous.mean) : r.score, 6),
      evidence: round(Math.min(h.evidenceCap, (previous?.evidence ?? 0) + evidence), 6),
      sessions: (previous?.sessions ?? 0) + 1,
      laps: (previous?.laps ?? 0) + r.evidenceLaps,
      lastScore: r.score,
      lastAt: session.endedAt,
    };
    step.alphas[c] = { evidence: round(evidence, 4), alpha: round(alpha, 4), score: r.score };
  }

  const contexts = { ...state.contexts };
  const performance = session.result.performance;
  if (performance !== null) {
    const evidence = session.result.confidence * Math.min(1, session.laps / h.sessionEvidenceLaps);
    for (const ref of session.contexts) {
      const id = `${ref.kind}:${ref.key}`;
      const previous = contexts[id];
      const alpha = previous ? learningRate(previous.evidence, evidence, config) : 1;
      if (evidence <= 0) continue;
      contexts[id] = {
        ...ref,
        mean: round(previous ? previous.mean + alpha * (performance - previous.mean) : performance, 6),
        evidence: round(Math.min(h.evidenceCap, (previous?.evidence ?? 0) + evidence), 6),
        sessions: (previous?.sessions ?? 0) + 1,
        laps: (previous?.laps ?? 0) + session.laps,
        lastAt: session.endedAt,
      };
    }
  }

  return {
    state: {
      categories,
      laps: state.laps + session.laps,
      sessions: state.sessions + 1,
      combos: state.combos.includes(session.combo) ? state.combos : [...state.combos, session.combo].sort(),
      recent: [...state.recent, { combo: session.combo, at: session.endedAt }].slice(-RECENT_KEPT),
      contexts,
      lastSessionAt: state.lastSessionAt && state.lastSessionAt > session.endedAt ? state.lastSessionAt : session.endedAt,
    },
    step,
  };
}

// What changed the rating from one state to the next, category by category
export function contributions(before: RatingState, after: RatingState, config: DriverRatingConfig): Contributions {
  const b = snapshot(before, config);
  const a = snapshot(after, config);
  const result: Contributions = { categories: {}, coverage: { underlying: 0, rating: 0 }, requirements: 0 };
  if (a.underlying === null) return result;
  const weightOf = (state: RatingState) => RATING_CATEGORIES.reduce((n, c) => n + ((state.categories[c]?.evidence ?? 0) > 0 ? config.weights[c] : 0), 0);
  const total = weightOf(after);
  const dUnderlying = a.underlying - (b.underlying ?? a.underlying);
  const dUncapped = a.uncapped! - (b.uncapped ?? a.uncapped!);
  // Rating points per point of P over this change (the curve's slope where there's no change in P)
  const perPoint =
    Math.abs(dUnderlying) > 1e-9 ? dUncapped / dUnderlying : (config.curve.gamma * 9 * (a.underlying / 100) ** (config.curve.gamma - 1)) / 100;
  let explained = 0;
  if (b.underlying !== null) {
    for (const c of RATING_CATEGORIES) {
      const was = before.categories[c];
      const now = after.categories[c];
      if (!was || !now || was.evidence <= 0 || total <= 0) continue;
      const share = (config.weights[c] * (now.mean - was.mean)) / total;
      if (Math.abs(share) < 1e-9) continue;
      explained += share;
      result.categories[c] = { underlying: round(share, 4), rating: round(share * perPoint, 4) };
    }
    const coverage = dUnderlying - explained;
    result.coverage = { underlying: round(coverage, 4), rating: round(coverage * perPoint, 4) };
    result.requirements = round(a.rating! - a.uncapped! - (b.rating! - b.uncapped!), 4);
  }
  return result;
}

export type TimelineEntry = {
  session: AssessedSession;
  step: SessionStep;
  before: RatingSnapshot;
  after: RatingSnapshot;
  contributions: Contributions;
  categories: Partial<Record<RatingCategory, number>>;
};

// The rating rebuilt from the driver's sessions, in the order they were driven
export function replayRating(sessions: readonly AssessedSession[], config: DriverRatingConfig): { state: RatingState; timeline: TimelineEntry[] } {
  // One entry per session: a session assessed again (late laps, a correction) replaces its earlier assessment, so the
  // same driving never counts twice
  const byKey = new Map(sessions.map((s) => [s.key, s]));
  const ordered = [...byKey.values()].sort((x, y) => (x.endedAt === y.endedAt ? (x.key < y.key ? -1 : x.key > y.key ? 1 : 0) : x.endedAt < y.endedAt ? -1 : 1));
  let state = EMPTY_STATE;
  const timeline: TimelineEntry[] = [];
  for (const session of ordered) {
    if (session.result.status !== 'assessed') continue;
    const before = state;
    const applied = applySession(state, session, config);
    state = applied.state;
    timeline.push({
      session,
      step: applied.step,
      before: snapshot(before, config),
      after: snapshot(state, config),
      contributions: contributions(before, state, config),
      categories: Object.fromEntries(Object.entries(state.categories).map(([c, e]) => [c, round(e!.mean, 2)])),
    });
  }
  return { state, timeline };
}

// The categories whose estimates are strongest and weakest (with evidence), for the profile and the coach
export function rankedCategories(state: RatingState): { category: RatingCategory; mean: number }[] {
  return RATING_CATEGORIES.flatMap((c) => {
    const e = state.categories[c];
    return e && e.evidence > 0 ? [{ category: c, mean: round(e.mean, 1) }] : [];
  }).sort((a, b) => b.mean - a.mean);
}

// A context's estimate as a rating on the same curve (no band requirements: an indication for the coach, labeled so)
export const contextRating = (estimate: ContextEstimate, config: DriverRatingConfig) => displayRating(curveRating(estimate.mean, config));

export type { Reason };
