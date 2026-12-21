import { applySession, EMPTY_STATE, snapshot, type RatingState } from './aggregate.ts';
import { RATING_CATEGORIES, type DriverRatingConfig, type RatingCategory } from './config.ts';
import { assessSession, summarizeCategories } from './session.ts';

type Scores = Record<RatingCategory, number>;
export type Scenario = {
  history: Scores;
  scores: Omit<Scores, 'cleanDriving'>;
  sessions: number;
  priorLaps: number;
  combos: number;
  laps: number;
  incidentLaps: number;
  confidence: number;
};

export const initialScenario: Scenario = {
  history: { pace: 80, consistency: 80, cleanDriving: 90, braking: 78, throttle: 82, steering: 84, racingLine: 81, stability: 85 },
  scores: { pace: 90, consistency: 89, braking: 87, throttle: 88, steering: 90, racingLine: 87, stability: 91 },
  sessions: 5, priorLaps: 80, combos: 2, laps: 20, incidentLaps: 1, confidence: 100,
};

export function runScenario(input: Scenario, config: DriverRatingConfig) {
  const { history, scores, sessions, priorLaps, combos, laps, incidentLaps, confidence } = input;
  const previous = '2000-01-01T00:00:00Z';
  const endedAt = '2001-01-01T00:00:00Z';
  const state: RatingState = { ...EMPTY_STATE, categories: {}, sessions, laps: priorLaps, combos: Array.from({ length: combos }, (_, i) => String(i)) };
  if (sessions) {
    state.lastSessionAt = previous;
    const evidence = Math.min(sessions, priorLaps / config.history.sessionEvidenceLaps, config.history.evidenceCap);
    for (const key of RATING_CATEGORIES) {
      state.categories[key] = { mean: history[key], evidence, sessions, laps: priorLaps, lastScore: history[key], lastAt: previous };
    }
  }

  // Only the incident channel comes from synthetic laps. No known distance, so penalties normalize by lap count.
  const { result: { categories } } = assessSession({
    key: 'scenario', simulator: '', car: '', carClass: null, track: '', trackKey: null, trackLengthFeet: null,
    startedAt: previous, endedAt, setupFixed: null, areas: [], reference: null,
    laps: Array.from({ length: laps }, (_, i) => ({
      id: String(i), lapNumber: i + 1, lapSeconds: 90, incidents: i < incidentLaps ? 1 : 0,
      offTrack: false, pitRoad: false, pitOut: false, flags: [], missingSamplesPct: 0, wet: null, trackTempC: null,
    })),
  }, config);
  for (const key of RATING_CATEGORIES) {
    if (key === 'cleanDriving') continue;
    categories[key] = {
      status: 'available', score: scores[key], confidence: confidence / 100, evidenceLaps: laps,
      subScores: {}, reasons: [], strengths: [], weaknesses: [],
    };
  }
  const result = summarizeCategories(categories, laps, config);
  const applied = applySession(state, { key: 'scenario', combo: '0', contexts: [], endedAt, laps, result }, config);
  return { before: snapshot(state, config), after: snapshot(applied.state, config), result };
}
