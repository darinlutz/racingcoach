// Who has AI Race Director and how long its races are kept, set by an Admin ("SiteSettings" key race_director). Pure.

export const RACE_DIRECTOR_ACCESS = ['off', 'admins', 'gold'] as const;
export type RaceDirectorAccess = (typeof RACE_DIRECTOR_ACCESS)[number];

export type RaceDirectorSettings = {
  access: RaceDirectorAccess;
  // Races older than this are deleted hourly; null (the default): kept until the driver deletes them
  retentionDays: number | null;
};

export const DEFAULT_RACE_DIRECTOR_SETTINGS: RaceDirectorSettings = { access: 'admins', retentionDays: null };
export const RETENTION_DAYS = { min: 30, max: 3650 } as const;

export function parseRaceDirectorSettings(raw: unknown): RaceDirectorSettings {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const days = value.retentionDays;
  return {
    // Anything unreadable is the narrowest that still works
    access: RACE_DIRECTOR_ACCESS.includes(value.access as RaceDirectorAccess) ? (value.access as RaceDirectorAccess) : DEFAULT_RACE_DIRECTOR_SETTINGS.access,
    retentionDays: typeof days === 'number' && Number.isInteger(days) && days >= RETENTION_DAYS.min && days <= RETENTION_DAYS.max ? days : null,
  };
}

export function settingsProblem(raw: unknown): 'access' | 'retentionDays' | null {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!RACE_DIRECTOR_ACCESS.includes(value.access as RaceDirectorAccess)) return 'access';
  if (value.retentionDays !== null && parseRaceDirectorSettings(raw).retentionDays === null) return 'retentionDays';
  return null;
}

export function hasRaceDirector(user: { role: string; membershipLevel: string } | null | undefined, settings: RaceDirectorSettings): boolean {
  if (!user || settings.access === 'off') return false;
  return user.role === 'Admin' || (settings.access === 'gold' && user.membershipLevel === 'Gold');
}
