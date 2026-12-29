import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import MyDashboard from '@/components/MyDashboard';
import { readDashboard } from '@/lib/dashboard';
import { readDriverRatingView } from '@/lib/driverRating/view';
import { readLatestProgressNote } from '@/lib/progressNotes/progressNote';
import { canUseVisualCoachingNow } from '@/lib/visualCoaching/entitlements';
import { readVisualCoachingSummary } from '@/lib/visualCoaching/progressStore';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { getProfilePictureVersion } from '@/lib/profilePictures';
import { withReturnTo } from '@/lib/returnTo';
import { getCurrentUser } from '@/lib/session';
import { getShowPricing } from '@/lib/siteSettings';
import { canBuyAnything } from '@/lib/users';
import 'flag-icons/css/flag-icons.min.css';
import './dashboard.css';

export async function generateMetadata(): Promise<Metadata> {
  const t = getDictionary(await getLanguage());
  return { title: `${t.nav.myDashboard} | RacingCoach.app` };
}

// The nav bar's My Dashboard, for signed-in users only and only ever about the session's own account: it takes no
// user ID. Reading the session makes it dynamic, so it's rendered for each visit and never cached between users.
export default async function MyDashboardPage() {
  const user = await getCurrentUser();
  if (!user) redirect(withReturnTo('/login', '/my-dashboard'));
  // The Driver Rating is read from its precomputed state; a failure there never stops the rest of the page.
  // Visual Coaching's card is for Gold members and Admins, like its page; read from stored rows only
  const [data, showPricing, pictureVersion, driverRating, progressNote, visualCoaching] = await Promise.all([
    readDashboard(user),
    getShowPricing(),
    getProfilePictureVersion(user.id),
    readDriverRatingView(user).catch((error) => {
      console.error('Driver Rating view failed:', error);
      return null;
    }),
    readLatestProgressNote(user.id).catch((error) => {
      console.error('Progress note failed:', error);
      return null;
    }),
    (await canUseVisualCoachingNow(user))
      ? readVisualCoachingSummary(user.id).catch((error) => {
          console.error('Visual Coaching summary failed:', error);
          return null;
        })
      : null,
  ]);
  return <MyDashboard user={user} data={data} viewPlans={showPricing && canBuyAnything(user)} pictureVersion={pictureVersion} driverRating={driverRating} progressNote={progressNote} visualCoaching={visualCoaching} />;
}
