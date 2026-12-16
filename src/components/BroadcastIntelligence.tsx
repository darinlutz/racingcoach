'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import TracksideReporterAdmin from '@/components/TracksideReporterAdmin';
import { AI_MODELS } from '@/lib/aiModelList';
import { EVENT_TYPES, ROLLOUTS, type BroadcastIntelSettings, type Personality } from '@/lib/broadcastIntel/settings';
import { SCENARIOS } from '@/lib/broadcastIntel/scenarios';
import { CERTAINTIES, EVIDENCE, VOCAB_CATEGORIES, VOCAB_DISCIPLINES, VOCAB_LANGUAGES, VOCAB_PHASES, VOCAB_ROLES, type VocabEntry } from '@/lib/broadcastIntel/types';
import { LANGUAGE_NAMES, LANGUAGES } from '@/lib/i18n/languages';

// Admin > Broadcast Intelligence (docs/broadcast-intelligence.md): the Broadcast Intelligence Engine's Overview (and
// its feature flag), Vocabulary Library, Broadcaster Personalities, Broadcast Director, Repetition Controls, Live
// Broadcast Monitor and Broadcast Testing Lab. The settings tabs share one copy of the settings and one Save.

const inputClass =
  'w-full px-3 py-2 bg-card border border-border rounded-lg text-foreground text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-colors';
const labelClass = 'block text-xs font-medium text-muted-foreground mb-1';
const buttonClass = 'px-4 py-2 rounded-lg text-sm font-semibold border border-border text-foreground hover:border-primary transition-colors disabled:opacity-50';
const primaryClass = 'px-4 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors disabled:opacity-50';
const cardClass = 'bg-secondary rounded-xl border border-border p-4 sm:p-5';

const TABS = ['overview', 'vocabulary', 'personalities', 'director', 'repetition', 'monitor', 'lab', 'reporter'] as const;
type Tab = (typeof TABS)[number];

type Overview = {
  rollout: string;
  vocabulary: { total: number; enabled: number; neverUsed: number; byLanguage: Record<string, number>; byCategory: Record<string, number>; mostUsed: { id: string; phrase: string; language: string; usageCount: number }[] };
  engine: {
    generated: number;
    fixed: number;
    suppressed: number;
    suppressedByReason: Record<string, number>;
    repetitionRejectionRate: number;
    regenerations: number;
    regenerationSaved: number;
    similarity: { average: number | null; p95: number | null; histogram: number[] };
    generationMs: { average: number | null; p95: number | null };
    speechMs: { average: number | null; p95: number | null };
    eventToAudioMs: { average: number | null; p95: number | null };
  };
  activeBroadcasts: number;
  cost24h: { llmUsd: number; calls: number; elevenLabsCharactersSinceStart: number; elevenLabsUsdSinceStart: number };
  runs: { id: number; createdAt: string; scenario: string; language: string; model: string | null; engine: string; metrics: { scores?: { overall: number } } }[];
};

async function json<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? String(response.status));
  return data as T;
}

