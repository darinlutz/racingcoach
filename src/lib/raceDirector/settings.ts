// Who has AI Race Director and what it may use, set by an Admin ("SiteSettings" key race_director;
// docs/ai-race-director.md, Administration). Pure: the page, the server and the tests share it.

// Each level has what the ones after it have: opening it to Silver opens it to Gold too
export const RACE_DIRECTOR_ACCESS = ['off', 'admins', 'gold', 'silver', 'all'] as const;
export type RaceDirectorAccess = (typeof RACE_DIRECTOR_ACCESS)[number];
// Which voices a commentary may be spoken with: every one the driver has, all but ElevenLabs', or none
export const RACE_DIRECTOR_VOICES = ['all', 'standard', 'off'] as const;
export type RaceDirectorVoices = (typeof RACE_DIRECTOR_VOICES)[number];
// RacingCoach.app's own mark on a video: none, a card at its end, or also in a corner all the way through
export const RACE_DIRECTOR_BRANDING = ['off', 'closing', 'always'] as const;
export type RaceDirectorBranding = (typeof RACE_DIRECTOR_BRANDING)[number];
// The shorter side of a video. iRacing films no more than 1080
export const VIDEO_LINES = [720, 1080] as const;
export type VideoLines = (typeof VIDEO_LINES)[number];

export type RaceDirectorSettings = {
  access: RaceDirectorAccess;
  // Collectors record races as they're driven
  recording: boolean;
  // Races older than this are deleted hourly; null (the default): kept until the driver deletes them
  retentionDays: number | null;
  timelineQuotaGb: number;
  // One video: how long and how big a picture; and how many a driver makes in any 30 days (null: as many as they like)
  maxMinutes: number;
  maxLines: VideoLines;
  videosPerMonth: number | null;
  branding: RaceDirectorBranding;
  // The video library: how much each driver can keep, how big one video can be, and how long (null: until they delete it)
  videoQuotaGb: number;
  videoMaxMb: number;
  videoDays: number | null;
  commentary: boolean;
  voices: RaceDirectorVoices;
  assessment: boolean;
  // Collectors write every replay command and edit step to their log, which the Admin page's Collector Logs has
  diagnostics: boolean;
};

// As it was before there was a choice, but for who has it
export const DEFAULT_RACE_DIRECTOR_SETTINGS: RaceDirectorSettings = {
  access: 'admins', recording: true, retentionDays: null, timelineQuotaGb: 2, maxMinutes: 30, maxLines: 1080, videosPerMonth: null, branding: 'off',
  videoQuotaGb: 10, videoMaxMb: 2000, videoDays: null, commentary: true, voices: 'all', assessment: true, diagnostics: false,
};
export const RETENTION_DAYS = { min: 30, max: 3650 } as const;
// Every number: its range, and whether it can be left empty
export const SETTING_NUMBERS = {
  retentionDays: { ...RETENTION_DAYS, empty: true },
  timelineQuotaGb: { min: 1, max: 50, empty: false },
  maxMinutes: { min: 1, max: 30, empty: false },
  videosPerMonth: { min: 1, max: 1000, empty: true },
  videoQuotaGb: { min: 1, max: 500, empty: false },
  videoMaxMb: { min: 50, max: 10_000, empty: false },
  videoDays: { ...RETENTION_DAYS, empty: true },
} as const;
export type SettingNumber = keyof typeof SETTING_NUMBERS;
const CHOICES = { access: RACE_DIRECTOR_ACCESS, maxLines: VIDEO_LINES, branding: RACE_DIRECTOR_BRANDING, voices: RACE_DIRECTOR_VOICES } as const;
export type SettingSwitch = 'recording' | 'commentary' | 'assessment' | 'diagnostics';

const objectOf = (raw: unknown) => (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
const numberFits = (key: SettingNumber, value: unknown) => {
  const { min, max, empty } = SETTING_NUMBERS[key];
  return (empty && value === null) || (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max);
};
const fits = (key: keyof RaceDirectorSettings, value: unknown): boolean =>
  key in SETTING_NUMBERS ? numberFits(key as SettingNumber, value)
    : key in CHOICES ? (CHOICES[key as keyof typeof CHOICES] as readonly unknown[]).includes(value)
      : typeof value === 'boolean';
const KEYS = Object.keys(DEFAULT_RACE_DIRECTOR_SETTINGS) as (keyof RaceDirectorSettings)[];

// Anything missing or unreadable is its default
export function parseRaceDirectorSettings(raw: unknown): RaceDirectorSettings {
  const value = objectOf(raw);
  return Object.fromEntries(KEYS.map((key) => [key, fits(key, value[key]) ? value[key] : DEFAULT_RACE_DIRECTOR_SETTINGS[key]])) as RaceDirectorSettings;
}

// The first setting that can't be saved as it is, or null
export function settingsProblem(raw: unknown): keyof RaceDirectorSettings | null {
  const value = objectOf(raw);
  return KEYS.find((key) => !fits(key, value[key])) ?? null;
}

const LEVELS: Record<Exclude<RaceDirectorAccess, 'off'>, readonly string[]> = { admins: [], gold: ['Gold'], silver: ['Gold', 'Silver'], all: ['Gold', 'Silver', 'Bronze'] };
export function hasRaceDirector(user: { role: string; membershipLevel: string } | null | undefined, settings: Pick<RaceDirectorSettings, 'access'>): boolean {
  if (!user || settings.access === 'off') return false;
  return user.role === 'Admin' || LEVELS[settings.access].includes(user.membershipLevel);
}

export const maxSeconds = (settings: Pick<RaceDirectorSettings, 'maxMinutes'>) => settings.maxMinutes * 60;
// Planning lands near the length asked for, not on it, so scenes may come to a tenth more (DirectorLimits in the collector
// has the same), and the finished video has its closing pictures after them
export const LENGTH_SLACK = 1.1;
const CLOSING_SECONDS = 30;
export const tooLong = (sceneSeconds: number, settings: Pick<RaceDirectorSettings, 'maxMinutes'>) => sceneSeconds > maxSeconds(settings) * LENGTH_SLACK;
export const videoTooLong = (seconds: number, settings: Pick<RaceDirectorSettings, 'maxMinutes'>) => tooLong(seconds - CLOSING_SECONDS, settings);
// A few lines over is how encoders round
export const tooManyLines = (width: number, height: number, settings: Pick<RaceDirectorSettings, 'maxLines'>) => Math.min(width, height) > settings.maxLines + 16;

// What the collector goes by (GET /api/collector/me)
export type CollectorLimits = { recording: boolean; maxSeconds: number; maxLines: VideoLines; branding: RaceDirectorBranding; diagnostics: boolean };
export const collectorLimits = (s: RaceDirectorSettings): CollectorLimits => ({ recording: s.recording, maxSeconds: maxSeconds(s), maxLines: s.maxLines, branding: s.branding, diagnostics: s.diagnostics });
