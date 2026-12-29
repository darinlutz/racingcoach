import { query } from '@/lib/db';
import { ensureUserSchema } from '@/lib/users';
import type { RatingSnapshot, RatingState } from './aggregate';
import { CLASSIFICATIONS, RATING_CATEGORIES, type Classification, type ConfidenceLevel, type RatingCategory } from './config';
import type { CoachingRow } from './coach';
import type { Reason, SessionResult } from './session';
import { ratingConfigVersion, ratedFor, readRatingSettings } from './store';

// What My Dashboard's Driver Rating card and GET /api/driver-rating show: read from the precomputed state, history and
// coaching rows only, never from laps or telemetry, so the dashboard stays fast however many laps the driver has.

export type RatingTrend = 'up' | 'down' | 'flat';

export type CategoryView = {
  category: RatingCategory;
  weight: number;
  // 0-100, null when never measured
  score: number | null;
  // How much evidence it rests on, 0-1 (sessions' worth against the cap)
  evidence: number;
  sessions: number;
  // From the newest session that measured it
  strengths: Reason[];
  weaknesses: Reason[];
  // Why it isn't measured, from the newest session that tried
  unavailable: Reason[];
};

export type DriverRatingView =
  | { status: 'noLaps' }
  | { status: 'pending' }
  | { status: 'notAssessable'; reasons: Reason[] }
  | {
      status: 'rated';
      displayed: number;
      classification: Classification;
      confidence: ConfidenceLevel | null;
      change: number;
      changeReason: string | null;
      trend: RatingTrend;
      laps: number;
      sessions: number;
      lastAssessedAt: string | null;
      next: { band: Classification; rating: number } | null;
      limits: RatingSnapshot['limits'];
      bands: { band: Classification; min: number }[];
      categories: CategoryView[];
      contexts: RatingState['contexts'];
      history: { at: string; displayed: number; confidence: ConfidenceLevel | null; categories: Partial<Record<RatingCategory, number>> }[];
      coaching: Pick<CoachingRow, 'status' | 'assessment' | 'facts' | 'recommendations' | 'createdAt'> | null;
      methodology: string;
    };

const HISTORY_POINTS = 30;

// The card's data, or null when Driver Rating isn't on for this driver
export async function readDriverRatingView(user: { id: number; role: string | null | undefined }): Promise<DriverRatingView | null> {
  const settings = await readRatingSettings();
  if (!ratedFor(settings, user.role)) return null;
  await ensureUserSchema();
  const [state] = await query<{ config_version: number; revision: number; state: RatingState; snapshot: RatingSnapshot; displayed: string | null; last_session_at: Date | null }>(
    `SELECT config_version, revision, state, snapshot, displayed, last_session_at FROM racingcoach."DriverRatingStates" WHERE user_id = $1`,
    [user.id]
  );
  if (!state || state.displayed === null) {
    const [laps] = await query<{ any: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM racingcoach."CollectorLaps" WHERE user_id = $1 AND expires_at > now()) AS any`,
      [user.id]
    );
    const insufficient = await query<{ reasons: Reason[] }>(
      `SELECT reasons FROM racingcoach."DriverSessionAssessments" WHERE user_id = $1 AND status = 'insufficient' ORDER BY ended_at DESC LIMIT 3`,
      [user.id]
    );
    if (insufficient.length > 0) {
      const seen = new Set<string>();
      const reasons = insufficient.flatMap((r) => r.reasons).filter((r) => (seen.has(r.code) ? false : (seen.add(r.code), true)));
      return { status: 'notAssessable', reasons };
    }
    return laps?.any ? { status: 'pending' } : { status: 'noLaps' };
  }

  const [config, history, latestCoaching, recent] = await Promise.all([
    ratingConfigVersion(state.config_version),
    query<{ at: Date; confidence: ConfidenceLevel | null; categories: Partial<Record<RatingCategory, number>>; new_displayed: string | null; previous_displayed: string | null; reason: string }>(
      `SELECT at, confidence, categories, new_displayed, previous_displayed, reason FROM racingcoach."DriverRatingHistory"
       WHERE user_id = $1 AND superseded_at IS NULL AND new_displayed IS NOT NULL ORDER BY at DESC, id DESC LIMIT $2`,
      [user.id, HISTORY_POINTS]
    ),
    query<{ status: 'ai' | 'fallback'; assessment: string | null; facts: CoachingRow['facts']; recommendations: CoachingRow['recommendations']; created_at: Date }>(
      `SELECT status, assessment, facts, recommendations, created_at FROM racingcoach."DriverCoachingAssessments"
       WHERE user_id = $1 AND revision = $2 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [user.id, state.revision]
    ),
    query<{ result: SessionResult }>(
      `SELECT result FROM racingcoach."DriverSessionAssessments" WHERE user_id = $1 AND status = 'assessed' AND result IS NOT NULL
       ORDER BY ended_at DESC LIMIT 10`,
      [user.id]
    ),
  ]);

  const displayed = Number(state.displayed);
  const last = history[0];
  const previous = last?.previous_displayed != null ? Number(last.previous_displayed) : null;
  // The change as shown: of the displayed values, so one that rounds away is no change
  const change = previous === null ? 0 : Math.round((Number(last.new_displayed) - previous) * 100) / 100;
  const snap = state.snapshot;

  const categories: CategoryView[] = RATING_CATEGORIES.map((category) => {
    const estimate = state.state.categories[category];
    const measured = recent.find((r) => r.result.categories[category]?.status === 'available');
    const tried = recent.find((r) => r.result.categories[category] && r.result.categories[category].status !== 'available');
    return {
      category,
      weight: config.config.weights[category],
      score: estimate && estimate.evidence > 0 ? Math.round(estimate.mean * 10) / 10 : null,
      evidence: estimate ? Math.min(1, estimate.evidence / config.config.history.evidenceCap) : 0,
      sessions: estimate?.sessions ?? 0,
      strengths: measured?.result.categories[category].strengths ?? [],
      weaknesses: measured?.result.categories[category].weaknesses ?? [],
      unavailable: !estimate && tried ? tried.result.categories[category].reasons : [],
    };
  });

  const coaching = latestCoaching[0]
    ? {
        status: latestCoaching[0].status,
        assessment: latestCoaching[0].assessment,
        facts: latestCoaching[0].facts,
        recommendations: latestCoaching[0].recommendations,
        createdAt: latestCoaching[0].created_at.toISOString(),
      }
    : null;

  return {
    status: 'rated',
    displayed,
    classification: snap.classification ?? 'rookie',
    confidence: snap.confidence,
    change,
    changeReason: last?.reason ?? null,
    trend: change > 0 ? 'up' : change < 0 ? 'down' : 'flat',
    laps: state.state.laps,
    sessions: state.state.sessions,
    lastAssessedAt: state.last_session_at?.toISOString() ?? null,
    next: snap.next ? { band: snap.next.band, rating: snap.next.rating } : null,
    limits: snap.limits,
    bands: CLASSIFICATIONS.map((band) => ({ band, min: config.config.bands[band] })),
    categories,
    contexts: state.state.contexts,
    history: history
      .map((h) => ({ at: h.at.toISOString(), displayed: Number(h.new_displayed), confidence: h.confidence, categories: h.categories }))
      .reverse(),
    coaching,
    methodology: config.methodology,
  };
}
