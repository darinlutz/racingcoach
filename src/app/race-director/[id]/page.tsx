import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import RaceView from '@/components/raceDirector/RaceView';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { canUseRaceDirector } from '@/lib/raceDirector/access';
import { isUuid } from '@/lib/raceDirector/store';
import { withReturnTo } from '@/lib/returnTo';
import { getCurrentUser } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = getDictionary(await getLanguage());
  return { title: `${t.nav.raceDirector} | RacingCoach.app` };
}

// One of the driver's races. Its data comes from /api/race-director/races/[id], which only ever answers with their own
export default async function RacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const user = await getCurrentUser();
  if (!user) redirect(withReturnTo('/login', `/race-director/${id}`));
  if (!(await canUseRaceDirector(user))) notFound();
  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-8">
      <RaceView id={id} />
    </div>
  );
}
