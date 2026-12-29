import { createAgent } from 'langchain';
import { z } from 'zod';
import { chatModel } from '@/lib/aiModels';
import { checkedAnswer, languageCheck } from '@/lib/answerChecks';
import { query } from '@/lib/db';
import { unsupportedNumbers } from '@/lib/driverRating/coach';
import { aiLanguageRule, DEFAULT_LANGUAGE, isLanguage, type Language } from '@/lib/i18n/languages';
import { driverRatingEn, type DriverRatingText } from '@/lib/i18n/dictionaries/driverRatingText';
import { driverRatingPt } from '@/lib/i18n/dictionaries/driverRatingTextPt';
import { driverRatingEs } from '@/lib/i18n/dictionaries/driverRatingTextEs';
import { driverRatingDe } from '@/lib/i18n/dictionaries/driverRatingTextDe';
import { driverRatingFr } from '@/lib/i18n/dictionaries/driverRatingTextFr';
import { driverRatingIt } from '@/lib/i18n/dictionaries/driverRatingTextIt';
import { meteredServicesOn } from '@/lib/meteredServices';
import { practiceProblem, practiceRule, practiceSentences, type PracticeItem } from '@/lib/practiceItems';
import { siteAiCall } from '@/lib/rateLimits';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { TRACK_POSITION_RULE } from '@/lib/trackPositions';
import type { SessionMetrics, SessionResult } from '@/lib/driverRating/session';
import { fallbackNote, fallbackPractice, noteNumbers, progressFacts, spokenNote, type DebriefPractice, type NoteSession, type ProgressFacts } from './rules';

// The progress agent (docs/driver-rating.md, Progress notes): after a session settles and Driver Rating has assessed it
// and rebuilt the rating (driverRating/jobs.ts's scan), it compares the session with the driver's earlier sessions of
// the same car and track and their last saved debrief there, and writes a short note with two practice items. The
// facts and the practice areas are decided by rules (rules.ts); the AI (the site's own driverRating call) only words
// them, and is refused when it writes a number the facts don't hold, so the fixed words stand in. Never throws.

const TEXT: Record<Language, DriverRatingText> = { en: driverRatingEn, pt: driverRatingPt, es: driverRatingEs, de: driverRatingDe, fr: driverRatingFr, it: driverRatingIt };
// Only sessions that ended recently get a note: a backfill or a late correction of an old session doesn't
const RECENT_MS = 3 * 24 * 60 * 60_000;
const KEEP = 50;
const EARLIER = 20;

const noteSchema = z.object({
  note: z.string().describe('Two to four sentences: how this session compares with the earlier ones and what the rating did, from the facts only'),
  practice: z.array(z.object({ area: z.string(), text: z.string() })).describe('One item per requested focus area, in order'),
});

const PROMPT = [
  "You are the driver's race engineer writing a short progress note after their driving session. It is shown on their dashboard and read to them over the radio when they next leave the pits.",
  'The facts are measured by the site; you only explain them. Write the note in two to four plain spoken sentences: how this session compared with their earlier sessions in this car at this track (best lap, consistency, incidents, the skill categories that improved or declined), and their Driver Rating.',
  'Use the Driver Rating exactly as given, with two decimal places. Never calculate, estimate or invent a number: every number you write must appear in the facts. Write seconds as plain numbers ("0.42 seconds"), never as lap times of your own.',
  'When earlierHere is 0, say this was their first assessed session in this car at this track and compare with nothing. When lastDebrief is given, say whether the areas it asked them to work on still cost them the most time (stillAnIssue).',
  'Never mention iRating, Safety Rating, license class or finishing positions, and never give a setup change.',
  TRACK_POSITION_RULE,
].join('\n');

const textFor = (language: Language) => TEXT[language].progress;

type Generated = { note: string; practice: PracticeItem[]; status: 'ai' | 'fallback' };

