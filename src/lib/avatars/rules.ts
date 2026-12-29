// AI avatars' settings, costs and limits (docs/ai-avatars.md). Pure, no imports, so the Admin page, the browser, the
// routes and Node's tests share one reading of them. Saved whole in racingcoach."SiteSettings" (key ai_avatars,
// store.ts); anything missing or invalid takes its default.

// Every character RacingCoach can animate. A new one goes here, in characters.ts (its environment variable, voice role
// and permission) and in the dictionaries' avatars.characters
export const AVATAR_CHARACTERS = ['raceCoach'] as const;
export type AvatarCharacter = (typeof AVATAR_CHARACTERS)[number];
export const isAvatarCharacter = (value: unknown): value is AvatarCharacter => (AVATAR_CHARACTERS as readonly unknown[]).includes(value);

export const AVATAR_TIERS = ['Bronze', 'Silver', 'Gold'] as const;
export type AvatarTier = (typeof AVATAR_TIERS)[number];

export type AvatarSettings = {
  // The Runway provider as a whole
  enabled: boolean;
  characters: Record<AvatarCharacter, boolean>;
  // Whether the avatar is on for a driver who never touched their own Enable Visual AI Coach switch
  defaultOn: boolean;
  // Which membership levels get avatars; Admins always do. A character's own feature rules apply as well
  tiers: Record<AvatarTier, boolean>;
  // Sessions running at once, for the whole site. Runway has its own limit per account tier
  maxConcurrent: number;
  maxSessionMinutes: number;
  // No conversation for this long ends the avatar (the voice conversation goes on)
  idleSeconds: number;
  // Estimated US dollars per UTC day and calendar month; null is no limit
  dailyLimitUsd: number | null;
  monthlyLimitUsd: number | null;
  // Runway's price for gwm1_avatars, from docs.dev.runwayml.com/guides/pricing: an Admin edits it when Runway changes it
  price: { startCredits: number; intervalCredits: number; intervalSeconds: number; usdPerCredit: number };
};

export const DEFAULT_AVATAR_SETTINGS: AvatarSettings = {
  enabled: true,
  characters: { raceCoach: true },
  defaultOn: true,
  tiers: { Bronze: false, Silver: true, Gold: true },
  maxConcurrent: 3,
  maxSessionMinutes: 10,
  idleSeconds: 90,
  dailyLimitUsd: 10,
  monthlyLimitUsd: 100,
  price: { startCredits: 2, intervalCredits: 2, intervalSeconds: 6, usdPerCredit: 0.01 },
};

// Runway takes 10 to 1800 seconds
export const AVATAR_LIMITS = {
  maxConcurrent: { min: 1, max: 100, whole: true },
  maxSessionMinutes: { min: 1, max: 30, whole: true },
  idleSeconds: { min: 30, max: 600, whole: true },
  usd: { min: 0, max: 100_000, whole: false },
  startCredits: { min: 0, max: 1000, whole: false },
  intervalCredits: { min: 0, max: 1000, whole: false },
  intervalSeconds: { min: 1, max: 3600, whole: true },
  usdPerCredit: { min: 0, max: 10, whole: false },
} as const;

// The shortest avatar worth starting: less budget than this left refuses it
export const MIN_SESSION_SECONDS = 60;
export const HEARTBEAT_SECONDS = 15;
// A browser quiet for this long has gone; the sweep ends its session at Runway
export const STALE_SECONDS = 50;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
type Range = { min: number; max: number; whole: boolean };
const inRange = (v: unknown, r: Range): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= r.min && v <= r.max && (!r.whole || Number.isInteger(v));

export function parseAvatarSettings(value: unknown): AvatarSettings {
  const raw = isObject(value) ? value : {};
  const d = DEFAULT_AVATAR_SETTINGS;
  const characters = isObject(raw.characters) ? raw.characters : {};
  const tiers = isObject(raw.tiers) ? raw.tiers : {};
  const price = isObject(raw.price) ? raw.price : {};
  const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  const num = (v: unknown, fallback: number, r: Range) => (inRange(v, r) ? v : fallback);
  const usd = (v: unknown, fallback: number | null) => (v === null ? null : inRange(v, AVATAR_LIMITS.usd) ? v : fallback);
  return {
    enabled: bool(raw.enabled, d.enabled),
    characters: Object.fromEntries(AVATAR_CHARACTERS.map((c) => [c, bool(characters[c], d.characters[c])])) as Record<AvatarCharacter, boolean>,
    defaultOn: bool(raw.defaultOn, d.defaultOn),
    tiers: Object.fromEntries(AVATAR_TIERS.map((t) => [t, bool(tiers[t], d.tiers[t])])) as Record<AvatarTier, boolean>,
    maxConcurrent: num(raw.maxConcurrent, d.maxConcurrent, AVATAR_LIMITS.maxConcurrent),
    maxSessionMinutes: num(raw.maxSessionMinutes, d.maxSessionMinutes, AVATAR_LIMITS.maxSessionMinutes),
    idleSeconds: num(raw.idleSeconds, d.idleSeconds, AVATAR_LIMITS.idleSeconds),
    dailyLimitUsd: usd(raw.dailyLimitUsd, d.dailyLimitUsd),
    monthlyLimitUsd: usd(raw.monthlyLimitUsd, d.monthlyLimitUsd),
    price: {
      startCredits: num(price.startCredits, d.price.startCredits, AVATAR_LIMITS.startCredits),
      intervalCredits: num(price.intervalCredits, d.price.intervalCredits, AVATAR_LIMITS.intervalCredits),
      intervalSeconds: num(price.intervalSeconds, d.price.intervalSeconds, AVATAR_LIMITS.intervalSeconds),
      usdPerCredit: num(price.usdPerCredit, d.price.usdPerCredit, AVATAR_LIMITS.usdPerCredit),
    },
  };
}

