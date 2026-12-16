'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { LANGUAGE_NAMES, LANGUAGES, type Language } from '@/lib/i18n/languages';
import type { ReporterLogEntry } from '@/lib/reporter/log';
import type { ReporterScenario } from '@/lib/reporter/scenarios';
import {
  CATEGORY_THRESHOLDS,
  REPORT_CATEGORIES,
  REPORTER_FREQUENCIES,
  REPORTER_ROLLOUTS,
  REPORTER_STYLES,
  type ReportCategory,
  type ReporterSettings,
  type ReportTrigger,
} from '@/lib/reporter/settings';
import type { ReporterPhrase, ReporterVocabCategory } from '@/lib/reporter/vocabulary';

// Admin > Broadcast Intelligence > Trackside Reporter (docs/broadcast-reporter.md): the Race Broadcast's third voice.
// Its settings (who hears it, personality, AI configuration, categories) share one Save; the triggers table says what
// the live data can support; the vocabulary manager, activity log and Testing Lab work on their own.

const inputClass =
  'w-full px-3 py-2 bg-card border border-border rounded-lg text-foreground text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-colors';
const labelClass = 'block text-xs font-medium text-muted-foreground mb-1';
const buttonClass = 'px-3 py-1.5 rounded-lg text-sm font-semibold border border-border text-foreground hover:border-primary transition-colors disabled:opacity-50';
const primaryClass = 'px-4 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors disabled:opacity-50';
const cardClass = 'bg-secondary rounded-xl border border-border p-4 sm:p-5';

const SECTIONS = ['general', 'ai', 'categories', 'triggers', 'vocabulary', 'log', 'lab'] as const;
type Section = (typeof SECTIONS)[number];
const VOCAB_CATEGORIES: ReporterVocabCategory[] = [...REPORT_CATEGORIES, 'transition', 'handover', 'reply'];

async function json<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? String(response.status));
  return data as T;
}

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m));

