'use client';

import { useState, type ReactNode } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import LiveRadio from './LiveRadio';

// The Live Racing page's tabs: Live Timing (the maps, leaderboards and inputs) and Live Radio (docs/live-radio.md),
// shown only to accounts Live Radio is rolled out to. Both stay mounted, so a radio conversation carries on while the
// driver looks at the timing, and the timing keeps its maps and polling while the radio is open. ?tab=radio opens it.
export default function LiveRacingTabs({ timing, radio, initialTab }: { timing: ReactNode; radio: boolean; initialTab: 'timing' | 'radio' }) {
  const { t } = useLanguage();
  const [tab, setTab] = useState<'timing' | 'radio'>(radio ? initialTab : 'timing');
  if (!radio) return <>{timing}</>;

  const select = (next: 'timing' | 'radio') => {
    setTab(next);
    window.history.replaceState(null, '', next === 'radio' ? '?tab=radio' : window.location.pathname);
  };

  return (
    <>
      <div className="flex flex-wrap gap-4 border-b border-border" role="tablist">
        {(['timing', 'radio'] as const).map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={tab === name}
            onClick={() => select(name)}
            className={`border-b-2 px-6 py-3 font-semibold transition-colors ${
              tab === name ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.liveRadio.tabs[name]}
          </button>
        ))}
      </div>
      <div hidden={tab !== 'timing'}>{timing}</div>
      <div hidden={tab !== 'radio'}>
        <LiveRadio active={tab === 'radio'} />
      </div>
    </>
  );
}