async function aiNote(facts: ProgressFacts, language: Language): Promise<Generated | null> {
  if (!(await getEnableAiFeatures()) || !(await meteredServicesOn())) return null;
  const areas = facts.practiceAreas.map((a) => a.area);
  const allowed = noteNumbers(facts);
  const ask = async (feedback?: string) => {
    const result = await siteAiCall('driverRating', async () => {
      const agent = createAgent({
        model: await chatModel('driverRating', 0.5),
        tools: [],
        systemPrompt: `${PROMPT}\n${practiceRule(areas)}\n${aiLanguageRule(language)}`,
        responseFormat: noteSchema,
      });
      const content = `Facts (JSON):\n${JSON.stringify(facts)}${feedback ? `\n\nYour previous answer had a problem; write it again. ${feedback}` : ''}`;
      return agent.invoke({ messages: [{ role: 'user', content }] });
    });
    const out = result.structuredResponse as z.infer<typeof noteSchema>;
    return { note: out.note.trim().slice(0, 1200), practice: out.practice.map((p) => ({ area: p.area.trim(), text: p.text.trim().replace(/\s+/g, ' ') })) };
  };
  const problems = (g: { note: string; practice: PracticeItem[] }) => {
    const bad = unsupportedNumbers([g.note, ...g.practice.map((p) => p.text)].join(' '), allowed);
    return [bad.length ? `It contains numbers that are not in the facts: ${bad.join(', ')}. Use only numbers from the facts.` : '', practiceProblem(g.practice, areas, language)]
      .filter(Boolean)
      .join(' ');
  };
  try {
    let generated = await ask();
    const first = problems(generated);
    if (first) {
      generated = await ask(first);
      if (problems(generated)) {
        console.warn('Progress note refused: its numbers or practice items failed the checks');
        return null;
      }
    }
    const check = await languageCheck(language, [facts.track, facts.car, ...areas]);
    const note = await checkedAnswer(generated.note, async (feedback) => (await ask(feedback)).note, check);
    const practice: PracticeItem[] = [];
    for (const item of generated.practice) {
      const text = await checkedAnswer(item.text, async (feedback) => (await ask(feedback)).practice.find((p) => p.area === item.area)?.text ?? item.text, check);
      practice.push({ area: item.area, text });
    }
    if (problems({ note, practice })) return null;
    return { note, practice, status: 'ai' };
  } catch (error) {
    console.warn('Progress note AI:', error instanceof Error ? error.message : error);
    return null;
  }
}

type AssessmentRow = {
  id: number;
  session_key: string;
  ended_at: Date;
  simulator: string;
  car: string;
  track: string;
  track_key: string | null;
  lap_count: number;
  metrics: SessionMetrics;
  result: SessionResult | null;
};

const toSession = (r: AssessmentRow): NoteSession => ({
  key: r.session_key,
  endedAt: r.ended_at.toISOString(),
  simulator: r.simulator,
  car: r.car,
  track: r.track,
  laps: r.lap_count,
  metrics: r.metrics,
  result: r.result,
});

