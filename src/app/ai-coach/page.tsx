import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import AiCoachChat from '@/components/AiCoachChat';
import { coachHistory } from '@/lib/aiCoach';
import { avatarOffer } from '@/lib/avatars/store';
import { getDictionary } from '@/lib/i18n/server';
import { withReturnTo } from '@/lib/returnTo';
import { canUseExpertLaps } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { getEnableAiFeatures } from '@/lib/siteSettings';

export default async function AiCoachPage() {
  const user = await getCurrentUser();
  if (!user) redirect(withReturnTo('/login', '/ai-coach'));
  if (!(await getEnableAiFeatures())) notFound();
  const t = getDictionary(user.preferredLanguage);
  return (
    <section className="px-4 py-10">
      <div className="site-container space-y-6">
        <h1 className="text-3xl font-bold text-primary-strong">{t.nav.aiCoach}</h1>
        {canUseExpertLaps(user) ? (
          <AiCoachChat key={user.id} history={await coachHistory(user.id)} avatarOffer={await avatarOffer(user, 'raceCoach')} />
        ) : (
          <div className="space-y-3 rounded-xl bg-card p-6">
            <p>{t.coachChat.bronze}</p>
            <Link href="/pricing" className="inline-block font-semibold text-primary-strong underline">
              {t.nav.upgradeNow}
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}
