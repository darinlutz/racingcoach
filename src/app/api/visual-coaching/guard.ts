import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { NextResponse } from 'next/server';
import { visualCoachingEntitlement, visualCoachingRefusal } from '@/lib/visualCoaching/entitlements';
import { getCurrentUser } from '@/lib/session';
import { getUnits } from '@/lib/unitsServer';

// Who may use Visual Coaching is the Admin page's entitlements (docs/visual-coaching.md, Phase 7; Gold members and
// Admins by default). An Admin's lessons use the Expert Reference Library they can see, anyone else's only published
// references. Anyone without access gets null, which the routes answer as 404. admin: what only an Admin may change
// (the teaching levels); entitlement and settings: what the costly parts check (visualCoachingRefusal)
export async function visualCoachingViewer() {
  const user = await getCurrentUser();
  if (!user) return null;
  const { entitlement, settings } = await visualCoachingEntitlement(user);
  if (!entitlement.access) return null;
  const language = await getLanguage(user);
  return {
    user,
    admin: isAdmin(user.role),
    entitlement,
    settings,
    viewer: { id: user.id, role: user.role },
    language,
    units: await getUnits(user),
    text: getDictionary(language).visualCoaching,
  };
}

// A track key as Track Data has them (letters, digits, spaces and a few marks), else the Phase 1 default
export const cleanTrackKey = (value: string | null, fallback: string) =>
  value && /^[a-z0-9 _.\-]{1,64}$/i.test(value.trim()) ? value.trim().toLowerCase() : fallback;

export const cleanCar = (value: string | null) => (value && value.length <= 120 ? value : null);

type Ctx = NonNullable<Awaited<ReturnType<typeof visualCoachingViewer>>>;

// The answer when the Admin page's entitlements or cost controls refuse one of the costly parts (docs/visual-coaching.md,
// Phase 7): 403 when the member's level doesn't include it, 429 when a monthly allowance or the site's cap is used up,
// with the reason and a message in the driver's language. null when it may go ahead
export async function refusalResponse(ctx: Ctx, kind: 'aiLesson' | 'narration' | 'coach'): Promise<NextResponse | null> {
  const reason = await visualCoachingRefusal(kind, ctx.user, ctx.entitlement, ctx.settings);
  if (!reason) return null;
  return NextResponse.json(
    { error: ctx.text.limits[reason], reason, visualCoachingLimit: true },
    { status: reason === 'notIncluded' ? 403 : 429, headers: { 'Cache-Control': 'private, no-store' } }
  );
}
