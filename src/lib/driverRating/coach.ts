import { createAgent } from 'langchain';
import { z } from 'zod';
import { chatModel } from '@/lib/aiModels';
import { checkedAnswer, languageCheck } from '@/lib/answerChecks';
import { query } from '@/lib/db';
import { aiLanguageRule, isLanguage, DEFAULT_LANGUAGE, type Language } from '@/lib/i18n/languages';
import { meteredServicesOn } from '@/lib/meteredServices';
import { siteAiCall } from '@/lib/rateLimits';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { TRACK_POSITION_RULE } from '@/lib/trackPositions';
import type { AssessedSession, Contributions, ContextRef, RatingState } from './aggregate';
import { assessmentFacts, recommendations, type AssessmentFacts, type ChangeReason, type LatestDebriefItem, type Recommendation } from './recommendations';
import type { SessionResult } from './session';
import { ratingConfigVersion } from './store';

// The Coach's Assessment and What to Work On (docs/driver-rating.md). The facts and the recommendations are decided by
// rules (recommendations.ts); the AI (feature driverRating, the site's own call) only puts the facts into two to four
// sentences in the driver's language, and its answer is refused when it carries a number the facts don't. It never
// changes the rating, and the card never waits for it: without AI (Enable AI Features off, the emergency stop, a
// failed call) the card words the same facts from the dictionaries.

const RECENT_SESSIONS = 10;

const assessmentSchema = z.object({
  assessment: z.string().describe("Two to four sentences: the driver's rating, what moved it, and what holds it back, from the facts only"),
});

const PROMPT = [
  "You are a professional race driving coach writing the short Coach's Assessment on a driver's dashboard.",
  'The Driver Rating (1.0 to 10.0) and everything about it is calculated by the site; you only explain the facts you are given.',
  'Write two to four plain sentences. Be direct and specific, never flattering or harsh.',
  'Use the rating exactly as given, with two decimal places. Never calculate, estimate, round differently or invent a number: every number you write must appear in the facts.',
  'When change is 0, say the rating is unchanged; never call a change of 0 a rise or a fall.',
  'When reason is methodology, rebuild or backfill, say the rating was recalculated, not that the driving changed. When reason is correction, say laps that arrived late were added.',
  'Explain a change with its movers (the categories that moved it most) and what holds the rating below the next band with its limits.',
  'Name categories in plain words (pace, consistency, clean driving, braking, throttle, steering, racing line, car control). Never mention iRating, Safety Rating, license class or finishing positions.',
  'Never name a corner, a turn or a part of the track, and never give a setup change, a brakepoint or a number to aim for: the What to Work On list does that.',
  TRACK_POSITION_RULE,
].join('\n');

// Every number the answer may contain: those in the facts, as written there
export function allowedNumbers(facts: AssessmentFacts): Set<string> {
  const values: number[] = [facts.rating, Math.abs(facts.change), facts.laps, facts.sessions, 10, 1];
  if (facts.previous !== null) values.push(facts.previous);
  for (const c of [...facts.strengths, ...facts.weaknesses]) values.push(c.score);
  for (const m of facts.movers) values.push(Math.abs(m.rating));
  for (const l of facts.limits) for (const v of Object.values(l.params ?? {})) if (typeof v === 'number') values.push(v);
  const set = new Set<string>();
  for (const v of values) {
    set.add(String(v));
    set.add(v.toFixed(1));
    set.add(v.toFixed(2));
    if (Number.isInteger(v)) set.add(String(Math.trunc(v)));
  }
  return set;
}

// The numbers in the text that the facts don't hold (decimal commas read as points)
export function unsupportedNumbers(text: string, allowed: Set<string>): string[] {
  const found = text.match(/\d+(?:[.,]\d+)?/g) ?? [];
  return found.map((n) => n.replace(',', '.')).filter((n) => !allowed.has(n) && !allowed.has(String(Number(n))));
}

type HistoryRow = { previous_displayed: string | null; contributions: Contributions | null; reason: ChangeReason };