export default function BroadcastIntelligence() {
  const { t } = useLanguage();
  const b = t.broadcastIntel;
  const [tab, setTab] = useState<Tab>('overview');
  const [settings, setSettings] = useState<BroadcastIntelSettings | null>(null);
  const [saved, setSaved] = useState<string>('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch('/api/admin/broadcast-intelligence/settings', { cache: 'no-store' })
      .then((r) => json<{ settings: BroadcastIntelSettings }>(r))
      .then((d) => {
        setSettings(d.settings);
        setSaved(JSON.stringify(d.settings));
      })
      .catch((e) => setMessage(e.message));
  }, []);

  const dirty = settings !== null && JSON.stringify(settings) !== saved;
  const save = async (next = settings) => {
    if (!next) return;
    setSaving(true);
    setMessage('');
    try {
      const d = await json<{ settings: BroadcastIntelSettings }>(
        await fetch('/api/admin/broadcast-intelligence/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: next }) })
      );
      setSettings(d.settings);
      setSaved(JSON.stringify(d.settings));
      setMessage(b.common.saved);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-6 space-y-4">
      <div className="flex flex-wrap gap-2 border-b border-border pb-2" role="tablist">
        {TABS.map((key) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors ${tab === key ? 'bg-primary text-white' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {b.tabs[key]}
          </button>
        ))}
      </div>
      {(tab === 'personalities' || tab === 'director' || tab === 'repetition') && settings && (
        <div className="flex flex-wrap items-center gap-3">
          <button className={primaryClass} disabled={!dirty || saving} onClick={() => save()}>
            {saving ? b.common.saving : b.common.save}
          </button>
          <button className={buttonClass} disabled={!dirty || saving} onClick={() => setSettings(JSON.parse(saved))}>
            {b.common.cancel}
          </button>
          {dirty && <span className="text-xs text-muted-foreground">{b.common.unsaved}</span>}
        </div>
      )}
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
      {tab === 'overview' && <OverviewTab settings={settings} onRollout={(rollout) => settings && save({ ...settings, rollout })} />}
      {tab === 'vocabulary' && <VocabularyTab />}
      {tab === 'personalities' && settings && <PersonalitiesTab settings={settings} onChange={setSettings} />}
      {tab === 'director' && settings && <DirectorTab settings={settings} onChange={setSettings} />}
      {tab === 'repetition' && settings && <RepetitionTab settings={settings} onChange={setSettings} />}
      {tab === 'monitor' && <MonitorTab />}
      {tab === 'lab' && <LabTab settings={dirty ? settings : null} />}
      {tab === 'reporter' && <TracksideReporterAdmin />}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-bold text-foreground">{value}</div>
    </div>
  );
}

function OverviewTab({ settings, onRollout }: { settings: BroadcastIntelSettings | null; onRollout: (r: BroadcastIntelSettings['rollout']) => void }) {
  const { t, fmt } = useLanguage();
  const b = t.broadcastIntel;
  const o = b.overview;
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    fetch('/api/admin/broadcast-intelligence/overview', { cache: 'no-store' })
      .then((r) => json<Overview>(r))
      .then(setData)
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
    const timer = window.setInterval(load, 10_000);
    return () => window.clearInterval(timer);
  }, [load]);
  const ms = (n: number | null) => (n === null ? b.common.none : fmt(o.ms, { ms: n }));
  const pct = (n: number) => fmt(o.percent, { n: Math.round(n * 1000) / 10 });
  return (
    <div className="space-y-4">
      <div className={cardClass}>
        <h3 className="font-semibold text-foreground">{b.rollout.title}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{b.rollout.help}</p>
        <div className="mt-3 flex flex-wrap gap-4">
          {ROLLOUTS.map((r) => (
            <label key={r} className="flex items-center gap-2 text-sm text-foreground">
              <input type="radio" name="rollout" checked={settings?.rollout === r} disabled={!settings} onChange={() => onRollout(r)} />
              {b.rollout[r]}
            </label>
          ))}
        </div>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      {!data ? (
        <p className="text-sm text-muted-foreground">{b.common.loading}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label={o.vocabularyTotal} value={data.vocabulary.total} />
            <Stat label={o.enabledEntries} value={data.vocabulary.enabled} />
            <Stat label={o.neverUsed} value={data.vocabulary.neverUsed} />
            <Stat label={o.activeBroadcasts} value={data.activeBroadcasts} />
            <Stat label={o.generated} value={data.engine.generated} />
            <Stat label={o.fixed} value={data.engine.fixed} />
            <Stat label={o.suppressed} value={data.engine.suppressed} />
            <Stat label={o.repetitionRate} value={pct(data.engine.repetitionRejectionRate)} />
            <Stat label={o.regenerations} value={`${data.engine.regenerations} / ${data.engine.regenerationSaved}`} />
            <Stat label={o.similarityAverage} value={data.engine.similarity.average === null ? b.common.none : data.engine.similarity.average.toFixed(2)} />
            <Stat label={o.generationLatency} value={ms(data.engine.generationMs.average)} />
            <Stat label={o.speechLatency} value={ms(data.engine.speechMs.average)} />
            <Stat label={o.eventToAudio} value={ms(data.engine.eventToAudioMs.average)} />
            <Stat label={o.llmCost24h} value={fmt(o.usd, { usd: data.cost24h.llmUsd.toFixed(2) })} />
            <Stat label={o.llmCalls24h} value={data.cost24h.calls} />
            <Stat label={o.elevenLabs} value={fmt(o.usd, { usd: data.cost24h.elevenLabsUsdSinceStart.toFixed(2) })} />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div className={cardClass}>
              <h3 className="font-semibold text-foreground">{o.byLanguage}</h3>
              <ul className="mt-2 space-y-1 text-sm">
                {Object.entries(data.vocabulary.byLanguage).map(([lang, n]) => (
                  <li key={lang} className="flex justify-between text-foreground">
                    <span>{LANGUAGE_NAMES[lang as keyof typeof LANGUAGE_NAMES] ?? lang}</span>
                    <span>{n}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className={cardClass}>
              <h3 className="font-semibold text-foreground">{o.suppressedReasons}</h3>
              <ul className="mt-2 space-y-1 text-sm">
                {Object.entries(data.engine.suppressedByReason).length === 0 && <li className="text-muted-foreground">{b.common.none}</li>}
                {Object.entries(data.engine.suppressedByReason).map(([reason, n]) => (
                  <li key={reason} className="flex justify-between text-foreground">
                    <span>{b.reasons[reason as keyof typeof b.reasons] ?? reason}</span>
                    <span>{n}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className={cardClass}>
              <h3 className="font-semibold text-foreground">{o.byCategory}</h3>
              <div className="mt-2 flex flex-wrap gap-2 text-xs">
                {Object.entries(data.vocabulary.byCategory).map(([cat, n]) => (
                  <span key={cat} className="rounded-full border border-border px-2 py-0.5 text-foreground">
                    {b.categories[cat as keyof typeof b.categories] ?? cat} · {n}
                  </span>
                ))}
              </div>
            </div>
            <div className={cardClass}>
              <h3 className="font-semibold text-foreground">{o.mostUsed}</h3>
              <ul className="mt-2 space-y-1 text-sm">
                {data.vocabulary.mostUsed.length === 0 && <li className="text-muted-foreground">{b.common.none}</li>}
                {data.vocabulary.mostUsed.map((m) => (
                  <li key={m.id} className="flex justify-between gap-2 text-foreground">
                    <span className="truncate">
                      {m.phrase} <span className="text-muted-foreground">({m.language})</span>
                    </span>
                    <span>{m.usageCount}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div className={cardClass}>
            <h3 className="font-semibold text-foreground">{o.recentRuns}</h3>
            <ul className="mt-2 space-y-1 text-sm">
              {data.runs.length === 0 && <li className="text-muted-foreground">{b.common.none}</li>}
              {data.runs.map((r) => (
                <li key={r.id} className="flex flex-wrap justify-between gap-2 text-foreground">
                  <span>
                    {b.lab.scenarios[r.scenario as keyof typeof b.lab.scenarios] ?? r.scenario} · {r.language} · {r.engine === 'intel' ? b.lab.intel : b.lab.legacy}
                    {r.model ? ` · ${r.model}` : ''}
                  </span>
                  <span>{r.metrics.scores?.overall ?? b.common.none}</span>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}

const EMPTY_ENTRY: Partial<VocabEntry> = {
  language: 'en',
  category: 'overtaking',
  phrase: '',
  definition: '',
  example: '',
  subcategory: 'general',
  role: 'both',
  minIntensity: 1,
  maxIntensity: 10,
  certainty: 'fact',
  cooldownSeconds: 300,
  weight: 1,
  eventTypes: ['*'],
  evidence: ['none'],
  disciplines: ['all'],
  phases: ['any'],
  enabled: true,
};

function VocabularyTab() {
  const { t, fmt } = useLanguage();
  const b = t.broadcastIntel;
  const v = b.vocabulary;
  const [filters, setFilters] = useState({ q: '', language: '', category: '', role: '', discipline: '', intensity: '', enabled: '' });
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ entries: VocabEntry[]; total: number } | null>(null);
  const [editing, setEditing] = useState<Partial<VocabEntry> | null>(null);
  const [message, setMessage] = useState('');
  const [duplicates, setDuplicates] = useState<{ language: string; phrase: string; ids: string[] }[] | null>(null);
  const pageSize = 50;

  const load = useCallback(() => {
    const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    for (const [k, val] of Object.entries(filters)) if (val) p.set(k, val);
    fetch(`/api/admin/broadcast-intelligence/vocabulary?${p}`, { cache: 'no-store' })
      .then((r) => json<{ entries: VocabEntry[]; total: number }>(r))
      .then(setResult)
      .catch((e) => setMessage(e.message));
  }, [filters, page]);
  useEffect(() => {
    load();
  }, [load]);

  const setFilter = (k: keyof typeof filters, val: string) => {
    setPage(1);
    setFilters((f) => ({ ...f, [k]: val }));
  };
  const act = async (fn: () => Promise<Response>, done?: string) => {
    setMessage('');
    try {
      await json(await fn());
      if (done) setMessage(done);
      load();
    } catch (e) {
      setMessage((e as Error).message);
    }
  };
  const saveEntry = async () => {
    if (!editing) return;
    await act(
      () => fetch('/api/admin/broadcast-intelligence/vocabulary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entry: editing }) }),
      b.common.saved
    );
    setEditing(null);
  };
  const importFile = async (file: File) => {
    setMessage('');
    try {
      const text = await file.text();
      const csv = file.name.toLowerCase().endsWith('.csv');
      const d = await json<{ written: number; refused: unknown[] }>(
        await fetch('/api/admin/broadcast-intelligence/vocabulary/import', { method: 'POST', headers: { 'Content-Type': csv ? 'text/csv' : 'application/json' }, body: text })
      );
      setMessage(fmt(v.importDone, { written: d.written, refused: d.refused.length }));
      load();
    } catch (e) {
      setMessage((e as Error).message);
    }
  };
  const pages = result ? Math.max(1, Math.ceil(result.total / pageSize)) : 1;
  const listField = (k: 'eventTypes' | 'evidence' | 'disciplines' | 'phases') => (
    <div>
      <label className={labelClass}>{v[k]}</label>
      <input className={inputClass} value={(editing?.[k] ?? []).join(', ')} onChange={(e) => setEditing({ ...editing, [k]: e.target.value.split(/\s*,\s*/).filter(Boolean) })} />
    </div>
  );

  return (
    <div className="space-y-4">
      <div className={`${cardClass} grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7`}>
        <div className="col-span-2">
          <label className={labelClass}>{v.search}</label>
          <input className={inputClass} value={filters.q} onChange={(e) => setFilter('q', e.target.value)} />
        </div>
        <Select label={v.language} value={filters.language} onChange={(x) => setFilter('language', x)} options={VOCAB_LANGUAGES.map((l) => [l, l])} all={b.common.all} />
        <Select label={v.category} value={filters.category} onChange={(x) => setFilter('category', x)} options={VOCAB_CATEGORIES.map((c) => [c, b.categories[c]])} all={b.common.all} />
        <Select label={v.role} value={filters.role} onChange={(x) => setFilter('role', x)} options={VOCAB_ROLES.filter((r) => r !== 'both').map((r) => [r, b.roles[r]])} all={b.common.all} />
        <Select label={v.discipline} value={filters.discipline} onChange={(x) => setFilter('discipline', x)} options={VOCAB_DISCIPLINES.filter((d) => d !== 'all').map((d) => [d, d])} all={b.common.all} />
        <Select label={v.intensity} value={filters.intensity} onChange={(x) => setFilter('intensity', x)} options={Array.from({ length: 10 }, (_, i) => [String(i + 1), String(i + 1)])} all={b.common.all} />
        <Select label={v.status} value={filters.enabled} onChange={(x) => setFilter('enabled', x)} options={[['true', b.common.enabled], ['false', b.common.disabled]]} all={b.common.all} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button className={primaryClass} onClick={() => setEditing({ ...EMPTY_ENTRY })}>
          {v.newEntry}
        </button>
        <label className={`${buttonClass} cursor-pointer`}>
          {v.import}
          <input type="file" accept=".json,.csv,application/json,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
        </label>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a file download, not a page */}
        <a className={buttonClass} href="/api/admin/broadcast-intelligence/vocabulary/export">
          {v.exportJson}
        </a>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a file download, not a page */}
        <a className={buttonClass} href="/api/admin/broadcast-intelligence/vocabulary/export?format=csv">
          {v.exportCsv}
        </a>
        <button
          className={buttonClass}
          onClick={() =>
            fetch('/api/admin/broadcast-intelligence/vocabulary/duplicates', { cache: 'no-store' })
              .then((r) => json<{ groups: typeof duplicates }>(r))
              .then((d) => setDuplicates(d.groups))
              .catch((e) => setMessage(e.message))
          }
        >
          {v.duplicates}
        </button>
        <span className="text-xs text-muted-foreground">{v.importHelp}</span>
      </div>
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
      {duplicates && (
        <div className={cardClass}>
          <h3 className="font-semibold text-foreground">{v.duplicates}</h3>
          {duplicates.length === 0 ? (
            <p className="mt-1 text-sm text-muted-foreground">{v.noDuplicates}</p>
          ) : (
            <ul className="mt-2 space-y-1 text-sm text-foreground">
              {duplicates.map((g) => (
                <li key={g.ids.join()}>
                  <strong>{g.phrase}</strong> ({g.language}): {g.ids.join(', ')}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {editing && (
        <div className={`${cardClass} space-y-3`}>
          <h3 className="font-semibold text-foreground">{editing.id ? v.editEntry : v.newEntry}</h3>
          <div className="grid gap-3 md:grid-cols-3">
            <Select label={v.language} value={editing.language ?? 'en'} onChange={(x) => setEditing({ ...editing, language: x as VocabEntry['language'], locale: undefined })} options={VOCAB_LANGUAGES.map((l) => [l, l])} />
            <Select label={v.category} value={editing.category ?? 'overtaking'} onChange={(x) => setEditing({ ...editing, category: x as VocabEntry['category'] })} options={VOCAB_CATEGORIES.map((c) => [c, b.categories[c]])} />
            <Select label={v.role} value={editing.role ?? 'both'} onChange={(x) => setEditing({ ...editing, role: x as VocabEntry['role'] })} options={VOCAB_ROLES.map((r) => [r, b.roles[r]])} />
            <div className="md:col-span-3">
              <label className={labelClass}>{v.phrase}</label>
              <input className={inputClass} value={editing.phrase ?? ''} onChange={(e) => setEditing({ ...editing, phrase: e.target.value })} />
            </div>
            <div className="md:col-span-3">
              <label className={labelClass}>{v.definition}</label>
              <input className={inputClass} value={editing.definition ?? ''} onChange={(e) => setEditing({ ...editing, definition: e.target.value })} />
            </div>
            <div className="md:col-span-3">
              <label className={labelClass}>{v.example}</label>
              <input className={inputClass} value={editing.example ?? ''} onChange={(e) => setEditing({ ...editing, example: e.target.value })} />
            </div>
            <div>
              <label className={labelClass}>{v.subcategory}</label>
              <input className={inputClass} value={editing.subcategory ?? ''} onChange={(e) => setEditing({ ...editing, subcategory: e.target.value })} />
            </div>
            <Select label={v.certainty} value={editing.certainty ?? 'fact'} onChange={(x) => setEditing({ ...editing, certainty: x as VocabEntry['certainty'] })} options={CERTAINTIES.map((c) => [c, b.certainties[c]])} />
            <NumberField label={v.minIntensity} value={editing.minIntensity ?? 1} min={1} max={10} onChange={(n) => setEditing({ ...editing, minIntensity: n })} />
            <NumberField label={v.maxIntensity} value={editing.maxIntensity ?? 10} min={1} max={10} onChange={(n) => setEditing({ ...editing, maxIntensity: n })} />
            <NumberField label={v.cooldown} value={editing.cooldownSeconds ?? 300} min={0} max={86400} onChange={(n) => setEditing({ ...editing, cooldownSeconds: n })} />
            <NumberField label={v.weight} value={editing.weight ?? 1} min={0.1} max={10} step={0.1} onChange={(n) => setEditing({ ...editing, weight: n })} />
            {listField('eventTypes')}
            {listField('evidence')}
            {listField('disciplines')}
            {listField('phases')}
          </div>
          <p className="text-xs text-muted-foreground">
            {fmt(v.allowedValues, { evidence: EVIDENCE.join(', '), phases: VOCAB_PHASES.join(', '), disciplines: VOCAB_DISCIPLINES.join(', ') })}
          </p>
          <div className="flex gap-2">
            <button className={primaryClass} disabled={!editing.phrase?.trim()} onClick={saveEntry}>
              {b.common.save}
            </button>
            <button className={buttonClass} onClick={() => setEditing(null)}>
              {b.common.cancel}
            </button>
          </div>
        </div>
      )}
      {result && (
        <>
          <p className="text-sm text-muted-foreground">{fmt(v.results, { n: result.total })}</p>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="bg-secondary text-left text-xs text-muted-foreground">
                <tr>
                  <th className="p-2">{v.phrase}</th>
                  <th className="p-2">{v.category}</th>
                  <th className="p-2">{v.language}</th>
                  <th className="p-2">{v.role}</th>
                  <th className="p-2">{v.intensity}</th>
                  <th className="p-2">{v.certainty}</th>
                  <th className="p-2">{v.usage}</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody>
                {result.entries.map((e) => (
                  <tr key={e.id} className={`border-t border-border ${e.enabled ? '' : 'opacity-50'}`}>
                    <td className="p-2 text-foreground">
                      <div className="font-medium">{e.phrase}</div>
                      <div className="text-xs text-muted-foreground">{e.definition}</div>
                    </td>
                    <td className="p-2 text-foreground">{b.categories[e.category]}</td>
                    <td className="p-2 text-foreground">{e.locale}</td>
                    <td className="p-2 text-foreground">{b.roles[e.role]}</td>
                    <td className="p-2 text-foreground">
                      {e.minIntensity}-{e.maxIntensity}
                    </td>
                    <td className="p-2 text-foreground">{b.certainties[e.certainty]}</td>
                    <td className="p-2 text-foreground">{e.usageCount}</td>
                    <td className="p-2 whitespace-nowrap">
                      <button className="text-xs text-primary hover:underline mr-2" onClick={() => setEditing(e)}>
                        {b.common.edit}
                      </button>
                      <button
                        className="text-xs text-primary hover:underline mr-2"
                        onClick={() =>
                          act(() =>
                            fetch(`/api/admin/broadcast-intelligence/vocabulary/${encodeURIComponent(e.id)}`, {
                              method: 'PATCH',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ enabled: !e.enabled }),
                            })
                          )
                        }
                      >
                        {e.enabled ? b.common.disable : b.common.enable}
                      </button>
                      <button
                        className="text-xs text-red-500 hover:underline"
                        onClick={() => window.confirm(v.confirmDelete) && act(() => fetch(`/api/admin/broadcast-intelligence/vocabulary/${encodeURIComponent(e.id)}`, { method: 'DELETE' }))}
                      >
                        {b.common.delete}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <button className={buttonClass} disabled={page <= 1} onClick={() => setPage(page - 1)}>
              {b.common.previous}
            </button>
            <span className="text-muted-foreground">{fmt(b.common.page, { page, pages })}</span>
            <button className={buttonClass} disabled={page >= pages} onClick={() => setPage(page + 1)}>
              {b.common.next}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function Select({ label, value, onChange, options, all }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][]; all?: string }) {
  return (
    <div>
      <label className={labelClass}>{label}</label>
      <select className={inputClass} value={value} onChange={(e) => onChange(e.target.value)}>
        {all !== undefined && <option value="">{all}</option>}
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

function NumberField({ label, value, onChange, min, max, step = 1, help }: { label: string; value: number; onChange: (n: number) => void; min: number; max: number; step?: number; help?: string }) {
  return (
    <div>
      <label className={labelClass}>{label}</label>
      <input type="number" className={inputClass} value={value} min={min} max={max} step={step} onChange={(e) => onChange(Number(e.target.value))} />
      {help && <p className="mt-1 text-xs text-muted-foreground">{help}</p>}
    </div>
  );
}

function Slider({ label, value, onChange, min, max, step = 1 }: { label: string; value: number; onChange: (n: number) => void; min: number; max: number; step?: number }) {
  return (
    <div>
      <label className={labelClass}>
        {label}: <span className="text-foreground">{value}</span>
      </label>
      <input type="range" className="w-full" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

function PersonalitiesTab({ settings, onChange }: { settings: BroadcastIntelSettings; onChange: (s: BroadcastIntelSettings) => void }) {
  const { t } = useLanguage();
  const b = t.broadcastIntel;
  const p = b.personalities;
  const set = (who: 'lead' | 'color', patch: Partial<Personality>) => onChange({ ...settings, personalities: { ...settings.personalities, [who]: { ...settings.personalities[who], ...patch } } });
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        {(['lead', 'color'] as const).map((who) => {
          const x = settings.personalities[who];
          return (
            <div key={who} className={`${cardClass} space-y-3`}>
              <h3 className="font-semibold text-foreground">{p[who]}</h3>
              <div>
                <label className={labelClass}>{p.extraPrompt}</label>
                <textarea className={`${inputClass} min-h-28`} maxLength={2000} value={x.extraPrompt} onChange={(e) => set(who, { extraPrompt: e.target.value })} />
                <p className="mt-1 text-xs text-muted-foreground">{p.extraPromptHelp}</p>
              </div>
              <Slider label={p.technicalDepth} value={x.technicalDepth} min={1} max={5} onChange={(n) => set(who, { technicalDepth: n })} />
              <Slider label={p.excitement} value={x.excitement} min={1} max={5} onChange={(n) => set(who, { excitement: n })} />
              <Slider label={p.humor} value={x.humor} min={0} max={3} onChange={(n) => set(who, { humor: n })} />
              <Slider label={p.sophistication} value={x.sophistication} min={1} max={5} onChange={(n) => set(who, { sophistication: n })} />
              <Slider label={p.averageWords} value={x.averageWords} min={8} max={40} onChange={(n) => set(who, { averageWords: n })} />
              <Select label={p.style} value={x.style} onChange={(v) => set(who, { style: v as Personality['style'] })} options={[['conversational', p.conversational], ['formal', p.formal]]} />
            </div>
          );
        })}
      </div>
      <div className={cardClass}>
        <Slider label={p.interaction} value={settings.interaction} min={0} max={1} step={0.05} onChange={(n) => onChange({ ...settings, interaction: n })} />
        <p className="mt-1 text-xs text-muted-foreground">{p.interactionHelp}</p>
        <p className="mt-3 text-xs text-muted-foreground">{p.frequencyHelp}</p>
      </div>
    </div>
  );
}

function DirectorTab({ settings, onChange }: { settings: BroadcastIntelSettings; onChange: (s: BroadcastIntelSettings) => void }) {
  const { t } = useLanguage();
  const b = t.broadcastIntel;
  const d = b.director;
  const dir = settings.director;
  const set = (patch: Partial<BroadcastIntelSettings['director']>) => onChange({ ...settings, director: { ...dir, ...patch } });
  const setByEvent = (key: 'priorities' | 'expirySeconds', type: string, value: string) => {
    const next = { ...dir[key] } as Record<string, number>;
    if (value === '') delete next[type];
    else next[type] = Number(value);
    set({ [key]: next });
  };
  return (
    <div className="space-y-4">
      <div className={`${cardClass} grid gap-4 md:grid-cols-2`}>
        <NumberField label={d.storylineMinImportance} value={dir.storylineMinImportance} min={1} max={10} onChange={(n) => set({ storylineMinImportance: n })} help={d.storylineHelp} />
        <NumberField label={d.speakerPause} value={dir.speakerPauseMs} min={0} max={3000} step={50} onChange={(n) => set({ speakerPauseMs: n })} />
        <Select label={d.interruptQueued} value={dir.interruptQueued} onChange={(v) => set({ interruptQueued: v as 'critical' | 'major' })} options={[['critical', d.interruptCritical], ['major', d.interruptMajor]]} />
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input type="checkbox" checked={dir.dynamicIntensity} onChange={(e) => set({ dynamicIntensity: e.target.checked })} />
          {d.dynamicIntensity}
        </label>
        <p className="md:col-span-2 text-xs text-muted-foreground">{d.interruptHelp}</p>
      </div>
      <div className={cardClass}>
        <h3 className="font-semibold text-foreground">{d.events}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{d.eventsHelp}</p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="p-2">{d.event}</th>
                <th className="p-2">{d.priority}</th>
                <th className="p-2">{d.expiry}</th>
              </tr>
            </thead>
            <tbody>
              {EVENT_TYPES.map((type) => (
                <tr key={type} className="border-t border-border">
                  <td className="p-2 text-foreground">{b.eventTypes[type]}</td>
                  <td className="p-2">
                    <select className={inputClass} value={dir.priorities[type] ?? ''} onChange={(e) => setByEvent('priorities', type, e.target.value)}>
                      <option value="">{d.default}</option>
                      {[0, 1, 2, 3, 4].map((n) => (
                        <option key={n} value={n}>
                          {d.priorityNames[n]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="p-2">
                    <input
                      type="number"
                      className={inputClass}
                      min={3}
                      max={300}
                      placeholder={d.default}
                      value={dir.expirySeconds[type] ?? ''}
                      onChange={(e) => setByEvent('expirySeconds', type, e.target.value)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function RepetitionTab({ settings, onChange }: { settings: BroadcastIntelSettings; onChange: (s: BroadcastIntelSettings) => void }) {
  const { t } = useLanguage();
  const r = t.broadcastIntel.repetition;
  const rep = settings.repetition;
  const set = (patch: Partial<BroadcastIntelSettings['repetition']>) => onChange({ ...settings, repetition: { ...rep, ...patch } });
  const voc = settings.vocabulary;
  const setVoc = (patch: Partial<BroadcastIntelSettings['vocabulary']>) => onChange({ ...settings, vocabulary: { ...voc, ...patch } });
  return (
    <div className="space-y-4">
      <div className={`${cardClass} grid gap-4 md:grid-cols-3`}>
        <NumberField label={r.phraseCooldown} value={rep.phraseCooldownS} min={0} max={3600} onChange={(n) => set({ phraseCooldownS: n })} />
        <NumberField label={r.factCooldown} value={rep.factCooldownS} min={0} max={1800} onChange={(n) => set({ factCooldownS: n })} />
        <NumberField label={r.storylineCooldown} value={rep.storylineCooldownS} min={0} max={1800} onChange={(n) => set({ storylineCooldownS: n })} />
        <NumberField label={r.transitionCooldown} value={rep.transitionCooldownS} min={0} max={3600} onChange={(n) => set({ transitionCooldownS: n })} />
        <NumberField label={r.recentStatements} value={rep.recentStatements} min={5} max={200} onChange={(n) => set({ recentStatements: n })} />
        <NumberField label={r.recentPhrases} value={rep.recentPhrases} min={10} max={500} onChange={(n) => set({ recentPhrases: n })} />
        <NumberField label={r.similarityThreshold} value={rep.similarityThreshold} min={0.4} max={0.99} step={0.01} onChange={(n) => set({ similarityThreshold: n })} help={r.similarityHelp} />
        <NumberField label={r.maxDriverFocus} value={rep.maxDriverFocus} min={1} max={10} onChange={(n) => set({ maxDriverFocus: n })} />
        <NumberField label={r.regenerations} value={rep.regenerations} min={0} max={2} onChange={(n) => set({ regenerations: n })} />
      </div>
      <div className={`${cardClass} grid gap-4 md:grid-cols-3`}>
        <NumberField label={r.vocabMin} value={voc.min} min={0} max={25} onChange={(n) => setVoc({ min: n })} />
        <NumberField label={r.vocabMax} value={voc.max} min={1} max={40} onChange={(n) => setVoc({ max: n })} />
        <NumberField label={r.maxInterpretive} value={voc.maxInterpretive} min={0} max={10} onChange={(n) => setVoc({ maxInterpretive: n })} />
        <NumberField label={r.elevenLabsPrice} value={settings.elevenLabsUsdPer1k} min={0} max={10} step={0.01} onChange={(n) => onChange({ ...settings, elevenLabsUsdPer1k: n })} />
      </div>
      <p className="text-xs text-muted-foreground">{r.secondsNote}</p>
    </div>
  );
}

type MonitorData = {
  broadcasts: {
    broadcast: string;
    track: string;
    phase: string;
    lastAt: number;
    storylines: { id: string; kind: string; state: string; drivers: string[]; importance: number }[];
    entries: {
      at: number;
      eventType: string | null;
      priority: number | null;
      intensity10: number | null;
      topic: string;
      route: string;
      reason: string | null;
      insights: string[];
      vocabulary: string[];
      transitions: string[];
      lines: { speaker: string; text: string; similarity: number }[];
      suppressed: { text: string; reasons: string[] }[];
      regenerated: boolean;
      model: string | null;
      generationMs: number | null;
      speechMs: number | null;
      eventToAudioMs: number | null;
    }[];
  }[];
};

function MonitorTab() {
  const { t, fmt } = useLanguage();
  const b = t.broadcastIntel;
  const m = b.monitor;
  const [data, setData] = useState<MonitorData | null>(null);
  const [selected, setSelected] = useState('');
  useEffect(() => {
    const load = () =>
      fetch('/api/admin/broadcast-intelligence/monitor', { cache: 'no-store' })
        .then((r) => json<MonitorData>(r))
        .then(setData)
        .catch(() => undefined);
    load();
    const timer = window.setInterval(load, 2000);
    return () => window.clearInterval(timer);
  }, []);
  if (!data) return <p className="text-sm text-muted-foreground">{b.common.loading}</p>;
  if (data.broadcasts.length === 0) return <p className="text-sm text-muted-foreground">{m.noBroadcasts}</p>;
  const current = data.broadcasts.find((x) => x.broadcast === selected) ?? data.broadcasts[0];
  const time = (at: number) => new Date(at).toLocaleTimeString();
  return (
    <div className="space-y-4">
      <Select label={m.broadcast} value={current.broadcast} onChange={setSelected} options={data.broadcasts.map((x) => [x.broadcast, `${x.track} · ${x.broadcast}`])} />
      <div className={cardClass}>
        <h3 className="font-semibold text-foreground">
          {current.track} · {m.phase}: {current.phase}
        </h3>
        <h4 className="mt-3 text-sm font-semibold text-foreground">{m.storylines}</h4>
        <div className="mt-1 flex flex-wrap gap-2 text-xs">
          {current.storylines.length === 0 && <span className="text-muted-foreground">{b.common.none}</span>}
          {current.storylines.map((s) => (
            <span key={s.id} className="rounded-full border border-border px-2 py-0.5 text-foreground">
              {b.storyKinds[s.kind as keyof typeof b.storyKinds] ?? s.kind}: {s.drivers.join(' / ')} · {b.storyStates[s.state as keyof typeof b.storyStates] ?? s.state} · {s.importance}
            </span>
          ))}
        </div>
      </div>
      {[...current.entries].reverse().map((e, i) => (
        <div key={`${e.at}-${i}`} className={`${cardClass} space-y-2 text-sm`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">
              {time(e.at)} · {e.eventType ? (b.eventTypes[e.eventType as keyof typeof b.eventTypes] ?? e.eventType) : ''} · P{e.priority ?? '-'}
              {e.intensity10 !== null ? ` · ${fmt(m.intensity, { n: e.intensity10 })}` : ''}
            </span>
            <span className={`rounded-full px-2 py-0.5 text-xs ${e.route === 'suppressed' ? 'bg-red-500/15 text-red-500' : 'bg-primary/15 text-primary'}`}>
              {m.routes[e.route as keyof typeof m.routes] ?? e.route}
              {e.reason ? ` · ${b.reasons[e.reason as keyof typeof b.reasons] ?? e.reason}` : ''}
            </span>
          </div>
          <p className="text-muted-foreground">
            {m.topic}: {e.topic}
          </p>
          {e.lines.map((l, j) => (
            <p key={j} className="text-foreground">
              <strong>{l.speaker === 'lead' ? b.roles.lead : b.roles.color}:</strong> {l.text} <span className="text-xs text-muted-foreground">({fmt(m.similarity, { n: l.similarity.toFixed(2) })})</span>
            </p>
          ))}
          {e.suppressed.map((s, j) => (
            <p key={j} className="text-red-500/80 line-through decoration-1">
              {s.text} <span className="no-underline text-xs">({s.reasons.join(', ')})</span>
            </p>
          ))}
          {e.insights.length > 0 && <Details label={m.insights} items={e.insights} />}
          {e.vocabulary.length > 0 && <Details label={m.vocabulary} items={e.vocabulary} />}
          {e.transitions.length > 0 && <Details label={m.transitions} items={e.transitions} />}
          <p className="text-xs text-muted-foreground">
            {[
              e.model && `${m.model}: ${e.model}`,
              e.generationMs !== null && `${m.generation}: ${e.generationMs} ms`,
              e.speechMs !== null && `${m.speech}: ${e.speechMs} ms`,
              e.eventToAudioMs !== null && `${m.eventToAudio}: ${e.eventToAudioMs} ms`,
              e.regenerated && m.regenerated,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      ))}
    </div>
  );
}

function Details({ label, items }: { label: string; items: string[] }) {
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">
        {label} ({items.length})
      </summary>
      <ul className="mt-1 list-disc pl-5">
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </details>
  );
}

type LabEngine = {
  lines: { at: number; speaker: 'lead' | 'color' | 'reporter'; text: string; route: string; eventType: string; intensity: number; audio?: string | null }[];
  suppressed: { at: number; eventType: string; reason: string }[];
  metrics: Record<string, number | null | Record<string, number>> & { scores: Record<string, number> };
  judged: Record<string, number> | null;
  aiCalls: number;
};

const METRIC_KEYS = ['lines', 'uniqueWordRatio', 'distinctVocabularyPhrases', 'repeatedPhrasePer100', 'repeatedFactRate', 'newInformationRate', 'unsupportedRate', 'staleRate', 'driverCoverage', 'fillerRate', 'averageSimilarityToRecent', 'openingDiversity'] as const;

function LabTab({ settings }: { settings: BroadcastIntelSettings | null }) {
  const { t, fmt, language } = useLanguage();
  const b = t.broadcastIntel;
  const l = b.lab;
  const [form, setForm] = useState({ scenario: 'leadBattle', language: language as string, spanishAccent: 'latinAmerica', model: '', maxIntensity: 5, lead: true, color: true, maxAiCalls: 6, audio: false, judge: false, unsaved: false });
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ legacy: LabEngine; intel: LabEngine; events: number; model: string | null } | null>(null);
  const models = useMemo(() => [...AI_MODELS], []);
  const run = async () => {
    setRunning(true);
    setError('');
    try {
      const d = await json<typeof result>(
        await fetch('/api/admin/broadcast-intelligence/lab', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scenario: form.scenario,
            language: form.language,
            spanishAccent: form.spanishAccent,
            model: form.model || undefined,
            maxIntensity: form.maxIntensity,
            speakers: [...(form.lead ? ['lead'] : []), ...(form.color ? ['color'] : [])],
            maxAiCalls: form.maxAiCalls,
            audio: form.audio,
            judge: form.judge,
            settings: form.unsaved && settings ? settings : undefined,
          }),
        })
      );
      setResult(d);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };
  const play = (audio: string) => {
    const a = new Audio(`data:audio/mpeg;base64,${audio}`);
    a.play().catch(() => undefined);
  };
  const metric = (v: unknown) => (typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : b.common.none);
  return (
    <div className="space-y-4">
      <div className={`${cardClass} grid gap-3 md:grid-cols-4`}>
        <Select label={l.scenario} value={form.scenario} onChange={(v) => setForm({ ...form, scenario: v })} options={SCENARIOS.map((s) => [s, l.scenarios[s]])} />
        <Select label={l.language} value={form.language} onChange={(v) => setForm({ ...form, language: v })} options={LANGUAGES.map((x) => [x, LANGUAGE_NAMES[x]])} />
        {form.language === 'es' && (
          <Select label={l.accent} value={form.spanishAccent} onChange={(v) => setForm({ ...form, spanishAccent: v })} options={[['latinAmerica', l.latinAmerica], ['spain', l.spain]]} />
        )}
        <Select label={l.model} value={form.model} onChange={(v) => setForm({ ...form, model: v })} options={models.map((x) => [x, x])} all={l.defaultModel} />
        <NumberField label={l.maxIntensity} value={form.maxIntensity} min={1} max={5} onChange={(n) => setForm({ ...form, maxIntensity: n })} />
        <NumberField label={l.maxAiCalls} value={form.maxAiCalls} min={0} max={12} onChange={(n) => setForm({ ...form, maxAiCalls: n })} />
        <div className="flex flex-col gap-1 text-sm text-foreground md:col-span-2">
          <span className={labelClass}>{l.speakers}</span>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.lead} onChange={(e) => setForm({ ...form, lead: e.target.checked })} /> {b.roles.lead}
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.color} onChange={(e) => setForm({ ...form, color: e.target.checked })} /> {b.roles.color}
          </label>
        </div>
        <div className="flex flex-col gap-1 text-sm text-foreground md:col-span-2">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.audio} onChange={(e) => setForm({ ...form, audio: e.target.checked })} /> {l.audio}
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.judge} onChange={(e) => setForm({ ...form, judge: e.target.checked })} /> {l.judge}
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" disabled={!settings} checked={form.unsaved && !!settings} onChange={(e) => setForm({ ...form, unsaved: e.target.checked })} /> {l.useUnsaved}
          </label>
        </div>
        <div className="md:col-span-4 flex items-center gap-3">
          <button className={primaryClass} disabled={running || (!form.lead && !form.color)} onClick={run}>
            {running ? l.running : l.run}
          </button>
          <span className="text-xs text-muted-foreground">{l.costNote}</span>
        </div>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      {result && (
        <>
          <p className="text-sm text-muted-foreground">
            {fmt(l.events, { n: result.events })}
            {result.model ? ` · ${result.model}` : ''}
          </p>
          <div className="grid gap-4 lg:grid-cols-2">
            {(['legacy', 'intel'] as const).map((engine) => {
              const r = result[engine];
              return (
                <div key={engine} className={`${cardClass} space-y-3`}>
                  <h3 className="font-semibold text-foreground">
                    {engine === 'intel' ? l.intel : l.legacy} · {fmt(l.aiCalls, { n: r.aiCalls })}
                  </h3>
                  <div className="space-y-2 text-sm">
                    {r.lines.length === 0 && <p className="text-muted-foreground">{l.noLines}</p>}
                    {r.lines.map((line, i) => (
                      <div key={i} className="text-foreground">
                        <span className="text-xs text-muted-foreground">
                          {b.eventTypes[line.eventType as keyof typeof b.eventTypes] ?? line.eventType} · {line.route} · {fmt(b.monitor.intensity, { n: line.intensity })}
                        </span>
                        <p>
                          <strong>{line.speaker === 'lead' ? b.roles.lead : b.roles.color}:</strong> {line.text}
                          {line.audio && (
                            <button className="ml-2 text-xs text-primary hover:underline" onClick={() => play(line.audio!)}>
                              {l.play}
                            </button>
                          )}
                        </p>
                      </div>
                    ))}
                  </div>
                  {r.suppressed.length > 0 && <Details label={l.suppressedTitle} items={r.suppressed.map((s) => `${b.eventTypes[s.eventType as keyof typeof b.eventTypes] ?? s.eventType}: ${b.reasons[s.reason as keyof typeof b.reasons] ?? s.reason}`)} />}
                  <table className="w-full text-xs">
                    <tbody>
                      <tr className="border-t border-border font-semibold">
                        <td className="py-1 text-foreground">{l.metrics.overall}</td>
                        <td className="py-1 text-right text-foreground">{r.metrics.scores.overall}</td>
                      </tr>
                      {Object.entries(r.metrics.scores)
                        .filter(([k]) => k !== 'overall')
                        .map(([k, val]) => (
                          <tr key={k} className="border-t border-border">
                            <td className="py-1 text-muted-foreground">{l.scores[k as keyof typeof l.scores] ?? k}</td>
                            <td className="py-1 text-right text-foreground">{val}</td>
                          </tr>
                        ))}
                      {METRIC_KEYS.map((k) => (
                        <tr key={k} className="border-t border-border">
                          <td className="py-1 text-muted-foreground">{l.metrics[k]}</td>
                          <td className="py-1 text-right text-foreground">{metric(r.metrics[k])}</td>
                        </tr>
                      ))}
                      {r.judged &&
                        Object.entries(r.judged).map(([k, val]) => (
                          <tr key={k} className="border-t border-border">
                            <td className="py-1 text-muted-foreground">{l.judged[k as keyof typeof l.judged] ?? k}</td>
                            <td className="py-1 text-right text-foreground">{val} / 5</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