export default function TracksideReporterAdmin() {
  const { t } = useLanguage();
  const r = t.reporterAdmin;
  const common = t.broadcastIntel.common;
  const [section, setSection] = useState<Section>('general');
  const [settings, setSettings] = useState<ReporterSettings | null>(null);
  const [saved, setSaved] = useState('');
  const [triggers, setTriggers] = useState<ReportTrigger[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch('/api/admin/broadcast-reporter/settings', { cache: 'no-store' })
      .then((res) => json<{ settings: ReporterSettings; triggers: ReportTrigger[]; models: string[] }>(res))
      .then((d) => {
        setSettings(d.settings);
        setSaved(JSON.stringify(d.settings));
        setTriggers(d.triggers);
        setModels(d.models);
      })
      .catch((e) => setMessage(e.message));
  }, []);

  const dirty = settings !== null && JSON.stringify(settings) !== saved;
  const save = async () => {
    if (!settings) return;
    setSaving(true);
    setMessage('');
    try {
      const d = await json<{ settings: ReporterSettings }>(
        await fetch('/api/admin/broadcast-reporter/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings }) })
      );
      setSettings(d.settings);
      setSaved(JSON.stringify(d.settings));
      setMessage(common.saved);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const settingsSection = section === 'general' || section === 'ai' || section === 'categories';

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{r.intro}</p>
      <div className="flex flex-wrap gap-2" role="tablist">
        {SECTIONS.map((key) => (
          <button
            key={key}
            role="tab"
            aria-selected={section === key}
            onClick={() => setSection(key)}
            className={`px-3 py-1 rounded-lg text-xs font-semibold border transition-colors ${section === key ? 'border-primary text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}
          >
            {r.sections[key]}
          </button>
        ))}
      </div>
      {settingsSection && settings && (
        <div className="flex flex-wrap items-center gap-3">
          <button className={primaryClass} disabled={!dirty || saving} onClick={save}>
            {saving ? common.saving : common.save}
          </button>
          <button className={buttonClass} disabled={!dirty || saving} onClick={() => setSettings(JSON.parse(saved))}>
            {common.cancel}
          </button>
          {dirty && <span className="text-xs text-muted-foreground">{common.unsaved}</span>}
        </div>
      )}
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
      {!settings && settingsSection && <p className="text-sm text-muted-foreground">{common.loading}</p>}
      {section === 'general' && settings && <GeneralSection settings={settings} onChange={setSettings} />}
      {section === 'ai' && settings && <AiSection settings={settings} models={models} onChange={setSettings} />}
      {section === 'categories' && settings && <CategoriesSection settings={settings} onChange={setSettings} />}
      {section === 'triggers' && <TriggersSection triggers={triggers} />}
      {section === 'vocabulary' && <VocabularySection models={models} />}
      {section === 'log' && <LogSection />}
      {section === 'lab' && <LabSection settings={dirty ? settings : null} models={models} />}
    </div>
  );
}

type SectionProps = { settings: ReporterSettings; onChange: (s: ReporterSettings) => void };

function NumberField({ label, value, min, max, step = 1, onChange }: { label: string; value: number; min: number; max: number; step?: number; onChange: (n: number) => void }) {
  return (
    <label className="block">
      <span className={labelClass}>{label}</span>
      <input
        type="number"
        className={inputClass}
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(n);
        }}
      />
    </label>
  );
}

function GeneralSection({ settings, onChange }: SectionProps) {
  const { t } = useLanguage();
  const g = t.reporterAdmin.general;
  const set = <K extends keyof ReporterSettings>(key: K, value: ReporterSettings[K]) => onChange({ ...settings, [key]: value });
  return (
    <div className={`${cardClass} grid gap-4 sm:grid-cols-2`}>
      <label className="block sm:col-span-2">
        <span className={labelClass}>{g.rollout}</span>
        <select className={inputClass} value={settings.rollout} onChange={(e) => set('rollout', e.target.value as ReporterSettings['rollout'])}>
          {REPORTER_ROLLOUTS.map((v) => (
            <option key={v} value={v}>
              {g.rollouts[v]}
            </option>
          ))}
        </select>
      </label>
      <label className="block sm:col-span-2">
        <span className={labelClass}>{g.displayName}</span>
        <input className={inputClass} value={settings.displayName} maxLength={60} onChange={(e) => set('displayName', e.target.value)} />
      </label>
      <label className="block sm:col-span-2">
        <span className={labelClass}>{g.personality}</span>
        <textarea className={inputClass} rows={4} maxLength={1500} value={settings.personality} onChange={(e) => set('personality', e.target.value)} />
      </label>
      <label className="block sm:col-span-2">
        <span className={labelClass}>{g.systemPrompt}</span>
        <textarea className={inputClass} rows={3} maxLength={4000} value={settings.systemPrompt} onChange={(e) => set('systemPrompt', e.target.value)} />
        <span className="text-xs text-muted-foreground">{g.systemPromptHint}</span>
      </label>
      <label className="block">
        <span className={labelClass}>{g.style}</span>
        <select className={inputClass} value={settings.style} onChange={(e) => set('style', e.target.value as ReporterSettings['style'])}>
          {REPORTER_STYLES.map((v) => (
            <option key={v} value={v}>
              {g.styles[v]}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className={labelClass}>{g.frequency}</span>
        <select className={inputClass} value={settings.frequency} onChange={(e) => set('frequency', e.target.value as ReporterSettings['frequency'])}>
          {REPORTER_FREQUENCIES.map((v) => (
            <option key={v} value={v}>
              {g.frequencies[v]}
            </option>
          ))}
        </select>
      </label>
      <NumberField label={g.enthusiasm} value={settings.enthusiasm} min={1} max={5} onChange={(n) => set('enthusiasm', n)} />
      <NumberField label={g.sophistication} value={settings.sophistication} min={1} max={5} onChange={(n) => set('sophistication', n)} />
      <NumberField label={g.maxReportSeconds} value={settings.maxReportSeconds} min={8} max={30} onChange={(n) => set('maxReportSeconds', n)} />
      <NumberField label={g.minIntervalSeconds} value={settings.minIntervalSeconds} min={15} max={600} onChange={(n) => set('minIntervalSeconds', n)} />
      <div className="sm:col-span-2">
        <span className={labelClass}>{g.shares}</span>
        <div className="grid grid-cols-3 gap-3">
          {(['lead', 'color', 'reporter'] as const).map((k) => (
            <NumberField key={k} label={g[k]} value={settings.shares[k]} min={0} max={100} onChange={(n) => set('shares', { ...settings.shares, [k]: n })} />
          ))}
        </div>
        <span className="text-xs text-muted-foreground">{g.sharesHint}</span>
      </div>
    </div>
  );
}

function AiSection({ settings, models, onChange }: SectionProps & { models: string[] }) {
  const { t } = useLanguage();
  const a = t.reporterAdmin.ai;
  const set = <K extends keyof ReporterSettings>(key: K, value: ReporterSettings[K]) => onChange({ ...settings, [key]: value });
  return (
    <div className={`${cardClass} grid gap-4 sm:grid-cols-2`}>
      <label className="block">
        <span className={labelClass}>{a.model}</span>
        <select className={inputClass} value={settings.model ?? ''} onChange={(e) => set('model', e.target.value || null)}>
          <option value="">{a.modelDefault}</option>
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className={labelClass}>{a.fallbackModel}</span>
        <select className={inputClass} value={settings.fallbackModel ?? ''} onChange={(e) => set('fallbackModel', e.target.value || null)}>
          <option value="">{a.noFallback}</option>
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </label>
      <NumberField label={a.temperature} value={settings.temperature} min={0} max={1.2} step={0.05} onChange={(n) => set('temperature', n)} />
      <NumberField label={a.maxOutputTokens} value={settings.maxOutputTokens} min={300} max={6000} step={100} onChange={(n) => set('maxOutputTokens', n)} />
      <NumberField label={a.aiBudget} value={settings.aiBudget} min={1} max={20} onChange={(n) => set('aiBudget', n)} />
      <NumberField label={a.contextLines} value={settings.contextLines} min={0} max={30} onChange={(n) => set('contextLines', n)} />
      <NumberField label={a.contextStories} value={settings.contextStories} min={0} max={10} onChange={(n) => set('contextStories', n)} />
      <NumberField label={a.vocabularyPerReport} value={settings.vocabularyPerReport} min={0} max={25} onChange={(n) => set('vocabularyPerReport', n)} />
      <NumberField label={a.phraseCooldownMinutes} value={settings.phraseCooldownMinutes} min={0} max={240} onChange={(n) => set('phraseCooldownMinutes', n)} />
      <NumberField label={a.similarityThreshold} value={settings.similarityThreshold} min={0.3} max={0.95} step={0.05} onChange={(n) => set('similarityThreshold', n)} />
    </div>
  );
}

function CategoriesSection({ settings, onChange }: SectionProps) {
  const { t } = useLanguage();
  const c = t.reporterAdmin.categories;
  const setCat = (cat: ReportCategory, patch: Partial<ReporterSettings['categories'][ReportCategory]>) =>
    onChange({ ...settings, categories: { ...settings.categories, [cat]: { ...settings.categories[cat], ...patch } } });
  return (
    <div className={`${cardClass} overflow-x-auto`}>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="py-1 pr-3">{c.category}</th>
            <th className="py-1 pr-3">{c.enabled}</th>
            <th className="py-1 pr-3">{c.priority}</th>
            <th className="py-1 pr-3">{c.cooldown}</th>
            <th className="py-1">{c.threshold}</th>
          </tr>
        </thead>
        <tbody>
          {REPORT_CATEGORIES.map((cat) => {
            const s = settings.categories[cat];
            const th = CATEGORY_THRESHOLDS[cat];
            return (
              <tr key={cat} className="border-t border-border">
                <td className="py-2 pr-3 text-foreground">{c.names[cat]}</td>
                <td className="py-2 pr-3">
                  <input type="checkbox" checked={s.enabled} onChange={(e) => setCat(cat, { enabled: e.target.checked })} aria-label={c.names[cat]} />
                </td>
                <td className="py-2 pr-3">
                  <select className={inputClass} value={s.priority} onChange={(e) => setCat(cat, { priority: Number(e.target.value) as 1 | 2 | 3 | 4 })}>
                    {([1, 2, 3, 4] as const).map((p) => (
                      <option key={p} value={p}>
                        {c.priorities[p]}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="py-2 pr-3 w-28">
                  <input type="number" className={inputClass} min={0} max={3600} value={s.cooldownSeconds} onChange={(e) => setCat(cat, { cooldownSeconds: Number(e.target.value) || 0 })} />
                </td>
                <td className="py-2 w-36">
                  {th.unit === 'none' ? (
                    <span className="text-muted-foreground">–</span>
                  ) : (
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        className={inputClass}
                        min={th.min}
                        max={th.max}
                        step={th.max <= 3 ? 0.05 : 0.5}
                        value={s.threshold}
                        onChange={(e) => setCat(cat, { threshold: Number(e.target.value) || 0 })}
                      />
                      <span className="text-xs text-muted-foreground">{c.units[th.unit]}</span>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TriggersSection({ triggers }: { triggers: ReportTrigger[] }) {
  const { t } = useLanguage();
  const tr = t.reporterAdmin.triggers;
  const names = t.reporterAdmin.categories.names;
  const color = { detected: 'text-green-600', estimated: 'text-amber-500', unavailable: 'text-muted-foreground' } as const;
  return (
    <div className={`${cardClass} overflow-x-auto`}>
      <p className="text-sm text-muted-foreground mb-3">{tr.intro}</p>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="py-1 pr-3">{tr.trigger}</th>
            <th className="py-1 pr-3">{t.reporterAdmin.categories.category}</th>
            <th className="py-1 pr-3">{tr.scope}</th>
            <th className="py-1">{tr.availability}</th>
          </tr>
        </thead>
        <tbody>
          {triggers.map((g) => (
            <tr key={g.id} className="border-t border-border align-top">
              <td className="py-2 pr-3 text-foreground">{tr.names[g.id as keyof typeof tr.names] ?? g.id}</td>
              <td className="py-2 pr-3">{names[g.category]}</td>
              <td className="py-2 pr-3">{tr.scopes[g.scope]}</td>
              <td className="py-2">
                <span className={`font-semibold ${color[g.availability]}`}>{tr.availabilities[g.availability]}</span>
                {g.availability === 'unavailable' && (
                  <p className="text-xs text-muted-foreground">{tr.reasons[g.id as keyof typeof tr.reasons] ?? ''}</p>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function VocabularySection({ models }: { models: string[] }) {
  const { t } = useLanguage();
  const v = t.reporterAdmin.vocabulary;
  const names = t.reporterAdmin.categories.names;
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<ReporterVocabCategory | ''>('');
  const [enabled, setEnabled] = useState<'' | 'true' | 'false'>('');
  const [phrases, setPhrases] = useState<ReporterPhrase[] | null>(null);
  const [message, setMessage] = useState('');
  const [newPhrase, setNewPhrase] = useState('');
  const [editing, setEditing] = useState<{ id: string; phrase: string } | null>(null);
  const [importText, setImportText] = useState('');
  const [genCount, setGenCount] = useState(10);
  const [guidance, setGuidance] = useState('');
  const [genModel, setGenModel] = useState('');
  const [generating, setGenerating] = useState(false);
  const [proposals, setProposals] = useState<{ phrase: string; pick: boolean }[]>([]);
  const [extras, setExtras] = useState<{ recent: { phrase: string; at: string }[]; repeated: { phrase: string; count: number }[] } | null>(null);

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams();
      if (search.trim()) q.set('q', search.trim());
      if (category) q.set('category', category);
      if (enabled) q.set('enabled', enabled);
      const d = await json<{ phrases: ReporterPhrase[] }>(await fetch(`/api/admin/broadcast-reporter/vocabulary?${q}`, { cache: 'no-store' }));
      setPhrases(d.phrases);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }, [search, category, enabled]);

  useEffect(() => {
    const timer = setTimeout(load, 250);
    return () => clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    fetch('/api/admin/broadcast-reporter/log', { cache: 'no-store' })
      .then((res) => json<{ recent: { phrase: string; at: string }[]; repeated: { phrase: string; count: number }[] }>(res))
      .then(setExtras)
      .catch(() => setExtras(null));
  }, []);

  const post = async (list: string[], source: 'admin' | 'import' | 'generated') => {
    if (!category) {
      setMessage(v.pickCategory);
      return false;
    }
    try {
      const d = await json<{ added: number; skipped: number }>(
        await fetch('/api/admin/broadcast-reporter/vocabulary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phrases: list.map((phrase) => ({ category, phrase })), source }),
        })
      );
      setMessage(fill(v.imported, d));
      await load();
      return true;
    } catch (e) {
      setMessage((e as Error).message);
      return false;
    }
  };
  const patch = async (id: string, body: Record<string, unknown>) => {
    try {
      await json(await fetch(`/api/admin/broadcast-reporter/vocabulary/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
      await load();
    } catch (e) {
      setMessage((e as Error).message);
    }
  };
  const remove = async (id: string) => {
    if (!window.confirm(v.confirmRemove)) return;
    try {
      await json(await fetch(`/api/admin/broadcast-reporter/vocabulary/${encodeURIComponent(id)}`, { method: 'DELETE' }));
      await load();
    } catch (e) {
      setMessage((e as Error).message);
    }
  };
  const generate = async () => {
    if (!category) {
      setMessage(v.pickCategory);
      return;
    }
    setGenerating(true);
    setMessage('');
    try {
      const d = await json<{ phrases: string[] }>(
        await fetch('/api/admin/broadcast-reporter/vocabulary/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ category, count: genCount, guidance, model: genModel || undefined }),
        })
      );
      setProposals(d.phrases.map((phrase) => ({ phrase, pick: true })));
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className={`${cardClass} space-y-3`}>
        <div className="grid gap-3 sm:grid-cols-3">
          <input className={inputClass} placeholder={v.search} value={search} onChange={(e) => setSearch(e.target.value)} />
          <select className={inputClass} value={category} onChange={(e) => setCategory(e.target.value as ReporterVocabCategory | '')}>
            <option value="">{v.allCategories}</option>
            {VOCAB_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {names[c]}
              </option>
            ))}
          </select>
          <select className={inputClass} value={enabled} onChange={(e) => setEnabled(e.target.value as '' | 'true' | 'false')}>
            <option value="">{v.all}</option>
            <option value="true">{v.enabledOnly}</option>
            <option value="false">{v.disabledOnly}</option>
          </select>
        </div>
        <div className="flex gap-2">
          <input className={inputClass} placeholder={v.newPhrase} value={newPhrase} maxLength={200} onChange={(e) => setNewPhrase(e.target.value)} />
          <button
            className={buttonClass}
            disabled={!newPhrase.trim()}
            onClick={async () => {
              if (await post([newPhrase], 'admin')) setNewPhrase('');
            }}
          >
            {v.add}
          </button>
        </div>
        {message && <p className="text-sm text-muted-foreground">{message}</p>}
        {phrases && <p className="text-xs text-muted-foreground">{fill(v.count, { n: phrases.length })}</p>}
        <ul className="divide-y divide-border max-h-[28rem] overflow-y-auto">
          {(phrases ?? []).map((p) => (
            <li key={p.id} className="py-2 flex flex-wrap items-center gap-2 text-sm">
              {editing?.id === p.id ? (
                <>
                  <input className={`${inputClass} flex-1`} value={editing.phrase} maxLength={200} onChange={(e) => setEditing({ id: p.id, phrase: e.target.value })} />
                  <button
                    className={buttonClass}
                    onClick={async () => {
                      await patch(p.id, { phrase: editing.phrase });
                      setEditing(null);
                    }}
                  >
                    {v.save}
                  </button>
                  <button className={buttonClass} onClick={() => setEditing(null)}>
                    {v.cancel}
                  </button>
                </>
              ) : (
                <>
                  <span className={`flex-1 ${p.enabled ? 'text-foreground' : 'text-muted-foreground line-through'}`}>{p.phrase}</span>
                  <span className="text-xs text-muted-foreground">{names[p.category]}</span>
                  <span className="text-xs text-muted-foreground">{v.source[p.source]}</span>
                  {p.usageCount ? <span className="text-xs text-muted-foreground">{fill(v.used, { n: p.usageCount })}</span> : null}
                  <button className={buttonClass} onClick={() => setEditing({ id: p.id, phrase: p.phrase })}>
                    {v.edit}
                  </button>
                  <button className={buttonClass} onClick={() => patch(p.id, { enabled: !p.enabled })}>
                    {p.enabled ? v.disable : v.enable}
                  </button>
                  <button className={buttonClass} onClick={() => remove(p.id)}>
                    {v.remove}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className={`${cardClass} space-y-2`}>
          <h3 className="text-sm font-semibold text-foreground">{v.import}</h3>
          <p className="text-xs text-muted-foreground">{v.importHint}</p>
          <textarea className={inputClass} rows={5} value={importText} onChange={(e) => setImportText(e.target.value)} />
          <button
            className={buttonClass}
            disabled={!importText.trim()}
            onClick={async () => {
              const list = importText.split('\n').map((l) => l.trim()).filter(Boolean);
              if (await post(list, 'import')) setImportText('');
            }}
          >
            {v.importButton}
          </button>
        </div>
        <div className={`${cardClass} space-y-2`}>
          <h3 className="text-sm font-semibold text-foreground">{v.generate}</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            <NumberField label={v.generateCount} value={genCount} min={1} max={30} onChange={setGenCount} />
            <label className="block">
              <span className={labelClass}>{t.reporterAdmin.ai.model}</span>
              <select className={inputClass} value={genModel} onChange={(e) => setGenModel(e.target.value)}>
                <option value="">{t.reporterAdmin.ai.modelDefault}</option>
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block">
            <span className={labelClass}>{v.guidance}</span>
            <input className={inputClass} value={guidance} maxLength={500} onChange={(e) => setGuidance(e.target.value)} />
          </label>
          <button className={buttonClass} disabled={generating} onClick={generate}>
            {generating ? v.generating : v.generateButton}
          </button>
          {proposals.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">{v.proposals}</p>
              {proposals.map((p, i) => (
                <label key={p.phrase} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={p.pick} onChange={(e) => setProposals(proposals.map((q, j) => (j === i ? { ...q, pick: e.target.checked } : q)))} />
                  {p.phrase}
                </label>
              ))}
              <button
                className={buttonClass}
                onClick={async () => {
                  if (await post(proposals.filter((p) => p.pick).map((p) => p.phrase), 'generated')) setProposals([]);
                }}
              >
                {v.addSelected}
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className={cardClass}>
          <h3 className="text-sm font-semibold text-foreground mb-2">{v.repeated}</h3>
          {extras?.repeated.length ? (
            <ul className="text-sm space-y-1">
              {extras.repeated.map((p) => (
                <li key={p.phrase}>
                  {p.phrase} <span className="text-xs text-muted-foreground">×{p.count}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{v.none}</p>
          )}
        </div>
        <div className={cardClass}>
          <h3 className="text-sm font-semibold text-foreground mb-2">{v.recent}</h3>
          {extras?.recent.length ? (
            <ul className="text-sm space-y-1">
              {extras.recent.map((p) => (
                <li key={p.phrase + p.at}>
                  {p.phrase} <span className="text-xs text-muted-foreground">{new Date(p.at).toLocaleTimeString()}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{v.none}</p>
          )}
        </div>
      </div>
    </div>
  );
}

function LogSection() {
  const { t } = useLanguage();
  const l = t.reporterAdmin.log;
  const names = t.reporterAdmin.categories.names;
  const [log, setLog] = useState<ReporterLogEntry[] | null>(null);
  const [message, setMessage] = useState('');
  const load = useCallback(() => {
    fetch('/api/admin/broadcast-reporter/log', { cache: 'no-store' })
      .then((res) => json<{ log: ReporterLogEntry[] }>(res))
      .then((d) => setLog(d.log))
      .catch((e) => setMessage(e.message));
  }, []);
  useEffect(load, [load]);
  return (
    <div className={`${cardClass} space-y-3`}>
      <button className={buttonClass} onClick={load}>
        {l.refresh}
      </button>
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
      {log && log.length === 0 && <p className="text-sm text-muted-foreground">{l.empty}</p>}
      <ul className="divide-y divide-border">
        {(log ?? []).map((e, i) => (
          <li key={`${e.at}-${i}`} className="py-3 text-sm space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">{new Date(e.at).toLocaleTimeString()}</span>
              <span className={`text-xs font-semibold ${e.outcome === 'broadcast' ? 'text-green-600' : 'text-amber-500'}`}>
                {e.outcome === 'broadcast' ? l.broadcast : l.suppressed}
              </span>
              <span className="text-xs text-muted-foreground">{e.mode === 'joined' ? l.joined : l.report}</span>
              <span className="font-medium text-foreground">{names[e.category as ReportCategory] ?? e.category}</span>
              <span className="text-xs text-muted-foreground">{e.trigger}</span>
              <span className="text-xs text-muted-foreground">P{e.priority} · {e.confidence}</span>
              {e.storyStage && <span className="text-xs text-muted-foreground">{fill(l.story, { stage: e.storyStage })}</span>}
              {e.reason && (
                <span className="text-xs text-muted-foreground">
                  {l.reason}: {e.reason}
                </span>
              )}
              {e.model && (
                <span className="text-xs text-muted-foreground">
                  {l.model}: {e.model}
                </span>
              )}
              {e.latencyMs != null && <span className="text-xs text-muted-foreground">{fill(l.latency, { ms: e.latencyMs })}</span>}
              {e.costUsd != null && <span className="text-xs text-muted-foreground">{fill(l.cost, { usd: e.costUsd.toFixed(5) })}</span>}
            </div>
            {e.drivers.length > 0 && <p className="text-xs text-muted-foreground">{e.drivers.join(', ')}</p>}
            {Object.keys(e.facts).length > 0 && (
              <p className="text-xs text-muted-foreground">
                {l.facts}: {Object.entries(e.facts).map(([k, val]) => `${k} ${val}`).join(' · ')}
              </p>
            )}
            {e.commentary.map((c, j) => (
              <p key={j} className="text-foreground">
                <span className="font-semibold">{c.speaker}:</span> {c.text}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

type LabResult = {
  headline: string;
  lines: { speaker: string; text: string; intensity: number; audio?: string }[];
  dropped: { speaker: string; reason: string }[];
  phrases: string[];
  model: string | null;
  ms: number;
};

function LabSection({ settings, models }: { settings: ReporterSettings | null; models: string[] }) {
  const { t, language } = useLanguage();
  const lab = t.reporterAdmin.lab;
  const [scenarios, setScenarios] = useState<ReporterScenario[]>([]);
  const [scenario, setScenario] = useState('');
  const [lang, setLang] = useState<Language>(language);
  const [model, setModel] = useState('');
  const [audio, setAudio] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<LabResult | null>(null);
  const [message, setMessage] = useState('');
  const player = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    fetch('/api/admin/broadcast-reporter/lab', { cache: 'no-store' })
      .then((res) => json<{ scenarios: ReporterScenario[] }>(res))
      .then((d) => {
        setScenarios(d.scenarios);
        setScenario(d.scenarios[0]?.id ?? '');
      })
      .catch((e) => setMessage(e.message));
  }, []);

  const playAll = async (lines: LabResult['lines']) => {
    for (const line of lines) {
      if (!line.audio) continue;
      const el = new Audio(`data:audio/mpeg;base64,${line.audio}`);
      player.current = el;
      await new Promise<void>((resolve) => {
        el.onended = () => resolve();
        el.onerror = () => resolve();
        el.play().catch(() => resolve());
      });
    }
  };

  const run = async () => {
    setRunning(true);
    setMessage('');
    setResult(null);
    try {
      const d = await json<LabResult>(
        await fetch('/api/admin/broadcast-reporter/lab', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scenario, language: lang, model: model || undefined, audio, settings: settings ?? undefined }),
        })
      );
      setResult(d);
      if (audio) void playAll(d.lines);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setRunning(false);
    }
  };
  const current = scenarios.find((s) => s.id === scenario);
  const speakerName = (s: string) => (s === 'lead' ? t.raceAnnouncers.lead : s === 'color' ? t.raceAnnouncers.color : t.raceAnnouncers.reporter);

  return (
    <div className={`${cardClass} space-y-3`}>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className={labelClass}>{lab.scenario}</span>
          <select className={inputClass} value={scenario} onChange={(e) => setScenario(e.target.value)}>
            {scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {lab.scenarios[s.id as keyof typeof lab.scenarios] ?? s.id}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>{lab.language}</span>
          <select className={inputClass} value={lang} onChange={(e) => setLang(e.target.value as Language)}>
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {LANGUAGE_NAMES[l]}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>{lab.model}</span>
          <select className={inputClass} value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">{t.reporterAdmin.ai.modelDefault}</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
      </div>
      {current && <p className="text-xs text-muted-foreground">{lab.formats[current.format]}</p>}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />
        {lab.audio}
      </label>
      {settings && <p className="text-xs text-muted-foreground">{lab.useUnsaved}</p>}
      <button className={primaryClass} disabled={running || !scenario} onClick={run}>
        {running ? lab.running : lab.run}
      </button>
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
      {result && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {lab.headline}: {result.headline}
          </p>
          {result.lines.length === 0 && <p className="text-sm text-muted-foreground">{lab.noLines}</p>}
          {result.lines.map((line, i) => (
            <div key={i} className="flex items-start gap-2 text-sm">
              <span className="font-semibold text-foreground shrink-0">{speakerName(line.speaker)}:</span>
              <span className="flex-1 text-foreground">{line.text}</span>
              {line.audio && (
                <button className={buttonClass} onClick={() => void playAll([line])} aria-label={speakerName(line.speaker)}>
                  ▶
                </button>
              )}
            </div>
          ))}
          {result.dropped.map((d, i) => (
            <p key={i} className="text-xs text-amber-500">
              {speakerName(d.speaker)} · {fill(lab.dropped, { reason: d.reason })}
            </p>
          ))}
          {result.phrases.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {lab.phrases}: {result.phrases.join(' · ')}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{fill(lab.took, { ms: result.ms, model: result.model ?? '–' })}</p>
        </div>
      )}
    </div>
  );
}
