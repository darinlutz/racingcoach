import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import RaceDirectorTabs from '@/components/raceDirector/RaceDirectorTabs';
import RaceList from '@/components/raceDirector/RaceList';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { canUseRaceDirector } from '@/lib/raceDirector/access';
import { withReturnTo } from '@/lib/returnTo';
import { getCurrentUser } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = getDictionary(await getLanguage());
  return { title: `${t.nav.raceDirector} | RacingCoach.app` };
}

// AI Race Director (docs/ai-race-director.md): the driver's recorded races. Whoever the Admin page's setting lets in,
// Admins only by default; anyone else gets 404
export default async function RaceDirectorPage() {
  const user = await getCurrentUser();
  if (!user) redirect(withReturnTo('/login', '/race-director'));
  if (!(await canUseRaceDirector(user))) notFound();
  const t = getDictionary(await getLanguage()).raceDirector;
  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-8">
      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-3xl font-bold">{t.title}</h1>
          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-500">{t.preview}</span>
        </div>
        <p className="mt-2 max-w-3xl text-muted-foreground">{t.intro}</p>
        <p className="mt-1 max-w-3xl text-xs text-muted-foreground">{t.introNote}</p>
      </header>
      <RaceDirectorTabs current="races" />
      <RaceList />
    </div>
  );
}
