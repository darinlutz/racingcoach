import { NextResponse } from 'next/server';
import { ABUSE_LIMITS, limitReached, recordAttempt } from '@/lib/abuseGuards';
import { fmt } from '@/lib/i18n/languages';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { OwnMemoryError } from '@/lib/memory/myMemories';
import { OWN_MEMORY_LIMITS } from '@/lib/memory/myMemoriesRules';
import { getCurrentUser } from '@/lib/session';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import type { User } from '@/lib/users';

// Shared by My Memories' routes (/api/account/ai-memory/memories and .../[id]): the signed-in user, their messages,
// and how OwnMemoryError codes are answered. The user always comes from the session, never the request.

const STATUS: Record<OwnMemoryError['code'], number> = {
  notOptedIn: 403,
  memoryOff: 403,
  limitReached: 409,
  notFound: 404,
  secret: 422,
  conflict: 409,
  badContent: 400,
};

type Text = ReturnType<typeof getDictionary>['aiMemory'];

// An error's message with its {limit} and {max} filled in
export const errorText = (t: Text, code: keyof Text['memoryErrors']) => fmt(t.memoryErrors[code], { limit: OWN_MEMORY_LIMITS.perUser, max: OWN_MEMORY_LIMITS.content });

export async function signedIn(): Promise<{ user: User; t: Text } | NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: getDictionary(await getLanguage(null)).aiMemory.errors.logIn }, { status: 401 });
  return { user, t: getDictionary(user.preferredLanguage).aiMemory };
}

// Adding or changing one: AI features on, and the hourly limit
export async function writeAllowed(user: User, t: Text): Promise<NextResponse | null> {
  if (!(await getEnableAiFeatures())) return NextResponse.json({ error: t.errors.aiFeaturesDisabled, code: 'aiFeaturesDisabled' }, { status: 403 });
  const key = `ownMemory:${user.id}`;
  if (limitReached(key, ABUSE_LIMITS.ownMemoryWritesPerUser)) return NextResponse.json({ error: errorText(t, 'tooMany'), code: 'tooMany' }, { status: 429 });
  recordAttempt(key);
  return null;
}

export function failure(error: unknown, t: Text, what: string): NextResponse {
  if (error instanceof OwnMemoryError) return NextResponse.json({ error: errorText(t, error.code), code: error.code }, { status: STATUS[error.code] });
  console.error(`My Memories ${what} error:`, error);
  return NextResponse.json({ error: errorText(t, 'failed') }, { status: 500 });
}
