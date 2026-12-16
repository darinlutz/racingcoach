// The Trackside & Pit Lane Reporter's settings (docs/broadcast-reporter.md): the Race Broadcast's third voice, beside
// the Lead and Color Announcers. Saved whole by Admin > Broadcast Intelligence > Trackside Reporter in
// racingcoach."SiteSettings" (key broadcast_reporter, src/lib/reporter/store.ts); anything missing or invalid takes its
// default, so a bad save never breaks a broadcast. Pure, no imports, so the Admin page and Node's tests use it directly.

// Who hears the reporter: nobody (the two-person broadcast exactly as before), Admins only, or every listener who may
// hear the Race Announcers
export const REPORTER_ROLLOUTS = ['off', 'admins', 'everyone'] as const;
export type ReporterRollout = (typeof REPORTER_ROLLOUTS)[number];

// What the reporter covers; each can be turned off, with its own priority, cooldown and threshold
export const REPORT_CATEGORIES = [
  'pitStrategy',
  'tirePerformance',
  'trackside',
  'weather',
  'mechanical',
  'incidents',
  'driverPerformance',
  'battles',
  'fuel',
  'preRace',
  'finalLaps',
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export const REPORTER_STYLES = ['analytical', 'conversational', 'investigative'] as const;
export type ReporterStyle = (typeof REPORTER_STYLES)[number];

export const REPORTER_FREQUENCIES = ['low', 'normal', 'high'] as const;
export type ReporterFrequency = (typeof REPORTER_FREQUENCIES)[number];

// What each category's threshold measures, and its default and range (the Admin page labels it with the unit)
export const CATEGORY_THRESHOLDS: Record<ReportCategory, { unit: 'seconds' | 'secondsPerLap' | 'celsius' | 'laps' | 'severity' | 'none'; value: number; min: number; max: number }> = {
  // A pit stop this many seconds longer than its class's usual stop is a long one
  pitStrategy: { unit: 'seconds', value: 8, min: 2, max: 60 },
  // Lap times this much slower a lap (last three against the three before) is a degradation story
  tirePerformance: { unit: 'secondsPerLap', value: 0.4, min: 0.1, max: 3 },
  // A midfield car's pace this much quicker than the leaders' (seconds a lap)
  trackside: { unit: 'secondsPerLap', value: 0.3, min: 0.05, max: 3 },
  // A change of track temperature this large since the reporter last spoke of the weather
  weather: { unit: 'celsius', value: 3, min: 1, max: 15 },
  // The followed car's damage estimate this severe (1-10), or a car this much slower a lap after an incident
  mechanical: { unit: 'severity', value: 4, min: 1, max: 10 },
  incidents: { unit: 'none', value: 0, min: 0, max: 0 },
  // Lap times this consistent (standard deviation, seconds) over six clean laps
  driverPerformance: { unit: 'seconds', value: 0.25, min: 0.05, max: 2 },
  // A chaser gaining this much a lap
  battles: { unit: 'secondsPerLap', value: 0.3, min: 0.05, max: 3 },
  // Fuel for this few laps more (or fewer) than the race needs is marginal
  fuel: { unit: 'laps', value: 1.5, min: 0.2, max: 10 },
  preRace: { unit: 'none', value: 0, min: 0, max: 0 },
  finalLaps: { unit: 'none', value: 0, min: 0, max: 0 },
};

// The Commentary Director's priorities: 1 high, 2 medium, 3 low, 4 background (P0 is the race's own critical moments,
// never a report)
export type CategorySettings = { enabled: boolean; priority: 1 | 2 | 3 | 4; cooldownSeconds: number; threshold: number };

export type ReporterSettings = {
  rollout: ReporterRollout;
  // Shown on the Live Racing page and the TV, and how the announcers refer to the reporter
  displayName: string;
  personality: string;
  // More instructions for the reporter, added to the built-in prompt (never replacing its accuracy rules)
  systemPrompt: string;
  style: ReporterStyle;
  // 1 calm to 5 animated; 1 accessible to 5 deeply technical
  enthusiasm: number;
  sophistication: number;
  frequency: ReporterFrequency;
  // The longest a report runs, seconds (longer for significant developments and in quiet spells)
  maxReportSeconds: number;
  // Target share of the broadcast's speaking time, percent (guidelines, not quotas)
  shares: { lead: number; color: number; reporter: number };
  // The shortest gap between two reports, seconds (before the frequency and the race's activity scale it)
  minIntervalSeconds: number;
  // AI-written reports a broadcast may make in 10 minutes, on top of the announcers' own budget
  aiBudget: number;
  // AI Model Control's choice for the raceReporter feature when null; the fallback is tried once when the model fails
  model: string | null;
  fallbackModel: string | null;
  temperature: number;
  maxOutputTokens: number;
  // Context: the recent lines and the stories the reporter is given, and how many library phrases it's offered
  contextLines: number;
  contextStories: number;
  vocabularyPerReport: number;
  // A phrase the reporter used isn't offered again for this long; a report this similar to a recent one is rewritten
  phraseCooldownMinutes: number;
  similarityThreshold: number;
  categories: Record<ReportCategory, CategorySettings>;
};

const DEFAULT_CATEGORIES: Record<ReportCategory, Omit<CategorySettings, 'threshold'>> = {
  pitStrategy: { enabled: true, priority: 2, cooldownSeconds: 60 },
  tirePerformance: { enabled: true, priority: 2, cooldownSeconds: 180 },
  trackside: { enabled: true, priority: 3, cooldownSeconds: 240 },
  weather: { enabled: true, priority: 2, cooldownSeconds: 240 },
  mechanical: { enabled: true, priority: 1, cooldownSeconds: 120 },
  incidents: { enabled: true, priority: 1, cooldownSeconds: 60 },
  driverPerformance: { enabled: true, priority: 3, cooldownSeconds: 240 },
  battles: { enabled: true, priority: 2, cooldownSeconds: 120 },
  fuel: { enabled: true, priority: 1, cooldownSeconds: 180 },
  preRace: { enabled: true, priority: 2, cooldownSeconds: 600 },
  finalLaps: { enabled: true, priority: 2, cooldownSeconds: 600 },
};

export const DEFAULT_REPORTER_SETTINGS: ReporterSettings = {
  // Admins first: the owner listens before every listener hears it
  rollout: 'admins',
  displayName: 'Trackside & Pit Lane Reporter',
  personality:
    'An experienced motorsport journalist who has covered Formula 1, IMSA, WEC and GT World Challenge from the pit lane: ' +
    'knowledgeable about engineering and race strategy, observant, analytical, articulate and conversational, calm under ' +
    'pressure but enthusiastic when something significant develops, able to explain complex technical subjects simply, ' +
    'always looking for the developing story, and comfortable saying when the information is incomplete.',
  systemPrompt: '',
  style: 'analytical',
  enthusiasm: 3,
  sophistication: 3,
  frequency: 'normal',
  maxReportSeconds: 18,
  shares: { lead: 50, color: 30, reporter: 20 },
  minIntervalSeconds: 60,
  aiBudget: 4,
  model: null,
  fallbackModel: null,
  temperature: 0.85,
  maxOutputTokens: 1500,
  contextLines: 12,
  contextStories: 4,
  vocabularyPerReport: 8,
  phraseCooldownMinutes: 20,
  similarityThreshold: 0.6,
  categories: Object.fromEntries(
    REPORT_CATEGORIES.map((c) => [c, { ...DEFAULT_CATEGORIES[c], threshold: CATEGORY_THRESHOLDS[c].value }])
  ) as Record<ReportCategory, CategorySettings>,
};

export const REPORTER_LIMITS = {
  displayName: 60,
  personality: 1500,
  systemPrompt: 4000,
  maxReportSeconds: { min: 8, max: 30 },
  minIntervalSeconds: { min: 15, max: 600 },
  aiBudget: { min: 1, max: 20 },
  temperature: { min: 0, max: 1.2 },
  maxOutputTokens: { min: 300, max: 6000 },
  contextLines: { min: 0, max: 30 },
  contextStories: { min: 0, max: 10 },
  vocabularyPerReport: { min: 0, max: 25 },
  phraseCooldownMinutes: { min: 0, max: 240 },
  similarityThreshold: { min: 0.3, max: 0.95 },
  cooldownSeconds: { min: 0, max: 3600 },
} as const;

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
const num = (value: unknown, min: number, max: number, fallback: number, integer = false): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const v = Math.min(Math.max(value, min), max);
  return integer ? Math.round(v) : Math.round(v * 1000) / 1000;
};
const text = (value: unknown, max: number, fallback: string): string => (typeof value === 'string' ? value.trim().slice(0, max) : fallback);

