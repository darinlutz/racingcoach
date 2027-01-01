import { Download } from 'lucide-react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { buttonVariants } from '@/components/Button';
import VideoPlayer from '@/components/raceDirector/VideoPlayer';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { readShared } from '@/lib/raceDirector/videoStore';

type Props = { params: Promise<{ token: string }> };

// Never the video's name: whoever is sent the address sees only what this page is until they open it
export async function generateMetadata(): Promise<Metadata> {
  const t = getDictionary(await getLanguage());
  return { title: `${t.raceDirector.watch.title} | RacingCoach.app`, robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

// A video its driver made a link to (docs/ai-race-director.md, Video library and sharing), for anyone who has the link.
// It never says whose it is; 404 once the link is stopped or has run out
export default async function WatchPage({ params }: Props) {
  const { token } = await params;
  const video = await readShared(token, true);
  if (!video) notFound();
  const text = getDictionary(await getLanguage()).raceDirector.watch;
  const src = `/api/watch/${token}/file`;
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <h1 className="mb-4 break-words text-2xl font-bold">{video.name}</h1>
      <VideoPlayer src={src} label={video.name} error={text.error} width={video.width} height={video.height} />
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{text.note}</p>
        {video.download && <a href={`${src}?download`} className={buttonVariants({ variant: 'outline' })}><Download className="size-4" aria-hidden />{text.download}</a>}
      </div>
    </div>
  );
}
