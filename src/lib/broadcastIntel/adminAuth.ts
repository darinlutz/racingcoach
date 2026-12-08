import { NextResponse } from 'next/server';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import type { User } from '@/lib/users';

// Admin > Broadcast Intelligence's routes: the Admin role only; anyone else gets a 404, like the Admin page, so the
// routes' existence isn't advertised. Their errors come from the dictionaries (broadcastIntel.errors).
export async function intelAdmin(): Promise<{ user: User; t: ReturnType<typeof getDictionary>['broadcastIntel']['errors'] } | { response: NextResponse }> {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) {
    return { response: NextResponse.json({ error: getDictionary(user?.preferredLanguage ?? 'en').api.adminOnly }, { status: 404 }) };
  }
  return { user, t: getDictionary(user.preferredLanguage).broadcastIntel.errors };
}

export const NO_STORE = { 'Cache-Control': 'private, no-store' };
