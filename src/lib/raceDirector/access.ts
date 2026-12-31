// Who may use AI Race Director, on the server: the settings in "SiteSettings" key race_director, cached 30 s, and the
// checks every page and route starts with.

import { query } from '../db';
import { getCurrentUser } from '../session';
import { ensureUserSchema, getUserById, type User } from '../users';
import { authenticateCollector } from '../collectorKeys';
import { DEFAULT_RACE_DIRECTOR_SETTINGS, hasRaceDirector, parseRaceDirectorSettings, type RaceDirectorSettings } from './settings';

const KEY = 'race_director';
const CACHE_MS = 30_000;
// On globalThis, as Next.js gives pages and routes their own copy of this module
const shared = globalThis as typeof globalThis & { __raceDirectorSettings?: { at: number; value: RaceDirectorSettings } | null };

export async function readRaceDirectorSettings(): Promise<RaceDirectorSettings> {
  const cache = shared.__raceDirectorSettings;
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  await ensureUserSchema();
  const [row] = await query<{ value: string }>('SELECT value FROM racingcoach."SiteSettings" WHERE key = $1', [KEY]);
  let value = DEFAULT_RACE_DIRECTOR_SETTINGS;
  try {
    if (row) value = parseRaceDirectorSettings(JSON.parse(row.value));
  } catch {
    // unreadable: the defaults
  }
  shared.__raceDirectorSettings = { at: Date.now(), value };
  return value;
}

export async function saveRaceDirectorSettings(raw: unknown, actorId: number): Promise<RaceDirectorSettings> {
  const value = parseRaceDirectorSettings(raw);
  await ensureUserSchema();
  await query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [KEY, JSON.stringify(value), actorId]
  );
  shared.__raceDirectorSettings = { at: Date.now(), value };
  return value;
}

export async function canUseRaceDirector(user: Pick<User, 'role' | 'membershipLevel'> | null): Promise<boolean> {
  return user ? hasRaceDirector(user, await readRaceDirectorSettings()) : false;
}

// The signed-in user when they may use it, else null: the page and its routes then answer 404
export async function raceDirectorUser(): Promise<User | null> {
  const user = await getCurrentUser();
  return (await canUseRaceDirector(user)) ? user : null;
}

// The upload key's user, for the collector's routes
export async function raceDirectorCollector(request: Request): Promise<{ user: User } | { status: 401 | 403 }> {
  const userId = await authenticateCollector(request);
  const user = userId === null ? null : await getUserById(userId);
  if (!user) return { status: 401 };
  return (await canUseRaceDirector(user)) ? { user } : { status: 403 };
}
