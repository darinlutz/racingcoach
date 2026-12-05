// 3D Map Services (docs/track-3d-analysis.md, phase 7), pure: no I/O, so Node tests it (scripts/track3d.test.mjs) and
// the Admin page and the routes share it. The settings Admins keep in "SiteSettings" key map_services: which
// providers are on, what each membership level may use (never hardcoded: every level starts with nothing, so the
// feature stays Admins only until an Admin opens it), monthly limits, the prices behind the cost estimates and the
// cost safeguards.

export const MAP_FEATURES = [
  'satellite2d',
  'satellite3d',
  'photoreal',
  'engineering',
  'advancedWalls',
  'animatedCars',
  'aiMapIntegration',
] as const;
export type MapFeature = (typeof MAP_FEATURES)[number];
// The map modes among them: having none of these means no 3D section at all
export const MODE_FEATURES: MapFeature[] = ['satellite2d', 'satellite3d', 'photoreal', 'engineering'];
// The walls anyone with a mode gets; advancedWalls adds the rest and the display settings
export const BASIC_WALL_MODES = ['pedals', 'speed', 'delta'] as const;

export const MAP_TIERS = ['Bronze', 'Silver', 'Gold'] as const;
export type MapTier = (typeof MAP_TIERS)[number];

export type MapServicesSettings = {
  providers: { esri: boolean; cesiumIon: boolean; google: boolean };
  // What opens first: the default mode, and the providers a track without its own choice uses
  defaults: { mode: 'satellite2d' | 'satellite3d' | 'photoreal' | 'engineering'; imagery: 'esri' | 'none'; terrain: 'cesiumWorldTerrain' | 'none' };
  access: Record<MapTier, MapFeature[]>;
  limits: {
    // Map sessions (each Open 3D view) per user per calendar month (UTC), null for no limit
    sessionsPerUserMonth: number | null;
    // Photorealistic sessions (each one is a Google root tileset request) per month, site-wide and per user
    photorealPerMonth: number | null;
    photorealPerUserMonth: number | null;
    // The estimated map cost per month (USD) past which the paid providers stop being offered, null for none
    monthlyBudgetUsd: number | null;
  };
  // The prices behind the estimates (USD): Google per 1000 root tileset requests, Cesium ion's plan per month, and
  // Esri per 1000 imagery tiles fetched from the provider (MAP_TILE_PRICE_PER_1000 on the server is the default)
  prices: { googlePer1000Roots: number; cesiumIonMonthly: number; esriPer1000Tiles: number | null };
  // What happens when photorealistic tiles fail or are over a limit: fall back to 3D Satellite, else to Engineering
  fallback: 'satellite3d' | 'engineering';
};

export const DEFAULT_MAP_SERVICES: MapServicesSettings = {
  providers: { esri: true, cesiumIon: true, google: false },
  defaults: { mode: 'satellite3d', imagery: 'esri', terrain: 'cesiumWorldTerrain' },
  access: { Bronze: [], Silver: [], Gold: [] },
  limits: { sessionsPerUserMonth: null, photorealPerMonth: 1000, photorealPerUserMonth: 100, monthlyBudgetUsd: 50 },
  prices: { googlePer1000Roots: 6, cesiumIonMonthly: 0, esriPer1000Tiles: null },
  fallback: 'satellite3d',
};

const num = (v: unknown, min: number, max: number, fallback: number | null): number | null => {
  if (v === null) return null;
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
};
const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T => (options.includes(v as T) ? (v as T) : fallback);

// Settings read back checked: anything missing, stale or hand-edited gets its default, a tier's unknown features
// are dropped
export function parseMapServices(raw: unknown): MapServicesSettings {
  const d = DEFAULT_MAP_SERVICES;
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, unknown> | undefined>;
  const p = r.providers ?? {};
  const df = r.defaults ?? {};
  const a = r.access ?? {};
  const l = r.limits ?? {};
  const pr = r.prices ?? {};
  const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  const features = (v: unknown) => (Array.isArray(v) ? MAP_FEATURES.filter((f) => v.includes(f)) : []);
  return {
    providers: { esri: bool(p.esri, d.providers.esri), cesiumIon: bool(p.cesiumIon, d.providers.cesiumIon), google: bool(p.google, d.providers.google) },
    defaults: {
      mode: oneOf(df.mode, ['satellite2d', 'satellite3d', 'photoreal', 'engineering'] as const, d.defaults.mode),
      imagery: oneOf(df.imagery, ['esri', 'none'] as const, d.defaults.imagery),
      terrain: oneOf(df.terrain, ['cesiumWorldTerrain', 'none'] as const, d.defaults.terrain),
    },
    access: { Bronze: features(a.Bronze), Silver: features(a.Silver), Gold: features(a.Gold) },
    limits: {
      sessionsPerUserMonth: num(l.sessionsPerUserMonth, 1, 100000, d.limits.sessionsPerUserMonth),
      photorealPerMonth: num(l.photorealPerMonth, 0, 10000000, d.limits.photorealPerMonth),
      photorealPerUserMonth: num(l.photorealPerUserMonth, 0, 100000, d.limits.photorealPerUserMonth),
      monthlyBudgetUsd: num(l.monthlyBudgetUsd, 0, 100000, d.limits.monthlyBudgetUsd),
    },
    prices: {
      googlePer1000Roots: num(pr.googlePer1000Roots, 0, 1000, d.prices.googlePer1000Roots) ?? d.prices.googlePer1000Roots,
      cesiumIonMonthly: num(pr.cesiumIonMonthly, 0, 100000, d.prices.cesiumIonMonthly) ?? d.prices.cesiumIonMonthly,
      esriPer1000Tiles: num(pr.esriPer1000Tiles, 0, 1000, d.prices.esriPer1000Tiles),
    },
    fallback: oneOf(r.fallback, ['satellite3d', 'engineering'] as const, d.fallback),
  };
}

