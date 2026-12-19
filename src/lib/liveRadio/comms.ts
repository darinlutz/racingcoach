// Live Radio's Communication Intelligence settings (docs/live-radio.md, Intelligent Radio Decision Engine): the
// communication profiles, cooldowns, score thresholds, workload sensitivity, expiry, aggregation, duplicate detection
// and critical warning policy the engine (radioEngine.ts) decides with. Saved whole in racingcoach."SiteSettings"
// (key live_radio_comms) from Admin > Live Radio; anything missing or out of range takes its default, so a bad save
// never breaks the radio. Pure, no imports, so the routes, the Live Radio tab and Node's tests share it.

// How much the engineer says on its own. The driver's own questions are always answered; critical warnings always go
export const COMM_PROFILES = ['onDemand', 'minimal', 'professional', 'activeCoaching', 'intensiveTraining'] as const;
export type CommProfile = (typeof COMM_PROFILES)[number];
export const isCommProfile = (value: unknown): value is CommProfile => COMM_PROFILES.includes(value as CommProfile);

// What the session is, for the automatic profile: Live Radio's session profiles (rules.ts) plus a training run,
// which only the driver can say they're on (picking Intensive Training)
export const SESSION_KINDS = ['practice', 'qualifying', 'race', 'garage', 'none'] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

// What an unsolicited message is about: each has its own cooldown and expiry
export const COMM_CATEGORIES = ['critical', 'flag', 'strategy', 'fuel', 'gaps', 'weather', 'coaching', 'feedback', 'routine'] as const;
export type CommCategory = (typeof COMM_CATEGORIES)[number];

// The priorities of docs/live-radio.md's priority table. 95 is the driver's own question, never decided here
export const COMM_PRIORITY = { critical: 100, driverInitiated: 95, strategy: 80, coaching: 60, feedback: 40, routine: 10 } as const;

export type ProfileSettings = {
  // The least time between two unsolicited non-critical messages (seconds); null: none are sent
  routineCooldownSeconds: number | null;
  // The score (0-100) a non-critical message needs; null: none are sent
  threshold: number | null;
  // Coaching messages a lap at most (0: no coaching)
  maxCoachingPerLap: number;
  // Least time lost a lap (seconds) through one corner before it's worth coaching
  coachingMinLossSeconds: number;
  // Laps a pattern must hold before it's coached
  coachingMinLaps: number;
  // Unsolicited messages (critical aside) in five minutes before more of them count against a message's score
  budgetPerFiveMinutes: number;
};

export type WorkloadSensitivity = 'relaxed' | 'normal' | 'strict';

export type CommsSettings = {
  profiles: Record<CommProfile, ProfileSettings>;
  // The profile each kind of session starts in (the driver can pick another)
  sessionDefaults: Record<SessionKind, CommProfile>;
  // Least time between two messages of one category (seconds)
  categoryCooldownSeconds: Record<CommCategory, number>;
  // How long an unsent message stays worth sending (seconds), from when it was found
  expirySeconds: Record<CommCategory, number>;
  // Meaningful-change thresholds for the live detectors (insights.ts)
  significance: {
    gapClosingPerLap: number; // seconds a lap the car behind (or ahead) must be closing before it's said
    gapAlertWithin: number; // ...and within this many seconds
    gapChangeToRepeat: number; // a gap already said is said again only after it moves this much
    fuelShortLaps: number; // laps short of the finish before fuel is said
    fuelCriticalLaps: number; // laps of fuel left (and short of the finish) that make it critical
    trackTempChange: number; // °C over the trend's minutes worth a word
  };
  // Least confidence (0-1) of a non-critical message
  minConfidence: number;
  // Live data older than this (seconds) can't back a non-critical message
  staleDataSeconds: number;
  workloadSensitivity: WorkloadSensitivity;
  // How long a non-critical message waits out high workload or a conversation before it's given up (seconds)
  maxDeferSeconds: number;
  // Related messages found within this many seconds of each other go out as one
  aggregationSeconds: number;
  aggregation: boolean;
  // Messages this alike (0-1, word overlap) to one said within duplicateWindowSeconds are duplicates
  duplicateSimilarity: number;
  duplicateWindowSeconds: number;
  critical: {
    // A critical warning already given is repeated only after this long (seconds), unless it got worse
    reminderSeconds: number;
    // Critical warnings wait for the driver to finish transmitting, never for workload
    waitForDriver: boolean;
  };
  // Silence after the driver last spoke (or the engineer answered) before anything unsolicited (seconds)
  conversationQuietSeconds: number;
};

