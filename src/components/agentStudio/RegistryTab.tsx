'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import type { AgentConfig } from '@/lib/agentStudio/agentConfig';
import type { CatalogAgent } from '@/lib/agentStudio/catalog';
import { PRIORITIES, PRIORITY_LABELS } from '@/lib/agentStudio/types';
import { api, card, fmtMs, fmtUsd, heading, input, primaryButton } from './flow';

// Agent Registry: every agent RacingCoach has, by department, and the configuration of each (a new version per
// save; executions keep the version they started with). What an agent may touch is fixed in code and only shown.

type Agent = CatalogAgent & {
  version: number;
  config: AgentConfig;
  updatedAt: string | null;
  stats: { runs: number; failed: number; successRate: number | null; p50Ms: number | null; costUsd: number; lastRunAt: string | null } | null;
};
type Registry = { agents: Agent[]; models: string[]; localModels: string[]; departments: { id: string; label: string }[] };

export default function RegistryTab() {
  const { t } = useLanguage();
  const s = t.agentStudio.registry;
  const [data, setData] = useState<Registry | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => api<Registry>('/api/admin/agent-studio/agents').then(setData).catch((e: Error) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);

  const agents = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (data?.agents ?? []).filter((a) => !q || `${a.name} ${a.role} ${a.id}`.toLowerCase().includes(q));
  }, [data, filter]);

  if (error && !data) return <p className="text-sm text-red-500">{error}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">{t.agentStudio.loading}</p>;
  const current = data.agents.find((a) => a.id === selected) ?? null;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
      <div className="space-y-4">
        <input className={input} placeholder={s.search} value={filter} onChange={(e) => setFilter(e.target.value)} />
        {data.departments.map((d) => {
          const list = agents.filter((a) => a.department === d.id);
          if (!list.length) return null;
          return (
            <div key={d.id} className={card}>
              <h3 className={heading}>{t.agentStudio.departments[d.id as keyof typeof t.agentStudio.departments] ?? d.label}</h3>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {list.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setSelected(a.id)}
                    className={`rounded-lg border p-3 text-left transition-colors ${selected === a.id ? 'border-primary bg-primary/5' : 'border-border hover:bg-secondary'}`}
                  >
                    <div className="flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${a.config.enabled ? 'bg-green-500' : 'bg-slate-400'}`} />
                      <span className="font-semibold text-foreground">{a.name}</span>
                      <span className="ml-auto text-[10px] uppercase tracking-wider text-muted-foreground">{s.kinds[a.kind]}</span>
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{a.role}</div>
                    <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
                      <span>{s.integrations[a.integration]}</span>
                      <span>v{a.version}</span>
                      {a.stats && <span>{a.stats.runs} {s.runs} · {a.stats.successRate == null ? '—' : `${Math.round(a.stats.successRate * 100)}%`}</span>}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div>{current ? <AgentEditor key={`${current.id}:${current.version}`} agent={current} models={data.models} localModels={data.localModels} onSaved={load} /> : <div className={`${card} text-sm text-muted-foreground`}>{s.pick}</div>}</div>
    </div>
  );
}

function AgentEditor({ agent, models, localModels, onSaved }: { agent: Agent; models: string[]; localModels: string[]; onSaved: () => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.registry;
  const [config, setConfig] = useState<AgentConfig>(agent.config);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [versions, setVersions] = useState<{ version: number; note: string; created_at: string }[]>([]);
  const set = <K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) => setConfig((c) => ({ ...c, [key]: value }));
  const usesModel = agent.kind === 'llm';

  useEffect(() => {
    api<{ versions: { version: number; note: string; created_at: string }[] }>(`/api/admin/agent-studio/agents/${agent.id}`).then((d) => setVersions(d.versions)).catch(() => {});
  }, [agent.id, agent.version]);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await api(`/api/admin/agent-studio/agents/${agent.id}`, { method: 'PUT', json: { config, note } });
      setMessage(s.saved);
      setNote('');
      onSaved();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const num = (key: 'timeoutMs' | 'maxRetries' | 'maxIterations' | 'maxCostUsd' | 'concurrency', step = 1) => (
    <label className="block text-xs text-muted-foreground">
      {s.fields[key]}
      <input type="number" step={step} className={input} value={config[key]} onChange={(e) => set(key, Number(e.target.value))} />
    </label>
  );

  return (
    <div className={`${card} space-y-4 lg:sticky lg:top-4`}>
      <div>
        <h3 className="text-lg font-bold text-foreground">{agent.name}</h3>
        <p className="text-sm text-muted-foreground">{agent.description}</p>
      </div>
      <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1 text-xs">
        <dt className="text-muted-foreground">{s.id}</dt><dd className="font-mono text-foreground">{agent.id}</dd>
        <dt className="text-muted-foreground">{s.source}</dt><dd className="font-mono text-foreground break-all">{agent.source}</dd>
        <dt className="text-muted-foreground">{s.aiFeature}</dt><dd className="text-foreground">{agent.aiFeature ?? '—'}</dd>
        <dt className="text-muted-foreground">{s.tools}</dt><dd className="text-foreground">{agent.tools.join(', ') || '—'}</dd>
        <dt className="text-muted-foreground">{s.knowledge}</dt><dd className="text-foreground">{agent.knowledge.join(', ') || '—'}</dd>
        <dt className="text-muted-foreground">{s.capabilities}</dt><dd className="text-foreground">{agent.capabilities.join(', ') || '—'}</dd>
        <dt className="text-muted-foreground">{s.status}</dt><dd className="text-foreground">{s.statuses[agent.status]}</dd>
        {agent.stats && (
          <>
            <dt className="text-muted-foreground">{s.measured}</dt>
            <dd className="text-foreground">{agent.stats.runs} {s.runs}, {agent.stats.failed} {s.failed}, p50 {fmtMs(agent.stats.p50Ms)}, {fmtUsd(agent.stats.costUsd)}</dd>
          </>
        )}
      </dl>
      <p className="rounded-md bg-secondary p-2 text-xs text-muted-foreground">{agent.integration === 'orchestrated' ? s.orchestratedHint : s.directHint}</p>

      <div className="space-y-3 border-t border-border pt-3">
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input type="checkbox" checked={config.enabled} onChange={(e) => set('enabled', e.target.checked)} /> {s.fields.enabled}
        </label>
        {usesModel && (
          <>
            <label className="block text-xs text-muted-foreground">
              {s.fields.primaryModel}
              <select className={input} value={config.primaryModel ?? ''} onChange={(e) => set('primaryModel', e.target.value || null)}>
                <option value="">{s.featureDefault}</option>
                {models.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <label className="block text-xs text-muted-foreground">
              {s.fields.fallbackModels}
              <select multiple className={`${input} h-24`} value={config.fallbackModels} onChange={(e) => set('fallbackModels', [...e.target.selectedOptions].map((o) => o.value).slice(0, 3))}>
                {models.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <label className="block text-xs text-muted-foreground">
              {s.fields.executionPreference}
              <select className={input} value={config.executionPreference} onChange={(e) => set('executionPreference', e.target.value as AgentConfig['executionPreference'])}>
                <option value="auto">{s.preferences.auto}</option>
                <option value="cloud">{s.preferences.cloud}</option>
              </select>
            </label>
            {localModels.length > 0 && <p className="text-[11px] text-muted-foreground">{s.localModels}: {localModels.join(', ')}</p>}
            <label className="block text-xs text-muted-foreground">
              {s.fields.temperature}
              <input type="number" step={0.1} min={0} max={1.5} className={input} value={config.temperature ?? ''} placeholder={s.featureDefault} onChange={(e) => set('temperature', e.target.value === '' ? null : Number(e.target.value))} />
            </label>
          </>
        )}
        <label className="block text-xs text-muted-foreground">
          {s.fields.priority}
          <select className={input} value={config.priority} onChange={(e) => set('priority', Number(e.target.value) as AgentConfig['priority'])}>
            {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          {num('timeoutMs', 1000)}
          {num('maxRetries')}
          {num('maxIterations')}
          {num('maxCostUsd', 0.05)}
          {num('concurrency')}
        </div>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input type="checkbox" checked={config.requiresApproval} onChange={(e) => set('requiresApproval', e.target.checked)} /> {s.fields.requiresApproval}
        </label>
        {usesModel && (
          <label className="block text-xs text-muted-foreground">
            {s.fields.instructions}
            <textarea rows={4} maxLength={4000} className={input} value={config.instructions} onChange={(e) => set('instructions', e.target.value)} />
            <span className="text-[11px]">{s.instructionsHint}</span>
          </label>
        )}
        <label className="block text-xs text-muted-foreground">
          {s.fields.notes}
          <textarea rows={2} maxLength={2000} className={input} value={config.notes} onChange={(e) => set('notes', e.target.value)} />
        </label>
        <label className="block text-xs text-muted-foreground">
          {s.versionNote}
          <input className={input} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="flex items-center gap-3">
          <button type="button" className={primaryButton} disabled={saving} onClick={save}>{s.save}</button>
          {message && <span className="text-xs text-muted-foreground">{message}</span>}
        </div>
      </div>

      {versions.length > 0 && (
        <div className="border-t border-border pt-3">
          <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{s.versions}</h4>
          <ul className="mt-2 space-y-1 text-xs">
            {versions.map((v) => (
              <li key={v.version} className="text-foreground">v{v.version} · {new Date(v.created_at).toLocaleString()} {v.note && <span className="text-muted-foreground">· {v.note}</span>}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
