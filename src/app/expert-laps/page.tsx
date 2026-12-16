import Link from 'next/link';
import { redirect } from 'next/navigation';
import ExpertLapsManager from '@/components/ExpertLapsManager';
import { listExpertLaps } from '@/lib/expertLaps';
import { listPublishedLaps } from '@/lib/expertReferences/store';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { withReturnTo } from '@/lib/returnTo';
import { canUseExpertLaps } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// The nav bar's Expert Laps page: the Coach page's Expert Laps (src/lib/expertLaps.ts), read only, with a Set
// Target button that copies one into the user's own Target Lap. Silver and Gold members only.
export default async function ExpertLapsPage() {
  const user = await getCurrentUser();
  if (!user) redirect(withReturnTo('/login', '/expert-laps'));
  const dictionary = getDictionary(await getLanguage(user));
  const laps = canUseExpertLaps(user) ? await Promise.all([listExpertLaps(), listPublishedLaps()]) : null;

  return (
    <section className="py-10 px-4">
      <div className="site-container space-y-6">
        <h1 className="text-3xl font-bold bg-gradient-to-r from-primary-strong via-primary to-primary-strong bg-clip-text text-transparent">
          {dictionary.nav.expertLaps}
        </h1>
        {laps ? (
          <ExpertLapsManager expertLaps={laps[0]} published={laps[1]} readOnly />
        ) : (
          <div className="space-y-3 rounded-xl bg-card p-6">
            <p>{dictionary.nav.expertLapsBronze}</p>
            <Link href="/pricing" className="inline-block font-semibold text-primary-strong underline">
              {dictionary.nav.upgradeNow}
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}