export const DEFAULT_COMMS_SETTINGS: CommsSettings = {
  profiles: {
    onDemand: { routineCooldownSeconds: null, threshold: null, maxCoachingPerLap: 0, coachingMinLossSeconds: 99, coachingMinLaps: 99, budgetPerFiveMinutes: 0 },
    minimal: { routineCooldownSeconds: 90, threshold: 85, maxCoachingPerLap: 1, coachingMinLossSeconds: 0.3, coachingMinLaps: 4, budgetPerFiveMinutes: 2 },
    professional: { routineCooldownSeconds: 45, threshold: 70, maxCoachingPerLap: 1, coachingMinLossSeconds: 0.15, coachingMinLaps: 3, budgetPerFiveMinutes: 4 },
    activeCoaching: { routineCooldownSeconds: 20, threshold: 55, maxCoachingPerLap: 2, coachingMinLossSeconds: 0.1, coachingMinLaps: 3, budgetPerFiveMinutes: 8 },
    intensiveTraining: { routineCooldownSeconds: 10, threshold: 45, maxCoachingPerLap: 3, coachingMinLossSeconds: 0.06, coachingMinLaps: 2, budgetPerFiveMinutes: 14 },
  },
  sessionDefaults: { practice: 'activeCoaching', qualifying: 'minimal', race: 'professional', garage: 'onDemand', none: 'onDemand' },
  categoryCooldownSeconds: { critical: 20, flag: 15, strategy: 60, fuel: 120, gaps: 90, weather: 180, coaching: 60, feedback: 120, routine: 300 },
  expirySeconds: { critical: 30, flag: 15, strategy: 45, fuel: 90, gaps: 30, weather: 120, coaching: 90, feedback: 60, routine: 10 },
  significance: { gapClosingPerLap: 0.3, gapAlertWithin: 3, gapChangeToRepeat: 0.75, fuelShortLaps: 0.5, fuelCriticalLaps: 2, trackTempChange: 4 },
  minConfidence: 0.5,
  staleDataSeconds: 6,
  workloadSensitivity: 'normal',
  maxDeferSeconds: 25,
  aggregationSeconds: 4,
  aggregation: true,
  duplicateSimilarity: 0.6,
  duplicateWindowSeconds: 600,
  critical: { reminderSeconds: 90, waitForDriver: true },
  conversationQuietSeconds: 8,
};

export const COMMS_LIMITS = {
  cooldown: { min: 0, max: 3600 },
  threshold: { min: 0, max: 100 },
  perLap: { min: 0, max: 10 },
  loss: { min: 0, max: 99 },
  laps: { min: 1, max: 99 },
  budget: { min: 0, max: 60 },
  expiry: { min: 1, max: 3600 },
  seconds: { min: 0, max: 600 },
  fraction: { min: 0, max: 1 },
  significance: { min: 0, max: 100 },
} as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function num(value: unknown, fallback: number, { min, max }: { min: number; max: number }): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

function record<K extends string>(keys: readonly K[], raw: unknown, defaults: Record<K, number>, limits: { min: number; max: number }): Record<K, number> {
  const r = isObject(raw) ? raw : {};
  return Object.fromEntries(keys.map((k) => [k, num(r[k], defaults[k], limits)])) as Record<K, number>;
}

function profile(raw: unknown, d: ProfileSettings): ProfileSettings {
  const r = isObject(raw) ? raw : {};
  const L = COMMS_LIMITS;
  return {
    routineCooldownSeconds: r.routineCooldownSeconds === null ? null : 'routineCooldownSeconds' in r ? num(r.routineCooldownSeconds, d.routineCooldownSeconds ?? 0, L.cooldown) : d.routineCooldownSeconds,
    threshold: r.threshold === null ? null : 'threshold' in r ? num(r.threshold, d.threshold ?? 0, L.threshold) : d.threshold,
    maxCoachingPerLap: Math.round(num(r.maxCoachingPerLap, d.maxCoachingPerLap, L.perLap)),
    coachingMinLossSeconds: num(r.coachingMinLossSeconds, d.coachingMinLossSeconds, L.loss),
    coachingMinLaps: Math.round(num(r.coachingMinLaps, d.coachingMinLaps, L.laps)),
    budgetPerFiveMinutes: Math.round(num(r.budgetPerFiveMinutes, d.budgetPerFiveMinutes, L.budget)),
  };
}

