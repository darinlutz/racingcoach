// What the Driver Rating card's Coach's Assessment and What to Work On say, decided by rules from the calculated
// evidence (docs/driver-rating.md). The AI only rewords the assessment (coach.ts); the facts, the recommendations
// and their order come from here, so no recommendation names a corner, a number or a track the evidence doesn't hold.
// Pure, no I/O.

import { RATING_CATEGORIES, type Classification, type ConfidenceLevel, type DriverRatingConfig, type RatingCategory } from './config.ts';
import { rankedCategories, snapshot, type AssessedSession, type Contributions, type Limit, type RatingState } from './aggregate.ts';
import { round } from './stats.ts';

export type RecommendationCode =
  | 'paceBiggestLoss'
  | 'paceGap'
  | 'prioritizeConsecutiveLaps'
  | 'repeatCorner'
  | 'reduceMistakes'
  | 'stayOnTrack'
  | 'consistentBrakeReference'
  | 'consistentBrakePressure'
  | 'reduceCoasting'
  | 'releaseBrakeProgressively'
  | 'progressiveThrottle'
  | 'consistentThrottlePickup'
  | 'commitThrottle'
  | 'reduceSteeringCorrections'
  | 'consistentSteering'
  | 'repeatLine'
  | 'stabilizeCar'
  | 'measurePace'
  | 'keepBuilding';

const FROM_WEAKNESS: Record<string, RecommendationCode> = {
  areaLoss: 'paceBiggestLoss',
  paceDeficit: 'paceGap',
  lapVariation: 'prioritizeConsecutiveLaps',
  areaVariation: 'repeatCorner',
  mistakes: 'reduceMistakes',
  offTracks: 'stayOnTrack',
  incidentPoints: 'stayOnTrack',
  brakepointVariation: 'consistentBrakeReference',
  peakBrakeVariation: 'consistentBrakePressure',
  coasting: 'reduceCoasting',
  noTrailBraking: 'releaseBrakeProgressively',
  throttleCorrections: 'progressiveThrottle',
  pickupVariation: 'consistentThrottlePickup',
  slowToFull: 'commitThrottle',
  steeringCorrections: 'reduceSteeringCorrections',
  steeringVariation: 'consistentSteering',
  lineVariation: 'repeatLine',
  slides: 'stabilizeCar',
};

export type Recommendation =
  | { kind: 'general'; code: RecommendationCode; category: RatingCategory | null; params: Record<string, string | number>; impact: number }
  // From the driver's latest saved debrief, word for word (already checked when the debrief was made)
  | { kind: 'debrief'; text: string; area: string; track: string; car: string; at: string; debriefId: number };

export type LatestDebriefItem = { text: string; area: string; track: string; car: string; at: string; debriefId: number } | null;

const RECENT_SESSIONS = 5;
const RECENCY_DECAY = 0.8;

