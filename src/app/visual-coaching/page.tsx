import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import VisualCoaching from '@/components/visualCoaching/VisualCoaching';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { withReturnTo } from '@/lib/returnTo';
import { isAdmin } from '@/lib/roles';
import { visualCoachingEntitlement } from '@/lib/visualCoaching/entitlements';
import { getCurrentUser } from '@/lib/session';
import { getEnableAiFeatures } from '@/lib/siteSettings';

export async function generateMetadata(): Promise<Metadata> {
  const t = getDictionary(await getLanguage());
  return { title: `${t.nav.visualCoaching} | RacingCoach.app` };
}

// Visual Coaching: whoever the Admin page's entitlements let in (Gold members and Admins by default, docs/visual-coaching.md). Anyone else gets 404.
export default async function VisualCoachingPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect(withReturnTo('/login', '/visual-coaching'));
  const { entitlement } = await visualCoachingEntitlement(user);
  if (!entitlement.access) notFound();
  const admin = isAdmin(user.role);
  const t = getDictionary(await getLanguage()).visualCoaching;
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-8">
      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-3xl font-bold">{t.title}</h1>
          {admin && <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-500">{t.preview}</span>}
        </div>
        <p className="mt-2 max-w-3xl text-muted-foreground">{t.intro}</p>
        <p className="mt-1 max-w-3xl text-xs text-muted-foreground">{t.previewNote}</p>
      </header>
      <VisualCoaching aiEnabled={(await getEnableAiFeatures()) && entitlement.aiLessons} coach={entitlement.coach} admin={admin} initialTab={(await searchParams).tab} />
    </div>
  );
}