// Stored (or posted) settings with the defaults for anything missing or invalid. models is the list of models AI
// Model Control offers, so a model it no longer offers falls back to AI Model Control's
export function parseReporterSettings(stored: unknown, models: readonly string[] = []): ReporterSettings {
  const d = DEFAULT_REPORTER_SETTINGS;
  const s = (stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}) as Record<string, unknown>;
  const shares = (s.shares && typeof s.shares === 'object' ? s.shares : {}) as Record<string, unknown>;
  const cats = (s.categories && typeof s.categories === 'object' ? s.categories : {}) as Record<string, unknown>;
  const model = (v: unknown) => (typeof v === 'string' && models.includes(v) ? v : null);
  const L = REPORTER_LIMITS;
  return {
    rollout: oneOf(REPORTER_ROLLOUTS, s.rollout) ? s.rollout : d.rollout,
    displayName: text(s.displayName, L.displayName, d.displayName) || d.displayName,
    personality: text(s.personality, L.personality, d.personality) || d.personality,
    systemPrompt: text(s.systemPrompt, L.systemPrompt, d.systemPrompt),
    style: oneOf(REPORTER_STYLES, s.style) ? s.style : d.style,
    enthusiasm: num(s.enthusiasm, 1, 5, d.enthusiasm, true),
    sophistication: num(s.sophistication, 1, 5, d.sophistication, true),
    frequency: oneOf(REPORTER_FREQUENCIES, s.frequency) ? s.frequency : d.frequency,
    maxReportSeconds: num(s.maxReportSeconds, L.maxReportSeconds.min, L.maxReportSeconds.max, d.maxReportSeconds, true),
    shares: {
      lead: num(shares.lead, 0, 100, d.shares.lead, true),
      color: num(shares.color, 0, 100, d.shares.color, true),
      reporter: num(shares.reporter, 0, 100, d.shares.reporter, true),
    },
    minIntervalSeconds: num(s.minIntervalSeconds, L.minIntervalSeconds.min, L.minIntervalSeconds.max, d.minIntervalSeconds, true),
    aiBudget: num(s.aiBudget, L.aiBudget.min, L.aiBudget.max, d.aiBudget, true),
    model: model(s.model),
    fallbackModel: model(s.fallbackModel),
    temperature: num(s.temperature, L.temperature.min, L.temperature.max, d.temperature),
    maxOutputTokens: num(s.maxOutputTokens, L.maxOutputTokens.min, L.maxOutputTokens.max, d.maxOutputTokens, true),
    contextLines: num(s.contextLines, L.contextLines.min, L.contextLines.max, d.contextLines, true),
    contextStories: num(s.contextStories, L.contextStories.min, L.contextStories.max, d.contextStories, true),
    vocabularyPerReport: num(s.vocabularyPerReport, L.vocabularyPerReport.min, L.vocabularyPerReport.max, d.vocabularyPerReport, true),
    phraseCooldownMinutes: num(s.phraseCooldownMinutes, L.phraseCooldownMinutes.min, L.phraseCooldownMinutes.max, d.phraseCooldownMinutes, true),
    similarityThreshold: num(s.similarityThreshold, L.similarityThreshold.min, L.similarityThreshold.max, d.similarityThreshold),
    categories: Object.fromEntries(
      REPORT_CATEGORIES.map((c) => {
        const raw = (cats[c] && typeof cats[c] === 'object' ? cats[c] : {}) as Record<string, unknown>;
        const def = d.categories[c];
        const th = CATEGORY_THRESHOLDS[c];
        return [
          c,
          {
            enabled: typeof raw.enabled === 'boolean' ? raw.enabled : def.enabled,
            priority: [1, 2, 3, 4].includes(raw.priority as number) ? (raw.priority as 1 | 2 | 3 | 4) : def.priority,
            cooldownSeconds: num(raw.cooldownSeconds, L.cooldownSeconds.min, L.cooldownSeconds.max, def.cooldownSeconds, true),
            threshold: th.unit === 'none' ? 0 : num(raw.threshold, th.min, th.max, def.threshold),
          },
        ];
      })
    ) as Record<ReportCategory, CategorySettings>,
  };
}

