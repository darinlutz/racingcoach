// Visual Coaching's entitlements, limits and cost controls (docs/visual-coaching.md, Phase 7). Pure: no I/O, so the
// tests, the routes and the Admin page share one reading of the settings. The settings are one JSON value in
// "SiteSettings" (key visual_coaching, entitlements.ts); a missing or broken field falls back to its default, never to
// more access than the default gives.
//
// Membership levels never change a price here: they only say what each level gets. Admins always get everything,
// unlimited, so the Admin page can always be used to put things right.

import { TEMPLATE_IDS, type LessonTemplate } from './lessonSchema.ts';

export const VC_LEVELS = ['Bronze', 'Silver', 'Gold'] as const;
export type VcLevel = (typeof VC_LEVELS)[number];

// What one membership level gets. A null limit is unlimited (the member's AI rate limits still apply)
export type LevelEntitlement = {
  access: boolean; // the page, the lessons built by rules, progress and practice
  aiLessons: boolean; // the AI Lessons tab (Visual Lesson Generator)
  aiLessonsPerMonth: number | null;
  narration: boolean; // narration in the driver's coach voice
  narrationClipsPerMonth: number | null;
  coach: boolean; // asking the Coach, typed, spoken or over Live Radio
  savedLessons: number | null; // bookmarks kept at once
};

export type VisualCoachingSettings = {
  levels: Record<VcLevel, LevelEntitlement>;
  templates: Record<LessonTemplate, boolean>; // false: the template's lessons aren't offered or built
  // Site-wide caps for each calendar month (UTC); null is none
  siteAiLessonsPerMonth: number | null;
  siteNarrationCharactersPerMonth: number | null;
  // The AI cost of Visual Coaching's AI features this month (AiUsage tokens at AI_MODEL_PRICES) past which AI Lessons
  // and the Coach pause for everyone but Admins; null is none
  monthlyAiCostLimitUsd: number | null;
  // What the narration provider charges per 1000 characters, for the Overview's estimate only; null is not priced
  narrationPricePer1000Chars: number | null;
};

const NONE: LevelEntitlement = {
  access: false,
  aiLessons: false,
  aiLessonsPerMonth: 0,
  narration: false,
  narrationClipsPerMonth: 0,
  coach: false,
  savedLessons: 0,
};

// The owner's decision of 2026-12-22: Visual Coaching for Gold members (and Admins). The monthly limits are cost
// controls on top of the AI rate limits, set generously so an ordinary month never meets them
export const DEFAULT_SETTINGS: VisualCoachingSettings = {
  levels: {
    Bronze: NONE,
    Silver: NONE,
    Gold: {
      access: true,
      aiLessons: true,
      aiLessonsPerMonth: 60,
      narration: true,
      narrationClipsPerMonth: 1500,
      coach: true,
      savedLessons: 500,
    },
  },
  templates: Object.fromEntries(TEMPLATE_IDS.map((t) => [t, true])) as Record<LessonTemplate, boolean>,
  siteAiLessonsPerMonth: null,
  siteNarrationCharactersPerMonth: null,
  monthlyAiCostLimitUsd: null,
  narrationPricePer1000Chars: null,
};

export const ADMIN_ENTITLEMENT: LevelEntitlement = {
  access: true,
  aiLessons: true,
  aiLessonsPerMonth: null,
  narration: true,
  narrationClipsPerMonth: null,
  coach: true,
  savedLessons: null,
};

// Upper bounds a typed value may reach (a slip of the keyboard, not a policy)
const MAX_COUNT = 1_000_000;
const MAX_USD = 1_000_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_COUNT;
const isUsd = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_USD;

function limitOr(v: unknown, fallback: number | null, check: (v: unknown) => boolean): number | null {
  if (v === null) return null;
  return check(v) ? (v as number) : fallback;
}

function parseLevel(raw: unknown, fallback: LevelEntitlement): LevelEntitlement {
  if (!isObject(raw)) return fallback;
  const bool = (k: keyof LevelEntitlement) => (typeof raw[k] === 'boolean' ? (raw[k] as boolean) : (fallback[k] as boolean));
  const count = (k: keyof LevelEntitlement) => limitOr(raw[k], fallback[k] as number | null, isCount);
  const access = bool('access');
  // Nothing without access; AI Lessons, narration and the Coach are parts of the page
  return {
    access,
    aiLessons: access && bool('aiLessons'),
    aiLessonsPerMonth: count('aiLessonsPerMonth'),
    narration: access && bool('narration'),
    narrationClipsPerMonth: count('narrationClipsPerMonth'),
    coach: access && bool('coach'),
    savedLessons: count('savedLessons'),
  };
}

// Any stored value read as settings; whatever is missing or broken takes its default
export function parseVisualCoachingSettings(raw: unknown): VisualCoachingSettings {
  const d = DEFAULT_SETTINGS;
  if (!isObject(raw)) return d;
  const levels = isObject(raw.levels) ? raw.levels : {};
  const templates = isObject(raw.templates) ? raw.templates : {};
  return {
    levels: Object.fromEntries(VC_LEVELS.map((l) => [l, parseLevel(levels[l], d.levels[l])])) as Record<VcLevel, LevelEntitlement>,
    templates: Object.fromEntries(
      TEMPLATE_IDS.map((t) => [t, typeof templates[t] === 'boolean' ? templates[t] : d.templates[t]])
    ) as Record<LessonTemplate, boolean>,
    siteAiLessonsPerMonth: limitOr(raw.siteAiLessonsPerMonth, d.siteAiLessonsPerMonth, isCount),
    siteNarrationCharactersPerMonth: limitOr(raw.siteNarrationCharactersPerMonth, d.siteNarrationCharactersPerMonth, isCount),
    monthlyAiCostLimitUsd: limitOr(raw.monthlyAiCostLimitUsd, d.monthlyAiCostLimitUsd, isUsd),
    narrationPricePer1000Chars: limitOr(raw.narrationPricePer1000Chars, d.narrationPricePer1000Chars, isUsd),
  };
}