export function parseCommsSettings(value: unknown): CommsSettings {
  const raw = isObject(value) ? value : {};
  const d = DEFAULT_COMMS_SETTINGS;
  const L = COMMS_LIMITS;
  const profiles = isObject(raw.profiles) ? raw.profiles : {};
  const defaults = isObject(raw.sessionDefaults) ? raw.sessionDefaults : {};
  const sig = isObject(raw.significance) ? raw.significance : {};
  const critical = isObject(raw.critical) ? raw.critical : {};
  return {
    profiles: Object.fromEntries(COMM_PROFILES.map((p) => [p, profile(profiles[p], d.profiles[p])])) as Record<CommProfile, ProfileSettings>,
    sessionDefaults: Object.fromEntries(SESSION_KINDS.map((k) => [k, isCommProfile(defaults[k]) ? defaults[k] : d.sessionDefaults[k]])) as Record<SessionKind, CommProfile>,
    categoryCooldownSeconds: record(COMM_CATEGORIES, raw.categoryCooldownSeconds, d.categoryCooldownSeconds, L.cooldown),
    expirySeconds: record(COMM_CATEGORIES, raw.expirySeconds, d.expirySeconds, L.expiry),
    significance: {
      gapClosingPerLap: num(sig.gapClosingPerLap, d.significance.gapClosingPerLap, L.significance),
      gapAlertWithin: num(sig.gapAlertWithin, d.significance.gapAlertWithin, L.significance),
      gapChangeToRepeat: num(sig.gapChangeToRepeat, d.significance.gapChangeToRepeat, L.significance),
      fuelShortLaps: num(sig.fuelShortLaps, d.significance.fuelShortLaps, L.significance),
      fuelCriticalLaps: num(sig.fuelCriticalLaps, d.significance.fuelCriticalLaps, L.significance),
      trackTempChange: num(sig.trackTempChange, d.significance.trackTempChange, L.significance),
    },
    minConfidence: num(raw.minConfidence, d.minConfidence, L.fraction),
    staleDataSeconds: num(raw.staleDataSeconds, d.staleDataSeconds, L.seconds),
    workloadSensitivity: (['relaxed', 'normal', 'strict'] as const).includes(raw.workloadSensitivity as WorkloadSensitivity)
      ? (raw.workloadSensitivity as WorkloadSensitivity)
      : d.workloadSensitivity,
    maxDeferSeconds: num(raw.maxDeferSeconds, d.maxDeferSeconds, L.seconds),
    aggregationSeconds: num(raw.aggregationSeconds, d.aggregationSeconds, L.seconds),
    aggregation: typeof raw.aggregation === 'boolean' ? raw.aggregation : d.aggregation,
    duplicateSimilarity: num(raw.duplicateSimilarity, d.duplicateSimilarity, L.fraction),
    duplicateWindowSeconds: num(raw.duplicateWindowSeconds, d.duplicateWindowSeconds, L.cooldown),
    critical: {
      reminderSeconds: num(critical.reminderSeconds, d.critical.reminderSeconds, L.cooldown),
      waitForDriver: typeof critical.waitForDriver === 'boolean' ? critical.waitForDriver : d.critical.waitForDriver,
    },
    conversationQuietSeconds: num(raw.conversationQuietSeconds, d.conversationQuietSeconds, L.seconds),
  };
}

// The profile the radio runs in: the driver's own choice, else the session's default
export function activeProfile(settings: CommsSettings, session: SessionKind, override: CommProfile | null): { profile: CommProfile; automatic: boolean } {
  return override ? { profile: override, automatic: false } : { profile: settings.sessionDefaults[session], automatic: true };
}

// How busy a profile keeps the radio, 0 (on demand) to 4 (intensive), for the dashboard's intensity meter
export const profileIntensity = (profile: CommProfile): number => COMM_PROFILES.indexOf(profile);
