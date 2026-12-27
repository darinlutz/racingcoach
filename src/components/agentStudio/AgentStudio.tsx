'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import ExecutionsTab from './ExecutionsTab';
import GraphBuilder from './GraphBuilder';
import OverviewTab from './OverviewTab';
import PerformanceTab from './PerformanceTab';
import QueueTab from './QueueTab';
import RegistryTab from './RegistryTab';
import TestingLab from './TestingLab';

// Admin > AI Management > Agent Studio (docs/agent-studio.md): the tabs, kept in the address (?tab=, ?execution=) so
// a view can be bookmarked and Live Execution opened from anywhere.

export const STUDIO_TABS = ['overview', 'registry', 'builder', 'live', 'queue', 'history', 'performance', 'lab'] as const;
export type StudioTab = (typeof STUDIO_TABS)[number];

export default function AgentStudio() {
  const { t } = useLanguage();
  const s = t.agentStudio;
  const router = useRouter();
  const params = useSearchParams();
  const tabParam = params.get('tab');
  const tab: StudioTab = (STUDIO_TABS as readonly string[]).includes(tabParam ?? '') ? (tabParam as StudioTab) : 'overview';
  const execution = params.get('execution');
  const workflow = Number(params.get('workflow')) || null;

  const go = useCallback(
    (next: StudioTab, extra: Record<string, string | number | null> = {}) => {
      const q = new URLSearchParams();
      q.set('tab', next);
      for (const [k, v] of Object.entries(extra)) if (v !== null && v !== '') q.set(k, String(v));
      router.replace(`/admin/agent-studio?${q.toString()}`, { scroll: false });
    },
    [router]
  );
  const openExecution = useCallback((id: string) => go('live', { execution: id }), [go]);

  return (
    <div className="mt-6 space-y-4">
      <div className="flex flex-wrap gap-1 rounded-lg border border-border bg-card p-1 text-sm">
        {STUDIO_TABS.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => go(k)}
            className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${tab === k ? 'bg-primary text-white' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}
          >
            {s.tabs[k]}
          </button>
        ))}
      </div>
      {tab === 'overview' && <OverviewTab openExecution={openExecution} />}
      {tab === 'registry' && <RegistryTab />}
      {tab === 'builder' && <GraphBuilder workflowId={workflow} onWorkflow={(id) => go('builder', { workflow: id })} openExecution={openExecution} />}
      {tab === 'live' && <ExecutionsTab mode="live" executionId={execution} onSelect={(id) => go('live', { execution: id })} />}
      {tab === 'queue' && <QueueTab openExecution={openExecution} />}
      {tab === 'history' && <ExecutionsTab mode="history" executionId={execution} onSelect={(id) => go('history', { execution: id })} />}
      {tab === 'performance' && <PerformanceTab />}
      {tab === 'lab' && <TestingLab openExecution={openExecution} />}
    </div>
  );
}