// What's wrong with settings an Admin is saving (each a field path); empty when they can be saved as they are
export function settingsProblems(raw: unknown): string[] {
  if (!isObject(raw)) return ['settings'];
  const problems: string[] = [];
  const levels = raw.levels;
  if (!isObject(levels)) problems.push('levels');
  else
    for (const l of VC_LEVELS) {
      const e = levels[l];
      if (!isObject(e)) {
        problems.push(`levels.${l}`);
        continue;
      }
      for (const k of ['access', 'aiLessons', 'narration', 'coach'] as const) if (typeof e[k] !== 'boolean') problems.push(`levels.${l}.${k}`);
      for (const k of ['aiLessonsPerMonth', 'narrationClipsPerMonth', 'savedLessons'] as const)
        if (e[k] !== null && !isCount(e[k])) problems.push(`levels.${l}.${k}`);
    }
  const templates = raw.templates;
  if (!isObject(templates)) problems.push('templates');
  else for (const t of TEMPLATE_IDS) if (typeof templates[t] !== 'boolean') problems.push(`templates.${t}`);
  if (isObject(templates) && TEMPLATE_IDS.every((t) => templates[t] === false)) problems.push('templates.none');
  for (const k of ['siteAiLessonsPerMonth', 'siteNarrationCharactersPerMonth'] as const) if (raw[k] !== null && !isCount(raw[k])) problems.push(k);
  for (const k of ['monthlyAiCostLimitUsd', 'narrationPricePer1000Chars'] as const) if (raw[k] !== null && !isUsd(raw[k])) problems.push(k);
  return problems;
}

// What a user gets: an Admin everything, unlimited; anyone else their membership level's (an unknown level nothing)
export function entitlementFor(user: { role: string; membershipLevel: string }, settings: VisualCoachingSettings): LevelEntitlement {
  if (user.role === 'Admin') return ADMIN_ENTITLEMENT;
  return (VC_LEVELS as readonly string[]).includes(user.membershipLevel) ? settings.levels[user.membershipLevel as VcLevel] : NONE;
}

export const enabledTemplates = (settings: VisualCoachingSettings): LessonTemplate[] => TEMPLATE_IDS.filter((t) => settings.templates[t]);

// The calendar month (UTC) a moment is in, as its first instant, and the next month's
export function monthWindow(now: Date): { start: Date; end: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}

// Why a use is refused, or null when it may go ahead. The order is the order a driver can do something about it:
// not in their membership, their own month's allowance, then the site's caps
export type Refusal = 'notIncluded' | 'monthlyLimit' | 'siteLimit' | 'costLimit';

export type Usage = {
  userAiLessons: number; // the user's AI lessons asked for this month (failed ones not counted)
  userNarrationClips: number; // narration clips made for the user this month (reused clips not counted)
  siteAiLessons: number;
  siteNarrationCharacters: number;
  aiCostUsd: number; // Visual Coaching's AI features this month
};

export function refusalFor(
  kind: 'aiLesson' | 'narration' | 'coach',
  entitlement: LevelEntitlement,
  settings: VisualCoachingSettings,
  usage: Usage,
  admin: boolean
): Refusal | null {
  if (!entitlement.access) return 'notIncluded';
  if (kind === 'aiLesson' && !entitlement.aiLessons) return 'notIncluded';
  if (kind === 'narration' && !entitlement.narration) return 'notIncluded';
  if (kind === 'coach' && !entitlement.coach) return 'notIncluded';
  // Admins are never limited, so they can always check what drivers see
  if (admin) return null;
  if (kind === 'aiLesson' && entitlement.aiLessonsPerMonth !== null && usage.userAiLessons >= entitlement.aiLessonsPerMonth) return 'monthlyLimit';
  if (kind === 'narration' && entitlement.narrationClipsPerMonth !== null && usage.userNarrationClips >= entitlement.narrationClipsPerMonth) return 'monthlyLimit';
  if (kind === 'aiLesson' && settings.siteAiLessonsPerMonth !== null && usage.siteAiLessons >= settings.siteAiLessonsPerMonth) return 'siteLimit';
  if (kind === 'narration' && settings.siteNarrationCharactersPerMonth !== null && usage.siteNarrationCharacters >= settings.siteNarrationCharactersPerMonth) return 'siteLimit';
  if ((kind === 'aiLesson' || kind === 'coach') && settings.monthlyAiCostLimitUsd !== null && usage.aiCostUsd >= settings.monthlyAiCostLimitUsd) return 'costLimit';
  return null;
}

// Whether one more bookmark may be kept
export const canSaveAnother = (entitlement: LevelEntitlement, saved: number, admin: boolean) =>
  admin || entitlement.savedLessons === null || saved < entitlement.savedLessons;

// The narration's estimated cost, or null when no price is set
export const narrationCostUsd = (characters: number, settings: VisualCoachingSettings) =>
  settings.narrationPricePer1000Chars === null ? null : (characters / 1000) * settings.narrationPricePer1000Chars;

// The AI features whose tokens count as Visual Coaching's cost (AiUsage.feature)
export const VC_AI_FEATURES = ['visualLessonGenerator', 'visualCoachingCoach'] as const;