// The fields an Admin typed that can't be saved as they are, so a slip isn't silently replaced by a default
export function avatarSettingsProblems(value: unknown): string[] {
  if (!isObject(value)) return ['settings'];
  const problems: string[] = [];
  for (const k of ['enabled', 'defaultOn'] as const) if (typeof value[k] !== 'boolean') problems.push(k);
  for (const k of ['maxConcurrent', 'maxSessionMinutes', 'idleSeconds'] as const) if (!inRange(value[k], AVATAR_LIMITS[k])) problems.push(k);
  for (const k of ['dailyLimitUsd', 'monthlyLimitUsd'] as const) if (value[k] !== null && !inRange(value[k], AVATAR_LIMITS.usd)) problems.push(k);
  const characters = isObject(value.characters) ? value.characters : {};
  for (const c of AVATAR_CHARACTERS) if (typeof characters[c] !== 'boolean') problems.push(`characters.${c}`);
  const tiers = isObject(value.tiers) ? value.tiers : {};
  for (const t of AVATAR_TIERS) if (typeof tiers[t] !== 'boolean') problems.push(`tiers.${t}`);
  const price = isObject(value.price) ? value.price : {};
  for (const k of ['startCredits', 'intervalCredits', 'intervalSeconds', 'usdPerCredit'] as const)
    if (!inRange(price[k], AVATAR_LIMITS[k])) problems.push(`price.${k}`);
  return problems;
}

// What a session of this many live seconds costs. An estimate: Runway gives no cost per session. Checked against the
// account's credit balance on 2026-12-29 (26 s and 28 s of video each took 10 credits)
export function avatarCredits(seconds: number, price: AvatarSettings['price']): number {
  return price.startCredits + Math.floor(Math.max(0, seconds) / price.intervalSeconds) * price.intervalCredits;
}
export const avatarCostUsd = (seconds: number, price: AvatarSettings['price']): number => avatarCredits(seconds, price) * price.usdPerCredit;

// How many whole seconds this much money buys (Infinity when time costs nothing)
export function secondsFor(usd: number, price: AvatarSettings['price']): number {
  const left = usd - price.startCredits * price.usdPerCredit;
  if (left < 0) return 0;
  const perInterval = price.intervalCredits * price.usdPerCredit;
  return perInterval > 0 ? Math.floor(left / perInterval + 1e-9) * price.intervalSeconds : Infinity;
}

export type AvatarRefusal = 'off' | 'notConfigured' | 'notIncluded' | 'busy' | 'budget';

// Whether this user may have this character at all, before counting sessions or money
export function avatarAccess(
  user: { role: string; membershipLevel: string },
  character: AvatarCharacter,
  settings: AvatarSettings,
  configured: boolean
): Extract<AvatarRefusal, 'off' | 'notConfigured' | 'notIncluded'> | null {
  if (!settings.enabled || !settings.characters[character]) return 'off';
  if (!configured) return 'notConfigured';
  if (user.role === 'Admin') return null;
  return settings.tiers[user.membershipLevel as AvatarTier] === true ? null : 'notIncluded';
}

// What the site has running and has spent. Running sessions are counted at the most they can still cost, so several
// started together can't pass a limit between them
export type AvatarCommitted = { open: number; dayUsd: number; monthUsd: number };

// The longest this session may run, or why it can't start
export function avatarAllowance(settings: AvatarSettings, now: AvatarCommitted): { seconds: number } | { refusal: 'busy' | 'budget' } {
  if (now.open >= settings.maxConcurrent) return { refusal: 'busy' };
  const left = Math.min(
    settings.dailyLimitUsd === null ? Infinity : settings.dailyLimitUsd - now.dayUsd,
    settings.monthlyLimitUsd === null ? Infinity : settings.monthlyLimitUsd - now.monthUsd
  );
  const seconds = Math.min(settings.maxSessionMinutes * 60, left === Infinity ? Infinity : secondsFor(left, settings.price));
  return seconds < MIN_SESSION_SECONDS ? { refusal: 'budget' } : { seconds: Math.floor(seconds) };
}
