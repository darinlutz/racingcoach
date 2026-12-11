'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import type { CatalogCar, CatalogTrackEntry, ReferenceView } from '@/lib/expertReferences/store';
import type { IdMapping } from '@/lib/expertReferences/iracingIdRules';
import ImportDiagnostics from './ImportDiagnostics';
import ImportExpertLap from './ImportExpertLap';
import ImportHistory from './ImportHistory';
import ProviderSettings from './ProviderSettings';
import ReferenceAnalysis from './ReferenceAnalysis';
import LiveTargetToggle from './LiveTargetToggle';
import ReferenceLibrary from './ReferenceLibrary';
import { api, errorText, secondaryButton } from './shared';

// Admin > Expert References (docs/expert-references.md): six tabs over one library. The library and the catalog (Car
// Data's cars, Track Data's tracks) load once and are shared; the tab is kept in the URL (?tab=) so a reload stays put.

export type Catalog = { cars: CatalogCar[]; tracks: CatalogTrackEntry[]; simulators: string[]; iracingIds?: IdMapping[] };
const TABS = ['library', 'import', 'analysis', 'history', 'providers', 'diagnostics'] as const;
export type Tab = (typeof TABS)[number];

export default function ExpertReferenceWorkspace() {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.expertReferences;
  const [tab, setTab] = useState<Tab>('library');
  const [references, setReferences] = useState<ReferenceView[] | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<{ a: string | null; b: string | null }>({ a: null, b: null });

  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('tab');
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the tab in the address, read after hydration
    if (fromUrl && (TABS as readonly string[]).includes(fromUrl)) setTab(fromUrl as Tab);
  }, []);
  const go = (next: Tab) => {
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url);
  };

  const reload = useCallback(async () => {
    const [refs, cat] = await Promise.all([api<{ references: ReferenceView[] }>('/api/admin/expert-references'), api<Catalog>('/api/admin/expert-references/catalog')]);
    if (!refs.ok) setError(errorText(t, fmt, refs));
    else {
      setError(null);
      setReferences(refs.data.references);
    }
    if (cat.ok) setCatalog(cat.data);
  }, [t, fmt]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the library and catalog once
    void reload();
  }, [reload]);

  const replace = (ref: ReferenceView) => setReferences((list) => (list ? list.map((r) => (r.id === ref.id ? ref : r)) : list));
  const open = (a: string, b: string | null = null) => {
    setAnalysis({ a, b });
    go('analysis');
  };

  return (
    <div className="mt-6">
      <div role="tablist" className="flex flex-wrap gap-1 border-b border-border">
        {TABS.map((id) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            onClick={() => go(id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold transition-colors ${tab === id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            {t.tabs[id]}
          </button>
        ))}
      </div>
      <div className="mt-5">
        {error && (
          <div className="mb-4 flex items-center gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-600">
            {error}
            <button type="button" className={secondaryButton} onClick={() => void reload()}>
              {t.retry}
            </button>
          </div>
        )}
        {tab === 'library' && (
          <div className="space-y-4">
            <LiveTargetToggle />
            <ReferenceLibrary references={references} catalog={catalog} onChanged={replace} onReload={reload} onOpen={open} />
          </div>
        )}
        {tab === 'import' && <ImportExpertLap catalog={catalog} onImported={() => void reload()} onOpenReference={(id) => open(id)} />}
        {tab === 'analysis' && <ReferenceAnalysis references={references ?? []} selection={analysis} onSelect={setAnalysis} />}
        {tab === 'history' && <ImportHistory onOpenReference={(id) => open(id)} />}
        {tab === 'providers' && <ProviderSettings />}
        {tab === 'diagnostics' && <ImportDiagnostics />}
      </div>
    </div>
  );
}
