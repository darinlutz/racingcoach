'use client';

import Link from 'next/link';
import { useLanguage } from '@/components/LanguageProvider';

// Races and Videos, the two halves of AI Race Director's pages
export default function RaceDirectorTabs({ current }: { current: 'races' | 'videos' }) {
  const text = useLanguage().t.raceDirector.videos;
  return (
    <nav aria-label={text.tabsLabel} className="mb-6 flex gap-6 border-b border-border">
      {([['races', '/race-director'], ['videos', '/race-director/videos']] as const).map(([key, href]) => (
        <Link key={key} href={href} aria-current={key === current ? 'page' : undefined} className={`-mb-px border-b-2 px-1 pb-2 font-semibold ${key === current ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>{text[key]}</Link>
      ))}
    </nav>
  );
}
