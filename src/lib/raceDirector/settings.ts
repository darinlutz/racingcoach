// Who has AI Race Director and how long its races are kept, set by an Admin ("SiteSettings" key race_director). Pure.

export const RACE_DIRECTOR_ACCESS = ['off', 'admins', 'gold'] as const;
export type RaceDirectorAccess = (typeof RACE_DIRECTOR_ACCESS)[number];

export type RaceDirectorSettings = {
  access: RaceDirectorAccess;
  // Races older than this are deleted hourly; null (the default): kept until the driver deletes them
  retentionDays: number | null;
  // The video library: how much each driver can keep, how big one video can be, and how long (null: until they delete it)
  videoQuotaGb: number;
  videoMaxMb: number;
  videoDays: number | null;
};

export const DEFAULT_RACE_DIRECTOR_SETTINGS: RaceDirectorSettings = { access: 'admins', retentionDays: null, videoQuotaGb: 10, videoMaxMb: 2000, videoDays: null };
export const RETENTION_DAYS = { min: 30, max: 3650 } as const;
export const VIDEO_QUOTA_GB = { min: 1, max: 500 } as const;
export const VIDEO_MAX_MB = { min: 50, max: 10_000 } as const;

const whole = (value: unknown, { min, max }: { min: number; max: number }): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null;

export function parseRaceDirectorSettings(raw: unknown): RaceDirectorSettings {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    // Anything unreadable is the narrowest that still works
    access: RACE_DIRECTOR_ACCESS.includes(value.access as RaceDirectorAccess) ? (value.access as RaceDirectorAccess) : DEFAULT_RACE_DIRECTOR_SETTINGS.access,
    retentionDays: whole(value.retentionDays, RETENTION_DAYS),
    videoQuotaGb: whole(value.videoQuotaGb, VIDEO_QUOTA_GB) ?? DEFAULT_RACE_DIRECTOR_SETTINGS.videoQuotaGb,
    videoMaxMb: whole(value.videoMaxMb, VIDEO_MAX_MB) ?? DEFAULT_RACE_DIRECTOR_SETTINGS.videoMaxMb,
    videoDays: whole(value.videoDays, RETENTION_DAYS),
  };
}

export function settingsProblem(raw: unknown): keyof RaceDirectorSettings | null {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!RACE_DIRECTOR_ACCESS.includes(value.access as RaceDirectorAccess)) return 'access';
  for (const key of ['retentionDays', 'videoDays'] as const) if (value[key] !== null && whole(value[key], RETENTION_DAYS) === null) return key;
  if (whole(value.videoQuotaGb, VIDEO_QUOTA_GB) === null) return 'videoQuotaGb';
  if (whole(value.videoMaxMb, VIDEO_MAX_MB) === null) return 'videoMaxMb';
  return null;
}

export function hasRaceDirector(user: { role: string; membershipLevel: string } | null | undefined, settings: RaceDirectorSettings): boolean {
  if (!user || settings.access === 'off') return false;
  return user.role === 'Admin' || (settings.access === 'gold' && user.membershipLevel === 'Gold');
}
