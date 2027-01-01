import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import RaceDirectorTabs from '@/components/raceDirector/RaceDirectorTabs';
import VideoLibrary from '@/components/raceDirector/VideoLibrary';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { canUseRaceDirector } from '@/lib/raceDirector/access';
import { withReturnTo } from '@/lib/returnTo';
import { getCurrentUser } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = getDictionary(await getLanguage());
  return { title: `${t.raceDirector.videos.title} | RacingCoach.app` };
}

// The driver's own uploaded videos. Whoever has AI Race Director; anyone else gets 404
export default async function VideosPage() {
  const user = await getCurrentUser();
  if (!user) redirect(withReturnTo('/login', '/race-director/videos'));
  if (!(await canUseRaceDirector(user))) notFound();
  const t = getDictionary(await getLanguage()).raceDirector;
  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-8">
      <h1 className="mb-6 text-3xl font-bold">{t.title}</h1>
      <RaceDirectorTabs current="videos" />
      <VideoLibrary />
    </div>
  );
}
