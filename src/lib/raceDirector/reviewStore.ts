// An incident's review on the server (docs/ai-race-director.md, Incident review): what was measured about it, worked out
// from the race's timeline each time, and the AI's assessment, written when the driver asks and kept. Every function
// takes the signed-in user's ID and reads only their rows.

import { createHash } from 'node:crypto';
import { ownSessionLaps } from '../collectorLaps';
import { query } from '../db';
import type { Language } from '../i18n/languages';
import { lapSamplesFromText } from '../lapData';
import { canUseInCarCoach } from '../roles';
import { getEnableAiFeatures } from '../siteSettings';
import type { Units } from '../units';
import type { User } from '../users';
import { readRaceDirectorSettings } from './access';
import type { ViewEvent } from './edits';
import type { Assessment } from './incidentAssessment';
import { reviewable, reviewIncident, type IncidentReview } from './incidentReview';
import { writeAssessment } from './incidentWriter';
import type { RaceMeta } from './schemas';
import { oneAtATime, readRace, readTimeline } from './store';

const LAPS_EACH_SIDE = 5;

export type SavedAssessment = { assessment: Assessment; other: number | null; language: string; createdAt: string; outdated: boolean };
export type ReviewView = {
  event: ViewEvent; meta: Pick<RaceMeta, 'track' | 'trackConfig' | 'trackKey' | 'startedAt' | 'drivers' | 'playerCarIdx'>; zero: number;
  review: IncidentReview | null; // null when its positions weren't recorded
  saved: SavedAssessment | null;
  unavailable: 'aiOff' | 'membership' | 'assessmentOff' | null;
};

export async function reviewUnavailable(user: User): Promise<ReviewView['unavailable']> {
  return !(await getEnableAiFeatures()) ? 'aiOff' : !(await readRaceDirectorSettings()).assessment ? 'assessmentOff' : canUseInCarCoach(user) ? null : 'membership';
}

type Loaded = { event: ViewEvent; meta: RaceMeta; zero: number; review: IncidentReview | null };

// Only the part of the timeline round the incident, and the driver's laps round that one
export async function loadReview(userId: number, raceId: string, eventId: string, units: Units, other: number | null): Promise<Loaded | null> {
  const race = await readRace(userId, raceId);
  const event = race?.events.find((e) => e.id === eventId);
  if (!race?.summary || !event || !reviewable(event)) return null;
  const { meta, summary } = race;
  const review = await oneAtATime(async () => {
    const timeline = await readTimeline(raceId, (event.t - 30) * 1000, (event.t + 15) * 1000);
    const own = meta.playerCarIdx >= 0 && [event.car, ...event.others].includes(meta.playerCarIdx) ? timeline.cars.get(meta.playerCarIdx) : undefined;
    let lap = -1;
    for (let i = 0; own && i < own.n && own.t[i] <= event.t * 1000; i++) if (own.lap[i] >= 0) lap = own.lap[i];
    const numbers = lap < 0 ? [] : Array.from({ length: 2 * LAPS_EACH_SIDE + 1 }, (_, i) => lap - LAPS_EACH_SIDE + i).filter((n) => n >= 0);
    const laps = meta.subSessionId > 0 && numbers.length > 0 ? await ownSessionLaps(userId, meta.subSessionId, meta.sessionNum, numbers) : [];
    return reviewIncident({ event, meta, summary, timeline, laps: laps.map(lapSamplesFromText), units, other });
  });
  return { event, meta, zero: summary.green ?? summary.from, review };
}

// What an assessment rests on: when that changes, it's no longer of this incident as it's now known
const basisOf = (event: ViewEvent, other: number | null) => createHash('sha256').update(JSON.stringify([event.type, Math.round(event.t * 10), event.car, event.others, other])).digest('hex').slice(0, 32);

type Row = { assessment: Assessment; other_car: number | null; language: string; basis: string; created_at: Date };
async function readSaved(userId: number, event: ViewEvent): Promise<SavedAssessment | null> {
  const [row] = await query<Row>('SELECT assessment, other_car, language, basis, created_at FROM racingcoach."RaceDirectorReviews" WHERE event_id = $1 AND user_id = $2', [event.id, userId]);
  return row ? { assessment: row.assessment, other: row.other_car, language: row.language, createdAt: row.created_at.toISOString(), outdated: row.basis !== basisOf(event, row.other_car) } : null;
}

// Without another car asked for, the one the saved assessment is about
export async function readReview(user: User, raceId: string, eventId: string, units: Units, other: number | null): Promise<ReviewView | null> {
  if (other === null) {
    const [row] = await query<{ other_car: number | null }>('SELECT other_car FROM racingcoach."RaceDirectorReviews" WHERE event_id = $1 AND race_id = $2 AND user_id = $3', [eventId, raceId, user.id]);
    other = row?.other_car ?? null;
  }
  const loaded = await loadReview(user.id, raceId, eventId, units, other);
  if (!loaded) return null;
  const { track, trackConfig, trackKey, startedAt, drivers, playerCarIdx } = loaded.meta;
  return { ...loaded, meta: { track, trackConfig, trackKey, startedAt, drivers, playerCarIdx }, saved: await readSaved(user.id, loaded.event), unavailable: await reviewUnavailable(user) };
}

// Has the AI assess it, in place of any earlier assessment. 'unwritten' when nothing it wrote could be used
export async function assessIncident(user: User, raceId: string, eventId: string, units: Units, language: Language, other: number | null): Promise<SavedAssessment | null | { failed: true } | { invalid: string }> {
  const loaded = await loadReview(user.id, raceId, eventId, units, other);
  if (!loaded) return null;
  const { event, meta, review } = loaded;
  if (!review) return { invalid: 'positions' };
  const assessment = await writeAssessment(event, review, meta, units, language);
  if (!assessment) return { failed: true };
  // The race may have been deleted meanwhile
  await query(
    `INSERT INTO racingcoach."RaceDirectorReviews" (event_id, race_id, user_id, other_car, language, basis, assessment)
     SELECT id, race_id, user_id, $4, $5, $6, $7::jsonb FROM racingcoach."RaceDirectorEvents" WHERE id = $1 AND race_id = $2 AND user_id = $3
     ON CONFLICT (event_id) DO UPDATE SET other_car = EXCLUDED.other_car, language = EXCLUDED.language, basis = EXCLUDED.basis, assessment = EXCLUDED.assessment, created_at = now()`,
    [eventId, raceId, user.id, review.other, language, basisOf(event, review.other), JSON.stringify(assessment)]
  );
  return readSaved(user.id, event);
}

export async function deleteAssessment(userId: number, raceId: string, eventId: string): Promise<boolean> {
  return (await query('DELETE FROM racingcoach."RaceDirectorReviews" WHERE event_id = $1 AND race_id = $2 AND user_id = $3 RETURNING 1', [eventId, raceId, userId])).length > 0;
}