async function lastDebrief(userId: number, track: string, car: string, before: Date): Promise<DebriefPractice> {
  const [row] = await query<{ created_at: Date; practice: { area: string; text: string }[] }>(
    `SELECT created_at, debrief->'practice' AS practice FROM racingcoach."DebriefSessions"
     WHERE user_id = $1 AND lower(track) = lower($2) AND lower(car) = lower($3) AND created_at <= $4
       AND expires_at > now() AND jsonb_typeof(debrief->'practice'->0) = 'object'
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [userId, track, car, before]
  );
  return row ? { at: row.created_at.toISOString(), items: row.practice.filter((p) => p && typeof p.area === 'string' && typeof p.text === 'string') } : null;
}

// The rating after this session: its history row when it moved the rating, else the current rating
async function ratingAfter(userId: number, assessmentId: number): Promise<{ now: number; previous: number | null } | null> {
  const [history] = await query<{ new_displayed: string | null; previous_displayed: string | null }>(
    `SELECT new_displayed, previous_displayed FROM racingcoach."DriverRatingHistory"
     WHERE user_id = $1 AND assessment_id = $2 AND superseded_at IS NULL ORDER BY id DESC LIMIT 1`,
    [userId, assessmentId]
  );
  if (history?.new_displayed != null) return { now: Number(history.new_displayed), previous: history.previous_displayed != null ? Number(history.previous_displayed) : null };
  const [state] = await query<{ displayed: string | null }>(`SELECT displayed FROM racingcoach."DriverRatingStates" WHERE user_id = $1`, [userId]);
  return state?.displayed != null ? { now: Number(state.displayed), previous: Number(state.displayed) } : null;
}

export async function writeProgressNote(userId: number, sessionKey: string): Promise<boolean> {
  try {
    const [row] = await query<AssessmentRow>(
      `SELECT id, session_key, ended_at, simulator, car, track, track_key, lap_count, metrics, result FROM racingcoach."DriverSessionAssessments"
       WHERE user_id = $1 AND session_key = $2 AND status IN ('assessed', 'insufficient') AND metrics IS NOT NULL`,
      [userId, sessionKey]
    );
    if (!row || Date.now() - row.ended_at.getTime() > RECENT_MS) return false;
    const [exists] = await query(`SELECT 1 FROM racingcoach."DriverProgressNotes" WHERE user_id = $1 AND session_key = $2`, [userId, sessionKey]);
    if (exists) return false;
    const earlier = await query<AssessmentRow>(
      `SELECT id, session_key, ended_at, simulator, car, track, track_key, lap_count, metrics, result FROM racingcoach."DriverSessionAssessments"
       WHERE user_id = $1 AND session_key <> $2 AND status IN ('assessed', 'insufficient') AND metrics IS NOT NULL
         AND simulator = $3 AND lower(car) = lower($4) AND lower(track) = lower($5) AND ended_at < $6
       ORDER BY ended_at DESC LIMIT $7`,
      [userId, sessionKey, row.simulator, row.car, row.track, row.ended_at, EARLIER]
    );
    const [user] = await query<{ preferred_language: string }>(`SELECT preferred_language FROM racingcoach."Users" WHERE id = $1`, [userId]);
    const language: Language = user && isLanguage(user.preferred_language) ? user.preferred_language : DEFAULT_LANGUAGE;
    const facts = progressFacts(toSession(row), earlier.map(toSession), await ratingAfter(userId, row.id), await lastDebrief(userId, row.track, row.car, new Date()));
    const t = textFor(language);
    const generated = (await aiNote(facts, language)) ?? { note: fallbackNote(facts, { t, locale: language }), practice: fallbackPractice(facts, t), status: 'fallback' as const };
    if (!generated.note && generated.practice.length === 0) return false;
    await query(
      `INSERT INTO racingcoach."DriverProgressNotes" (user_id, session_key, simulator, car, track, track_key, ended_at, language, status, note, practice, facts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (user_id, session_key) DO NOTHING`,
      [userId, sessionKey, row.simulator, row.car, row.track, row.track_key, row.ended_at, language, generated.status, generated.note, JSON.stringify(generated.practice), JSON.stringify(facts)]
    );
    await query(
      `DELETE FROM racingcoach."DriverProgressNotes" WHERE user_id = $1 AND id NOT IN (
         SELECT id FROM racingcoach."DriverProgressNotes" WHERE user_id = $1 ORDER BY ended_at DESC, id DESC LIMIT ${KEEP})`,
      [userId]
    );
    return true;
  } catch (error) {
    console.error(`Progress note for user ${userId} failed:`, error);
    return false;
  }
}

// After the scan assessed a driver's sessions: a note for each, oldest first, so the newest is the one played next
export async function writeProgressNotes(userId: number, sessionKeys: string[]): Promise<void> {
  for (const key of sessionKeys) await writeProgressNote(userId, key);
}

export type ProgressNoteView = {
  id: number;
  track: string;
  car: string;
  endedAt: string;
  note: string;
  practice: PracticeItem[];
  playedAt: string | null;
};

// My Dashboard's card: the driver's own newest note
export async function readLatestProgressNote(userId: number): Promise<ProgressNoteView | null> {
  const [row] = await query<{ id: number; track: string; car: string; ended_at: Date; note: string; practice: PracticeItem[]; played_at: Date | null }>(
    `SELECT id, track, car, ended_at, note, practice, played_at FROM racingcoach."DriverProgressNotes"
     WHERE user_id = $1 ORDER BY ended_at DESC, id DESC LIMIT 1`,
    [userId]
  );
  return row ? { id: row.id, track: row.track, car: row.car, endedAt: row.ended_at.toISOString(), note: row.note, practice: row.practice, playedAt: row.played_at?.toISOString() ?? null } : null;
}

// The collector's pit briefing at the start of the next session: the newest note not said yet (two weeks at most),
// as spoken lines, marked said so it's heard once. Its practice items are for the car and track it was written for.
export async function takeProgressNoteForRadio(
  userId: number,
  language: Language,
  sameCombo: (track: string, car: string) => boolean
): Promise<{ lines: string[]; practice: PracticeItem[] } | null> {
  const [row] = await query<{ id: number; track: string; car: string; note: string; practice: PracticeItem[] }>(
    `UPDATE racingcoach."DriverProgressNotes" SET played_at = now()
     WHERE id = (SELECT id FROM racingcoach."DriverProgressNotes"
                 WHERE user_id = $1 AND played_at IS NULL AND ended_at > now() - interval '14 days'
                 ORDER BY ended_at DESC, id DESC LIMIT 1)
       AND played_at IS NULL
     RETURNING id, track, car, note, practice`,
    [userId]
  );
  if (!row) return null;
  // Older notes still waiting are about sessions the driver has moved on from
  await query(`UPDATE racingcoach."DriverProgressNotes" SET played_at = now() WHERE user_id = $1 AND played_at IS NULL`, [userId]);
  const practice = sameCombo(row.track, row.car) ? row.practice : [];
  return { lines: spokenNote(row.note, practice, (text) => practiceSentences(text, language)), practice };
}
