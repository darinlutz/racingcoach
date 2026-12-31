// The Admin page's Rate Limiting settings: how many AI calls each membership level (and visitors who aren't
// signed in, counted by IP address) may make in a period, the options its boxes offer, and their defaults. No
// imports with server code, so the section's client components can use it; src/lib/rateLimits.ts stores the
// settings in racingcoach."SiteSettings" (key rate_limits) and enforces them.

// Every AI call a user can make: the AI features (src/lib/aiModelList.ts) except the collector log review, which
// the site runs for itself, plus the coach voice (OpenAI text to speech) and Racecar Analysis (the Python RAG script)
export const RATE_LIMITED_FEATURES = [
  'debriefCoach',
  'lapSummary',
  'multiLapSummary',
  'stintSummary',
  'raceTrends',
  'raceCoaching',
  'inCarCoachPlan',
  'inCarCoachCallouts',
  'speech',
  // The Account page's Listen and Preview buttons: one sample of a voice, counted against the level's limit, not the
  // live broadcast limit, so a member who can't use the live features can still hear the voices offered to them
  'voiceSample',
  // Debrief Coach's and Lap Compare's read-aloud buttons: the answer spoken in the coach voice, one unit per part of
  // up to READ_ALOUD_CHUNK_CHARS characters (src/app/api/read-aloud/route.ts)
  'readAloud',
  'racecarAnalysis',
  'raceAnnouncer',
  'driverRadio',
  'raceEngineer',
  'setupEngineer',
  'raceStrategist',
  // RacingCoach Live Radio: one connection to the ElevenLabs Race Engineer agent (POST /api/voice/conversation-token);
  // its minutes are limited apart, by the Live Radio settings (src/lib/liveRadio/settings.ts)
  'liveRadio',
  // Visual Coaching's Visual Lesson Generator: one lesson written by the AI (src/lib/visualCoaching/generatedLessons.ts)
  'visualLessonGenerator',
  // Visual Coaching's narrated lessons: one narration clip spoken in the coach voice (made once, then reused;
  // src/lib/visualCoaching/narrationStore.ts)
  'visualLessonNarration',
  'visualCoachingCoach',
  'aiAvatar',
  // AI Race Director: the commentary of up to 8 scenes, or one line again, written by the AI, and each line spoken once
  // and kept (src/lib/raceDirector/commentaryStore.ts)
  'raceDirectorCommentary',
  'raceDirectorVoice',
  // One incident's assessment, written when asked and kept (src/lib/raceDirector/reviewStore.ts)
  'raceDirectorReview',
] as const;

export type RateLimitedFeature = (typeof RATE_LIMITED_FEATURES)[number];

export const isRateLimitedFeature = (value: unknown): value is RateLimitedFeature =>
  (RATE_LIMITED_FEATURES as readonly string[]).includes(value as string);

// Live broadcast calls: the Race Announcers (one call per event the Commentary Director picks, every few seconds in a
// race), text to speech and Driver Radio's speech to text. There can be hundreds in a race, so they count against
// their own limit (RateLimitSettings.live) rather than the level's limit, and not against the per-minute burst limit
export const LIVE_FEATURES = ['raceAnnouncer', 'speech', 'driverRadio'] as const satisfies readonly RateLimitedFeature[];
export type LiveFeature = (typeof LIVE_FEATURES)[number];

export const isLiveFeature = (feature: string): feature is LiveFeature => (LIVE_FEATURES as readonly string[]).includes(feature);

