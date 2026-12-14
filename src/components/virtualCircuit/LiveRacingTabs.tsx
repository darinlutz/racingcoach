'use client';

import { useEffect, useState, type ComponentProps } from 'react';
import dynamic from 'next/dynamic';
import { Box, Map as MapIcon } from 'lucide-react';
import LiveRacing from '@/components/LiveRacing';
import { useLanguage } from '@/components/LanguageProvider';
import { createLiveCarsStore } from './liveCarsStore';

// The Live Racing page's two tabs: Live Timing & Maps (LiveRacing, unchanged) and the 3D Virtual Circuit
// (docs/virtual-circuit.md). Live Racing stays mounted while the 3D tab is shown, so its polling, Race Announcers,
// Driver Radio and video carry on, and it hands its cars to the 3D tab (the live cars store); the 3D tab is mounted
// only while it's shown, so leaving it gives its GPU memory back. The tab picked is kept in the browser.

const VirtualCircuitTab = dynamic(() => import('./VirtualCircuitTab'), { ssr: false });

type Tab = 'live' | 'virtual';
const TAB_KEY = 'liveRacing.tab';

export default function LiveRacingTabs(props: Omit<ComponentProps<typeof LiveRacing>, 'onLiveTracks' | 'onCameraCue'>) {
  const { t } = useLanguage();
  const [store] = useState(createLiveCarsStore);
  const [tab, setTab] = useState<Tab>('live');
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (localStorage.getItem(TAB_KEY) === 'virtual') setTab('virtual');
    } catch {
      // no storage: the first tab
    }
  }, []);
  const pick = (next: Tab) => {
    setTab(next);
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      // kept for this visit only
    }
  };
  const tabs: { id: Tab; label: string; icon: typeof MapIcon }[] = [
    { id: 'live', label: t.virtualCircuit.tabs.live, icon: MapIcon },
    { id: 'virtual', label: t.virtualCircuit.tabs.virtual, icon: Box },
  ];
  return (
    <div className="space-y-4">
      <div role="tablist" aria-label={t.virtualCircuit.tabs.label} className="flex gap-1 border-b border-border">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`live-racing-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`live-racing-panel-${id}`}
            onClick={() => pick(id)}
            data-track={`live-racing-tab-${id}`}
            className={`-mb-px inline-flex items-center gap-2 border-b-2 px-4 py-2 text-sm font-semibold transition-colors ${
              tab === id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            <Icon size={16} aria-hidden />
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="live-racing-panel-live" aria-labelledby="live-racing-tab-live" hidden={tab !== 'live'}>
        <LiveRacing {...props} onLiveTracks={store.publish} onCameraCue={store.setCue} />
      </div>
      {tab === 'virtual' && (
        <div role="tabpanel" id="live-racing-panel-virtual" aria-labelledby="live-racing-tab-virtual">
          <VirtualCircuitTab store={store} />
        </div>
      )}
    </div>
  );
}