async function latestDebriefItem(userId: number): Promise<LatestDebriefItem> {
  const [row] = await query<{ id: number; track: string; car: string; created_at: Date; item: { area?: string; text?: string } | null }>(
    `SELECT id, track, car, created_at, debrief->'practice'->0 AS item FROM racingcoach."DebriefSessions"
     WHERE user_id = $1 AND expires_at > now() AND jsonb_typeof(debrief->'practice'->0) = 'object'
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [userId]
  );
  if (!row?.item?.text) return null;
  return { text: row.item.text, area: row.item.area ?? '', track: row.track, car: row.car, at: row.created_at.toISOString(), debriefId: row.id };
}

export async function recentAssessedSessions(userId: number, limit = RECENT_SESSIONS): Promise<AssessedSession[]> {
  const rows = await query<{ session_key: string; ended_at: Date; combo: string; contexts: ContextRef[]; lap_count: number; result: SessionResult }>(
    `SELECT session_key, ended_at, combo, contexts, lap_count, result FROM racingcoach."DriverSessionAssessments"
     WHERE user_id = $1 AND status = 'assessed' AND result IS NOT NULL ORDER BY ended_at DESC LIMIT $2`,
    [userId, limit]
  );
  return rows.map((r) => ({ key: r.session_key, endedAt: r.ended_at.toISOString(), combo: r.combo, contexts: r.contexts, laps: r.lap_count, result: r.result }));
}

async function aiAssessment(facts: AssessmentFacts, language: Language): Promise<{ text: string; model: string | null } | null> {
  if (!(await getEnableAiFeatures()) || !(await meteredServicesOn())) return null;
  const allowed = allowedNumbers(facts);
  const ask = async (feedback?: string) => {
    const result = await siteAiCall('driverRating', async () => {
      const agent = createAgent({
        model: await chatModel('driverRating', 0.4),
        tools: [],
        systemPrompt: `${PROMPT}\n${aiLanguageRule(language)}`,
        responseFormat: assessmentSchema,
      });
      const content = `Facts (JSON):\n${JSON.stringify(facts)}${feedback ? `\n\nYour previous answer had a problem; write it again. ${feedback}` : ''}`;
      return agent.invoke({ messages: [{ role: 'user', content }] });
    });
    return (result.structuredResponse as z.infer<typeof assessmentSchema>).assessment.trim().slice(0, 1200);
  };
  try {
    let text = await ask();
    let bad = unsupportedNumbers(text, allowed);
    if (bad.length > 0) {
      text = await ask(`It contains numbers that are not in the facts: ${bad.join(', ')}. Use only numbers from the facts.`);
      bad = unsupportedNumbers(text, allowed);
      if (bad.length > 0) {
        console.warn(`Driver rating assessment refused: numbers not in the facts (${bad.join(', ')})`);
        return null;
      }
    }
    const check = await languageCheck(language);
    const clean = await checkedAnswer(text, (feedback) => ask(feedback), check);
    if (unsupportedNumbers(clean, allowed).length > 0) return null;
    return { text: clean, model: null };
  } catch (error) {
    console.warn('Driver rating assessment AI:', error instanceof Error ? error.message : error);
    return null;
  }
}

export type CoachingRow = {
  revision: number;
  status: 'ai' | 'fallback';
  assessment: string | null;
  facts: AssessmentFacts;
  recommendations: Recommendation[];
  createdAt: string;
};

// Writes the Coach's Assessment for the driver's current rating, unless one for this rating, debrief and language is
// already there (force: an Admin's regeneration). Never throws: the rating stands without it.
export async function refreshCoaching(userId: number, options: { force?: boolean } = {}): Promise<CoachingRow | null> {
  try {
    const [state] = await query<{ config_version: number; revision: number; state: RatingState; displayed: string | null }>(
      `SELECT config_version, revision, state, displayed FROM racingcoach."DriverRatingStates" WHERE user_id = $1`,
      [userId]
    );
    if (!state || state.displayed === null) return null;
    const [user] = await query<{ preferred_language: string }>(`SELECT preferred_language FROM racingcoach."Users" WHERE id = $1`, [userId]);
    const language: Language = user && isLanguage(user.preferred_language) ? user.preferred_language : DEFAULT_LANGUAGE;
    const debrief = await latestDebriefItem(userId);
    if (!options.force) {
      const [latest] = await query<{ revision: number; debrief_id: number | null; language: string }>(
        `SELECT revision, debrief_id, language FROM racingcoach."DriverCoachingAssessments" WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [userId]
      );
      if (latest && latest.revision === state.revision && (latest.debrief_id ?? null) === (debrief?.debriefId ?? null) && latest.language === language) return null;
    }
    const config = (await ratingConfigVersion(state.config_version)).config;
    const [last] = await query<HistoryRow & { id: number }>(
      `SELECT id, previous_displayed, contributions, reason FROM racingcoach."DriverRatingHistory"
       WHERE user_id = $1 AND superseded_at IS NULL ORDER BY at DESC, id DESC LIMIT 1`,
      [userId]
    );
    const previous = last?.previous_displayed != null ? Number(last.previous_displayed) : null;
    const facts = assessmentFacts(state.state, previous, last?.contributions ?? null, last?.reason ?? 'session', config);
    if (!facts) return null;
    const recs = recommendations(state.state, await recentAssessedSessions(userId), debrief, config);
    const ai = await aiAssessment(facts, language);
    const [row] = await query<{ created_at: Date }>(
      `INSERT INTO racingcoach."DriverCoachingAssessments" (user_id, revision, history_id, debrief_id, language, status, assessment, facts, recommendations, model)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING created_at`,
      [userId, state.revision, last?.id ?? null, debrief?.debriefId ?? null, language, ai ? 'ai' : 'fallback', ai?.text ?? null, JSON.stringify(facts), JSON.stringify(recs), ai?.model ?? null]
    );
    // Only the latest few are kept
    await query(
      `DELETE FROM racingcoach."DriverCoachingAssessments" WHERE user_id = $1 AND id NOT IN (
         SELECT id FROM racingcoach."DriverCoachingAssessments" WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 20)`,
      [userId]
    );
    return { revision: state.revision, status: ai ? 'ai' : 'fallback', assessment: ai?.text ?? null, facts, recommendations: recs, createdAt: row.created_at.toISOString() };
  } catch (error) {
    console.error(`Driver rating coaching for user ${userId} failed:`, error);
    return null;
  }
}
