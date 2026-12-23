// Visual Coaching's entitlements and cost controls on the server (docs/visual-coaching.md, Phase 7): the settings in
// "SiteSettings" key visual_coaching, cached 30 s per server, and this month's usage, counted from the rows Visual
// Coaching already writes ("VisualLessons", "VisualLessonNarration", "AiUsage"), so nothing new is stored. The rules
// themselves are in entitlementRules.ts.

import { query } from '../db';
import { aiCostUsd } from '../spendRules';
import { ensureUserSchema } from '../users';
import {
  entitlementFor,
  monthWindow,
  parseVisualCoachingSettings,
  refusalFor,
  settingsProblems,
  VC_AI_FEATURES,
  type LevelEntitlement,
  type Refusal,
  type Usage,
  type VisualCoachingSettings,
} from './entitlementRules.ts';

export const SETTINGS_KEY = 'visual_coaching';
const CACHE_MS = 30_000;
// One cache per server process, kept on globalThis: Next.js builds pages and route handlers into separate bundles,
// each with its own copy of this module, and an Admin's save must reach the pages at once, not 30 s later
type Cache = { at: number; value: VisualCoachingSettings } | null;
const shared = globalThis as typeof globalThis & { __visualCoachingSettings?: Cache };

export async function readVisualCoachingSettings(): Promise<VisualCoachingSettings> {
  const cache = shared.__visualCoachingSettings;
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  await ensureUserSchema();
  const [row] = await query<{ value: string }>('SELECT value FROM racingcoach."SiteSettings" WHERE key = $1', [SETTINGS_KEY]);
  let value: VisualCoachingSettings;
  try {
    value = parseVisualCoachingSettings(row ? JSON.parse(row.value) : null);
  } catch {
    value = parseVisualCoachingSettings(null);
  }
  shared.__visualCoachingSettings = { at: Date.now(), value };
  return value;
}

export async function saveVisualCoachingSettings(raw: unknown, actorId: number): Promise<{ problems: string[]; value: VisualCoachingSettings | null }> {
  const problems = settingsProblems(raw);
  if (problems.length) return { problems, value: null };
  const value = parseVisualCoachingSettings(raw);
  await ensureUserSchema();
  await query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [SETTINGS_KEY, JSON.stringify(value), actorId]
  );
  shared.__visualCoachingSettings = { at: Date.now(), value };
  return { problems: [], value };
}

type Person = { id: number; role: string; membershipLevel: string };

// The user's entitlement; a failure reading the settings gives the defaults (Gold and Admins), logged
export async function visualCoachingEntitlement(user: Person): Promise<{ entitlement: LevelEntitlement; settings: VisualCoachingSettings }> {
  let settings: VisualCoachingSettings;
  try {
    settings = await readVisualCoachingSettings();
  } catch (error) {
    console.error('Visual Coaching settings read failed; using the defaults:', error instanceof Error ? error.message : error);
    settings = parseVisualCoachingSettings(null);
  }
  return { entitlement: entitlementFor(user, settings), settings };
}

// Whether the user may open Visual Coaching at all (the nav link, the page, its routes, the dashboard card, Live Radio)
export async function canUseVisualCoachingNow(user: Person | null): Promise<boolean> {
  if (!user) return false;
  return (await visualCoachingEntitlement(user)).entitlement.access;
}

// This month's usage (UTC calendar month): the user's and the whole site's
export async function readMonthUsage(userId: number | null, now = new Date()): Promise<Usage> {
  const { start } = monthWindow(now);
  await ensureUserSchema();
  const [lessons, narration, ai] = await Promise.all([
    query<{ mine: string; all: string }>(
      `SELECT count(*) FILTER (WHERE user_id = $2) AS mine, count(*) AS all
       FROM racingcoach."VisualLessons" WHERE created_at >= $1 AND status <> 'failed'`,
      [start, userId]
    ).catch(() => [{ mine: '0', all: '0' }]),
    query<{ mine: string; chars: string }>(
      `SELECT count(*) FILTER (WHERE user_id = $2) AS mine, COALESCE(sum(characters), 0) AS chars
       FROM racingcoach."VisualLessonNarration" WHERE created_at >= $1`,
      [start, userId]
    ).catch(() => [{ mine: '0', chars: '0' }]),
    query<{ model: string | null; input: string; cached: string; output: string }>(
      `SELECT model, COALESCE(sum(input_tokens), 0) AS input, COALESCE(sum(cached_input_tokens), 0) AS cached, COALESCE(sum(output_tokens), 0) AS output
       FROM racingcoach."AiUsage" WHERE occurred_at >= $1 AND feature = ANY($2::text[]) GROUP BY model`,
      [start, [...VC_AI_FEATURES]]
    ),
  ]);
  return {
    userAiLessons: Number(lessons[0]?.mine ?? 0),
    siteAiLessons: Number(lessons[0]?.all ?? 0),
    userNarrationClips: Number(narration[0]?.mine ?? 0),
    siteNarrationCharacters: Number(narration[0]?.chars ?? 0),
    aiCostUsd: aiCostUsd(ai.map((r) => ({ model: r.model, inputTokens: Number(r.input), cachedInputTokens: Number(r.cached), outputTokens: Number(r.output) }))),
  };
}

// Whether the user may use one of the parts that cost the site (an AI lesson, narration, the Coach) right now; null
// when they may. A failure counting usage refuses (like aiRateLimit, never an uncounted call), except for Admins
export async function visualCoachingRefusal(
  kind: 'aiLesson' | 'narration' | 'coach',
  user: Person,
  entitlement: LevelEntitlement,
  settings: VisualCoachingSettings
): Promise<Refusal | null> {
  const admin = user.role === 'Admin';
  const first = refusalFor(kind, entitlement, settings, { userAiLessons: 0, userNarrationClips: 0, siteAiLessons: 0, siteNarrationCharacters: 0, aiCostUsd: 0 }, admin);
  if (first || admin) return first;
  try {
    return refusalFor(kind, entitlement, settings, await readMonthUsage(user.id), admin);
  } catch (error) {
    console.error(`Visual Coaching usage check failed for ${kind}; refusing:`, error instanceof Error ? error.message : error);
    return 'siteLimit';
  }
}

// How many lessons the user has bookmarked now
export async function savedCount(userId: number): Promise<number> {
  const [row] = await query<{ n: string }>(`SELECT count(*) AS n FROM racingcoach."VisualLessonProgress" WHERE user_id = $1 AND saved`, [userId]);
  return Number(row?.n ?? 0);
}