// The site's own AI calls, made for no user, logged in AiUsage (tier SITE_TIER) but never counted against anyone
// localAiTest is the Admin page's Local AI Test Console (src/lib/localAi/testConsole.ts), aiLabPlayground the AI Lab
// playground's cloud models (src/lib/aiLab/playground.ts)
// memoryProcessing is the Memory Service's frontier fallback (src/lib/memory/intelligence.ts), only when its policy allows it
// broadcastLab is Admin > Broadcast Intelligence's Testing Lab (src/lib/broadcastIntel/lab.ts), reporterLab its Trackside
// Reporter tab's scenarios and vocabulary generation (src/lib/reporter/lab.ts)
export const SITE_AI_FEATURES = ['collectorLogReview', 'collectorDigest', 'broadcastDirector', 'localAiTest', 'aiLabPlayground', 'memoryProcessing', 'broadcastLab', 'reporterLab', 'driverRating', 'circuitLoopReview', 'agentStudio'] as const;
export type SiteAiFeature = (typeof SITE_AI_FEATURES)[number];
export const SITE_TIER = 'Site';

// The membership levels plus visitors who aren't signed in, whose calls are counted by IP address
export const LIMIT_TIERS = ['Anonymous', 'Bronze', 'Silver', 'Gold'] as const;
export type LimitTier = (typeof LIMIT_TIERS)[number];

export const PERIODS = ['hour', 'day', 'week', 'month'] as const;
export type Period = (typeof PERIODS)[number];

// How long each period is for a rolling window (a month is 30 days)
export const PERIOD_SECONDS: Record<Period, number> = {
  hour: 3600,
  day: 86400,
  week: 7 * 86400,
  month: 30 * 86400,
};

// Rolling: the last hour/day/week/30 days. Calendar: since the start of the current hour, day, week (Monday)
// or month, in UTC, so everyone's count resets at the same moment
export const RESET_STYLES = ['rolling', 'calendar'] as const;
export type ResetStyle = (typeof RESET_STYLES)[number];

// Roles that are never limited: none, Admins, or Admins and Coaches
export const EXEMPT_ROLES = ['none', 'admins', 'staff'] as const;
export type ExemptRoles = (typeof EXEMPT_ROLES)[number];