// One or two general recommendations from weaknesses that recur in recent sessions, ranked by expected impact
// (category weight × room to improve × how often it showed × the evidence's confidence, newer sessions counting more);
// then the latest debrief's practice item, or another general one when there's none
export function recommendations(
  state: RatingState,
  sessions: readonly AssessedSession[],
  latestDebrief: LatestDebriefItem,
  config: DriverRatingConfig,
  count = 3
): Recommendation[] {
  const recent = [...sessions]
    .filter((s) => s.result.status === 'assessed')
    .sort((a, b) => (a.endedAt < b.endedAt ? 1 : -1))
    .slice(0, RECENT_SESSIONS);
  const candidates = new Map<string, { code: RecommendationCode; category: RatingCategory; params: Record<string, string | number>; impact: number }>();
  recent.forEach((session, i) => {
    const recency = RECENCY_DECAY ** i;
    for (const category of RATING_CATEGORIES) {
      const result = session.result.categories[category];
      if (result.status !== 'available') continue;
      const room = (100 - (state.categories[category]?.mean ?? result.score ?? 100)) / 100;
      result.weaknesses.forEach((weakness, rank) => {
        const code = FROM_WEAKNESS[weakness.code];
        if (!code) return;
        const impact = (config.weights[category] / 100) * room * result.confidence * recency * (rank === 0 ? 1 : 0.6);
        const key = `${category}:${code}`;
        const existing = candidates.get(key);
        // The newest session's specifics (its corner and figures) are kept, the impact adds up across sessions
        if (existing) existing.impact += impact;
        else candidates.set(key, { code, category, params: { ...(weakness.params ?? {}) }, impact });
      });
    }
  });

  const ranked = [...candidates.values()].sort((a, b) => b.impact - a.impact || (a.code < b.code ? -1 : 1));
  // One per category, so the list isn't three ways of saying the same thing
  const general: Recommendation[] = [];
  const used = new Set<RatingCategory>();
  for (const c of ranked) {
    if (used.has(c.category)) continue;
    used.add(c.category);
    general.push({ kind: 'general', code: c.code, category: c.category, params: c.params, impact: round(c.impact, 4) });
  }
  // Evidence the rating is missing, then keeping the strengths, when the weaknesses run out
  if (!state.categories.pace) general.push({ kind: 'general', code: 'measurePace', category: 'pace', params: {}, impact: 0 });
  general.push({ kind: 'general', code: 'keepBuilding', category: null, params: {}, impact: 0 });

  const result: Recommendation[] = [];
  const generalSlots = latestDebrief ? count - 1 : count;
  result.push(...general.slice(0, Math.max(1, Math.min(2, generalSlots))));
  if (latestDebrief) result.push({ kind: 'debrief', ...latestDebrief });
  else if (general.length > result.length) result.push(general[result.length]);
  return result.slice(0, count);
}

export type ChangeReason = 'session' | 'correction' | 'methodology' | 'rebuild' | 'backfill';

// Everything the Coach's Assessment may say, from the scoring engine's results only
export type AssessmentFacts = {
  rating: number;
  classification: Classification;
  previous: number | null;
  // Change in the displayed rating (0 when it rounds the same)
  change: number;
  reason: ChangeReason;
  confidence: ConfidenceLevel | null;
  laps: number;
  sessions: number;
  strengths: { category: RatingCategory; score: number }[];
  weaknesses: { category: RatingCategory; score: number }[];
  // The categories that moved the last change most, in rating points (largest first by size)
  movers: { category: RatingCategory; rating: number }[];
  // What holds the rating below the next band
  limits: Limit[];
  nextBand: Classification | null;
  unmeasured: RatingCategory[];
};

const MOVER_MIN = 0.03;

export function assessmentFacts(
  state: RatingState,
  previousDisplayed: number | null,
  lastChange: Contributions | null,
  reason: ChangeReason,
  config: DriverRatingConfig
): AssessmentFacts | null {
  const now = snapshot(state, config);
  if (now.displayed === null) return null;
  const ranked = rankedCategories(state);
  const change = previousDisplayed === null ? 0 : round(now.displayed - previousDisplayed, 1);
  const movers = lastChange
    ? (Object.entries(lastChange.categories) as [RatingCategory, { rating: number }][])
        .filter(([, v]) => Math.abs(v.rating) >= MOVER_MIN)
        .sort((a, b) => Math.abs(b[1].rating) - Math.abs(a[1].rating))
        .slice(0, 3)
        .map(([category, v]) => ({ category, rating: round(v.rating, 2) }))
    : [];
  return {
    rating: now.displayed,
    classification: now.classification!,
    previous: previousDisplayed,
    change,
    reason,
    confidence: now.confidence,
    laps: state.laps,
    sessions: state.sessions,
    strengths: ranked.filter((c) => c.mean >= 70).slice(0, 2).map((c) => ({ category: c.category, score: Math.round(c.mean) })),
    weaknesses: [...ranked].reverse().filter((c) => c.mean < 75).slice(0, 2).map((c) => ({ category: c.category, score: Math.round(c.mean) })),
    movers,
    limits: [...now.limits, ...(now.next?.unmet ?? [])].slice(0, 4),
    nextBand: now.next?.band ?? null,
    unmeasured: RATING_CATEGORIES.filter((c) => !state.categories[c] && config.weights[c] > 0),
  };
}