// Whether this listener hears the reporter (the Admin's rollout; the listener's own checkbox comes on top)
export function reporterFor(rollout: ReporterRollout, admin: boolean): boolean {
  return rollout === 'everyone' || (rollout === 'admins' && admin);
}

// Every reporting trigger the specification asks for, with whether the live data can support it: detected from
// confirmed data, estimated from measurements (said with a confidence and hedged), or unavailable and never fired, with
// the reason (shown on the Admin page). Priorities are the defaults before the category's own priority.
export type TriggerAvailability = 'detected' | 'estimated' | 'unavailable';
export type ReportTrigger = {
  id: string;
  category: ReportCategory;
  priority: 1 | 2 | 3;
  availability: TriggerAvailability;
  // Who it can be about: any car in the field, or only the followed driver's car (whose own telemetry is sent)
  scope: 'field' | 'followed' | 'session';
  reason?: string;
};

export const REPORT_TRIGGERS: ReportTrigger[] = [
  { id: 'pitEntry', category: 'pitStrategy', priority: 2, availability: 'detected', scope: 'field' },
  { id: 'pitExit', category: 'pitStrategy', priority: 2, availability: 'detected', scope: 'field' },
  { id: 'longPitStop', category: 'pitStrategy', priority: 1, availability: 'detected', scope: 'field' },
  {
    id: 'pitSpeeding',
    category: 'pitStrategy',
    priority: 1,
    availability: 'unavailable',
    scope: 'field',
    reason: 'The live data has no pit lane speed for other cars and no penalty reason; a black flag is reported without one.',
  },
  { id: 'fuelShortage', category: 'fuel', priority: 1, availability: 'estimated', scope: 'followed' },
  { id: 'fuelSaving', category: 'fuel', priority: 2, availability: 'estimated', scope: 'followed' },
  { id: 'pitWindow', category: 'pitStrategy', priority: 2, availability: 'estimated', scope: 'followed' },
  { id: 'undercut', category: 'pitStrategy', priority: 2, availability: 'detected', scope: 'field' },
  { id: 'overcut', category: 'pitStrategy', priority: 2, availability: 'detected', scope: 'field' },
  { id: 'paceDegradation', category: 'tirePerformance', priority: 2, availability: 'estimated', scope: 'field' },
  { id: 'freshTirePace', category: 'tirePerformance', priority: 2, availability: 'estimated', scope: 'field' },
  { id: 'trackTemperature', category: 'weather', priority: 2, availability: 'detected', scope: 'session' },
  { id: 'rainChange', category: 'weather', priority: 1, availability: 'detected', scope: 'session' },
  { id: 'windChange', category: 'weather', priority: 3, availability: 'detected', scope: 'session' },
  {
    id: 'cornerTimeLoss',
    category: 'trackside',
    priority: 2,
    availability: 'unavailable',
    scope: 'field',
    reason: 'Live updates carry no corner or sector times; the field is only placed by its lap position.',
  },
  {
    id: 'unusualBraking',
    category: 'trackside',
    priority: 2,
    availability: 'unavailable',
    scope: 'field',
    reason: 'Other cars’ pedal inputs are never sent, and the followed driver’s are not analysed per corner live.',
  },
  {
    id: 'sectorImprovement',
    category: 'driverPerformance',
    priority: 2,
    availability: 'unavailable',
    scope: 'field',
    reason: 'Sector times are recorded with uploaded laps, not sent live.',
  },
  { id: 'multiCarBattle', category: 'battles', priority: 2, availability: 'detected', scope: 'field' },
  { id: 'closingGap', category: 'battles', priority: 2, availability: 'detected', scope: 'field' },
  { id: 'suspectedDamage', category: 'mechanical', priority: 1, availability: 'estimated', scope: 'field' },
  { id: 'incident', category: 'incidents', priority: 1, availability: 'detected', scope: 'field' },
  { id: 'caution', category: 'incidents', priority: 1, availability: 'detected', scope: 'session' },
  { id: 'restart', category: 'incidents', priority: 1, availability: 'detected', scope: 'session' },
  { id: 'finalLaps', category: 'finalLaps', priority: 2, availability: 'detected', scope: 'session' },
  { id: 'preRace', category: 'preRace', priority: 2, availability: 'detected', scope: 'session' },
  // Developing stories
  { id: 'fasterThanLeaders', category: 'trackside', priority: 3, availability: 'detected', scope: 'field' },
  { id: 'recoveryDrive', category: 'driverPerformance', priority: 2, availability: 'detected', scope: 'field' },
  { id: 'consistency', category: 'driverPerformance', priority: 3, availability: 'detected', scope: 'field' },
  { id: 'alternativeStrategy', category: 'pitStrategy', priority: 2, availability: 'detected', scope: 'field' },
  { id: 'postIncidentPace', category: 'mechanical', priority: 1, availability: 'estimated', scope: 'field' },
  { id: 'outperformingGrid', category: 'driverPerformance', priority: 3, availability: 'detected', scope: 'field' },
];

export const triggerById = (id: string) => REPORT_TRIGGERS.find((t) => t.id === id);

// Scales the minimum interval: Low speaks less often, High more
export const FREQUENCY_SCALE: Record<ReporterFrequency, number> = { low: 1.5, normal: 1, high: 0.7 };