// The level a user counts as for access (Admins get everything, and Coaches count as their membership level)
export function tierOf(user: { membershipLevel: string }): MapTier {
  return (MAP_TIERS as readonly string[]).includes(user.membershipLevel) ? (user.membershipLevel as MapTier) : 'Bronze';
}

// What a user may use: Admins everything, anyone else their level's features; no map mode, no 3D section, so no
// other feature either
export function mapFeaturesFor(user: { role: string; membershipLevel: string } | null | undefined, settings: MapServicesSettings): MapFeature[] {
  if (!user) return [];
  if (user.role === 'Admin') return [...MAP_FEATURES];
  const allowed = settings.access[tierOf(user)];
  return allowed.some((f) => MODE_FEATURES.includes(f)) ? allowed : [];
}

// This month's usage the safeguards look at
export type MonthUsage = {
  // Measured by the site: imagery tiles its proxy fetched from the provider (cache misses)
  esriTiles: number;
  // Counted by the site as the pages open them: sessions, and photorealistic sessions (one Google root request each)
  sessions: number;
  photorealSessions: number;
  userSessions: number;
  userPhotorealSessions: number;
};

// The month's estimated cost (USD): Google per root request, Cesium ion's flat plan, Esri per tile fetched. Labelled
// an estimate everywhere: the providers' own consoles are what's billed
export function estimatedMonthCost(usage: Pick<MonthUsage, 'esriTiles' | 'photorealSessions'>, settings: MapServicesSettings, esriDefaultPer1000: number) {
  const google = (usage.photorealSessions / 1000) * settings.prices.googlePer1000Roots;
  const esri = (usage.esriTiles / 1000) * (settings.prices.esriPer1000Tiles ?? esriDefaultPer1000);
  const cesium = settings.prices.cesiumIonMonthly;
  return { google, esri, cesium, total: google + esri + cesium };
}

export type Blocked = 'off' | 'notConfigured' | 'notAllowed' | 'siteLimit' | 'userLimit' | 'budget';

// Whether a new session may open, and whether it may use photorealistic tiles; a reason when not. Safeguards: the
// user's monthly sessions, the photorealistic sessions site-wide and per user, and the monthly budget (past it the
// paid per-use provider, Google, stops; Esri's imagery has its own daily tile budgets)
export function sessionAllowed(settings: MapServicesSettings, usage: MonthUsage): Blocked | null {
  const cap = settings.limits.sessionsPerUserMonth;
  return cap !== null && usage.userSessions >= cap ? 'userLimit' : null;
}

export function photorealAllowed(
  settings: MapServicesSettings,
  features: MapFeature[],
  usage: MonthUsage,
  costTotal: number,
  configured: boolean
): Blocked | null {
  if (!settings.providers.google) return 'off';
  if (!configured) return 'notConfigured';
  if (!features.includes('photoreal')) return 'notAllowed';
  const { photorealPerMonth, photorealPerUserMonth, monthlyBudgetUsd } = settings.limits;
  if (photorealPerMonth !== null && usage.photorealSessions >= photorealPerMonth) return 'siteLimit';
  if (photorealPerUserMonth !== null && usage.userPhotorealSessions >= photorealPerUserMonth) return 'userLimit';
  if (monthlyBudgetUsd !== null && costTotal >= monthlyBudgetUsd) return 'budget';
  return null;
}

// A provider's error as stored: no keys, tokens, query strings or email addresses, at most 300 characters
export function scrubMapError(message: string): string {
  return message
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/\?[^\s]*/g, '?[query]')
    .replace(/\b(AIza[\w-]{20,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|[A-Za-z0-9_-]{32,})\b/g, '[secret]')
    .slice(0, 300);
}

// The first moment of the calendar month (UTC) a time is in
export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

// Graphics presets (spec §18): what each sets in the viewer. Automatic picks from the device
export const GRAPHICS_PRESETS = ['auto', 'low', 'medium', 'high', 'ultra'] as const;
export type GraphicsPreset = (typeof GRAPHICS_PRESETS)[number];
export type GraphicsSettings = { resolutionScale: number; screenSpaceError: number; msaa: number; fxaa: boolean };
const PRESETS: Record<Exclude<GraphicsPreset, 'auto'>, GraphicsSettings> = {
  low: { resolutionScale: 0.6, screenSpaceError: 8, msaa: 1, fxaa: false },
  medium: { resolutionScale: 0.85, screenSpaceError: 4, msaa: 1, fxaa: true },
  high: { resolutionScale: 1, screenSpaceError: 2, msaa: 4, fxaa: true },
  ultra: { resolutionScale: 1.25, screenSpaceError: 1, msaa: 8, fxaa: true },
};
export function graphicsSettings(preset: GraphicsPreset, device: { cores: number; memoryGb: number | null; pixelRatio: number; mobile: boolean }): GraphicsSettings {
  if (preset !== 'auto') return PRESETS[preset];
  if (device.mobile || device.cores <= 4 || (device.memoryGb !== null && device.memoryGb <= 4)) return PRESETS.low;
  if (device.cores >= 8 && (device.memoryGb === null || device.memoryGb >= 8)) return { ...PRESETS.high, resolutionScale: device.pixelRatio > 1.5 ? 0.9 : 1 };
  return PRESETS.medium;
}