// When the current window began: the last hour/day/week/30 days, or since the start of this hour, day, week
// (Monday) or month in UTC
export function windowStart(period: Period, style: ResetStyle, now = new Date()): Date {
  if (style === 'rolling') return new Date(now.getTime() - PERIOD_SECONDS[period] * 1000);
  const d = new Date(now);
  if (period === 'hour') d.setUTCMinutes(0, 0, 0);
  else {
    d.setUTCHours(0, 0, 0, 0);
    if (period === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    if (period === 'month') d.setUTCDate(1);
  }
  return d;
}

export function calendarWindowEnd(period: Period, start: Date): Date {
  const d = new Date(start);
  if (period === 'hour') d.setUTCHours(d.getUTCHours() + 1);
  else if (period === 'day') d.setUTCDate(d.getUTCDate() + 1);
  else if (period === 'week') d.setUTCDate(d.getUTCDate() + 7);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d;
}

// A limit in weighted calls per period: null is unlimited, 0 is no AI at all
export type LimitRule = { limit: number | null; period: Period };

export type RateLimitSettings = {
  // Off: every call is still logged (and shows in the usage report), but nothing is limited
  enabled: boolean;
  resetStyle: ResetStyle;
  exemptRoles: ExemptRoles;
  tiers: Record<LimitTier, LimitRule>;
  // At most this many AI calls in any minute, against scripts and repeated clicks; null is off
  burst: Record<LimitTier, number | null>;
  // A cap on everyone at one IP address together, signed in or not (several accounts on one network)
  ip: LimitRule;
  // What one call of each feature counts against the limit: an agent like Debrief Coach makes several model
  // calls, so it can count more. 0 means the feature isn't limited (its calls are still logged). The live
  // features' entries aren't used: theirs are live.weights
  weights: Record<RateLimitedFeature, number>;
  // The live broadcast limit (LIVE_FEATURES), apart from the level's: each level's limit and what each live call
  // counts. A Race Announcer call counts its weight once per line it asks for (one per announcer turned on, up to 3)
  live: {
    tiers: Record<LimitTier, LimitRule>;
    weights: Record<LiveFeature, number>;
  };
};

// The boxes' choices. Limits and bursts are in weighted calls; null is Unlimited (or Off for a burst)
export const LIMIT_OPTIONS: (number | null)[] = [
  0, 1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 300, 500, 1000, 2000, 3000, 5000, 10000, null,
];
export const BURST_OPTIONS: (number | null)[] = [null, 1, 2, 3, 5, 10, 20, 30];
export const WEIGHT_OPTIONS = [0, 1, 2, 3, 5, 10];

// How long an override lasts; null is until it's removed
export const OVERRIDE_DURATIONS = [3600, 86400, 7 * 86400, 30 * 86400, 90 * 86400, null] as const;
export type OverrideDuration = (typeof OVERRIDE_DURATIONS)[number];

// An override for one user or one IP address: blocked from AI, unlimited, or a limit of its own in place of
// their membership level's (for an IP address, in place of the IP cap and the Anonymous limit)
export const OVERRIDE_MODES = ['custom', 'unlimited', 'blocked'] as const;
export type OverrideMode = (typeof OVERRIDE_MODES)[number];

export type RateLimitOverride = {
  id: number;
  kind: 'user' | 'ip';
  userId: number | null;
  userName: string | null;
  emailAddress: string | null;
  ipAddress: string | null;
  mode: OverrideMode;
  limit: number | null;
  period: Period;
  note: string;
  expiresAt: string | null;
  createdAt: string;
  createdBy: string | null;
};

// The usage report's time ranges
export const USAGE_RANGES = ['hour', 'day', 'week', 'month', 'all'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

// On by default; a site that already saved its settings keeps its own switch (parseRateLimitSettings)
export const DEFAULT_RATE_LIMITS: RateLimitSettings = {
  enabled: true,
  resetStyle: 'rolling',
  exemptRoles: 'admins',
  tiers: {
    Anonymous: { limit: 3, period: 'day' },
    Bronze: { limit: 10, period: 'day' },
    Silver: { limit: 50, period: 'day' },
    Gold: { limit: 200, period: 'day' },
  },
  burst: { Anonymous: 2, Bronze: 3, Silver: 5, Gold: 10 },
  ip: { limit: null, period: 'day' },
  weights: {
    debriefCoach: 3,
    lapSummary: 1,
    multiLapSummary: 1,
    stintSummary: 1,
    raceTrends: 3,
    raceCoaching: 1,
    // One per track change; its plans are cached, so it's rarely made, but each new one is a model call
    inCarCoachPlan: 1,
    inCarCoachCallouts: 1,
    racecarAnalysis: 1,
    // A voice sample on the Account page (text to speech of a fixed sentence)
    voiceSample: 1,
    // A read-aloud answer, per part of up to 1200 characters
    readAloud: 1,
    // The live features count against the live limit, by live.weights; these aren't used
    speech: 0,
    raceAnnouncer: 0,
    driverRadio: 0,
    // Driver Radio's Race Engineer: an answer to what the driver says over the radio, counted like an In-Car AI
    // Coach callout
    raceEngineer: 1,
    // Driver Radio's Setup Engineer: setup advice the Race Engineer hands over to it
    setupEngineer: 1,
    // Driver Radio's Race Strategist: pit strategy and fuel the Race Engineer hands over to it
    raceStrategist: 1,
    // A Live Radio connection (its conversation minutes have their own monthly allowance)
    liveRadio: 1,
    // A Visual Coaching lesson written by the AI (up to two model calls)
    visualLessonGenerator: 2,
    // A narration clip of a Visual Coaching lesson (one segment, up to 400 characters, spoken once and reused)
    visualLessonNarration: 1,
    visualCoachingCoach: 1,
    // An AI Coach avatar session (docs/ai-avatars.md); its time is limited by its own settings
    aiAvatar: 1,
    // Up to 8 scenes' commentary (up to two model calls), and one spoken line
    raceDirectorCommentary: 1,
    raceDirectorVoice: 1,
    raceDirectorReview: 1,
  },
  // Bronze only has the collector's spoken debrief and messages and other drivers' radio (the Listen buttons are
  // voiceSample, against the level's limit); the
  // Race Announcers, Hold to Talk and Driver Radio are Silver and above (canUseVoiceAi). An hour's race with both
  // announcers in Full Broadcast can be several hundred lines
  live: {
    tiers: {
      Anonymous: { limit: 0, period: 'day' },
      Bronze: { limit: 30, period: 'day' },
      Silver: { limit: 500, period: 'day' },
      Gold: { limit: 2000, period: 'day' },
    },
    weights: { raceAnnouncer: 1, speech: 1, driverRadio: 1 },
  },
};

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T => values.includes(value as T);

function parseLimit(value: unknown, fallback: number | null): number | null {
  if (value === null) return null;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000 ? value : fallback;
}

function parseRule(value: unknown, fallback: LimitRule): LimitRule {
  const v = (value ?? {}) as Partial<LimitRule>;
  return {
    limit: 'limit' in v ? parseLimit(v.limit, fallback.limit) : fallback.limit,
    period: isOneOf(PERIODS, v.period) ? v.period : fallback.period,
  };
}

// Settings from stored or posted JSON; anything missing or invalid keeps its default (or `base`'s), so settings
// saved before a new option was added still load
export function parseRateLimitSettings(value: unknown, base: RateLimitSettings = DEFAULT_RATE_LIMITS): RateLimitSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const tiers = (v.tiers ?? {}) as Record<string, unknown>;
  const burst = (v.burst ?? {}) as Record<string, unknown>;
  const weights = (v.weights ?? {}) as Record<string, unknown>;
  const live = (v.live ?? {}) as Record<string, unknown>;
  const liveTiers = (live.tiers ?? {}) as Record<string, unknown>;
  const liveWeights = (live.weights ?? {}) as Record<string, unknown>;
  const parseWeight = (w: unknown, fallback: number) => (typeof w === 'number' && Number.isInteger(w) && w >= 0 && w <= 100 ? w : fallback);
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : base.enabled,
    resetStyle: isOneOf(RESET_STYLES, v.resetStyle) ? v.resetStyle : base.resetStyle,
    exemptRoles: isOneOf(EXEMPT_ROLES, v.exemptRoles) ? v.exemptRoles : base.exemptRoles,
    tiers: Object.fromEntries(LIMIT_TIERS.map((tier) => [tier, parseRule(tiers[tier], base.tiers[tier])])) as Record<LimitTier, LimitRule>,
    burst: Object.fromEntries(
      LIMIT_TIERS.map((tier) => [tier, tier in burst ? parseLimit(burst[tier], base.burst[tier]) : base.burst[tier]])
    ) as Record<LimitTier, number | null>,
    ip: parseRule(v.ip, base.ip),
    weights: Object.fromEntries(
      RATE_LIMITED_FEATURES.map((feature) => [feature, parseWeight(weights[feature], base.weights[feature])])
    ) as Record<RateLimitedFeature, number>,
    // Settings saved before the live limit existed get its defaults, not their old live feature weights (0)
    live: {
      tiers: Object.fromEntries(
        LIMIT_TIERS.map((tier) => [tier, parseRule(liveTiers[tier], base.live.tiers[tier])])
      ) as Record<LimitTier, LimitRule>,
      weights: Object.fromEntries(
        LIVE_FEATURES.map((feature) => [feature, parseWeight(liveWeights[feature], base.live.weights[feature])])
      ) as Record<LiveFeature, number>,
    },
  };
}

// What the 429 answer of a limited AI call carries besides its message (src/components/RateLimitDialog.tsx)
export type RateLimitInfo = {
  // liveLimit: the live broadcast limit, which the pages show as a note rather than the dialog
  reason: 'limit' | 'burst' | 'ipLimit' | 'blocked' | 'liveLimit';
  level: LimitTier;
  // The next membership level up, when upgrading would raise the limit and the Pricing page is shown
  upgradeTo: 'Silver' | 'Gold' | null;
  // A visitor who isn't signed in gets more by creating a free account
  signUp: boolean;
  retryAfterSeconds: number | null;
};
