import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { getUnits } from '@/lib/unitsServer';

// Visual Coaching is an Admin preview in Phase 1 (docs/visual-coaching.md): its lessons use the Expert Reference
// Library, which only Admins can see. Anyone else gets null, which the routes answer as 404, like every Admin route
export async function visualCoachingViewer() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return null;
  const language = await getLanguage(user);
  return {
    user,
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
