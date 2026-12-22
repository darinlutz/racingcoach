'use client';

// The Visual Coaching admin area (docs/visual-coaching.md, Phase 7): Overview (this month's figures), Entitlements
// (what each membership level gets, the site-wide caps and the cost limit), Templates (on or off) and the Lesson
// Inspector (the newest AI lessons, any driver's by account number). Everything through /api/admin/visual-coaching.

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { LANGUAGE_LOCALES } from '@/lib/i18n/languages';
import { VC_LEVELS, type LevelEntitlement, type VisualCoachingSettings } from '@/lib/visualCoaching/entitlementRules';
import { TEMPLATE_IDS } from '@/lib/visualCoaching/lessonSchema';
import type { InspectorRow, VisualCoachingOverview } from '@/lib/visualCoaching/adminReport';

type Tab = 'overview' | 'entitlements' | 'templates' | 'inspector';
const TABS: Tab[] = ['overview', 'entitlements', 'templates', 'inspector'];

type Loaded = { overview: VisualCoachingOverview; settings: VisualCoachingSettings; defaults: VisualCoachingSettings };

const card = 'rounded-xl border border-border bg-card p-4';
const input = 'w-28 rounded-md border border-border bg-background px-2 py-1 text-sm';

export default function VisualCoachingAdmin() {
  const { t } = useLanguage();
  const text = t.visualCoaching.admin;
  const [tab, setTab] = useState<Tab>('overview');
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch('/api/admin/visual-coaching', { cache: 'no-store' }).catch(() => null);
    if (!response?.ok) {
      setError(text.error);
      return;
    }
    setError(null);
    setData((await response.json()) as Loaded);
  }, [text.error]);

  useEffect(() => {
    // The first load; later ones follow saves
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div role="tablist" className="flex flex-wrap gap-2 border-b border-border pb-2">
        {TABS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`rounded-md px-3 py-1.5 text-sm font-semibold ${tab === key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'}`}
          >
            {text.tabs[key]}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-500">
          {error}
        </p>
      )}
      {!data && !error && <p className="text-sm text-muted-foreground">{text.loading}</p>}
      {data && tab === 'overview' && <Overview overview={data.overview} />}
      {data && tab === 'entitlements' && <Entitlements settings={data.settings} defaults={data.defaults} onSaved={load} />}
      {data && tab === 'templates' && <Templates settings={data.settings} onSaved={load} />}
      {tab === 'inspector' && <Inspector />}
    </div>
  );
}

function useFormat() {
  const { t, fmt, language } = useLanguage();
  const text = t.visualCoaching.admin;
  const locale = LANGUAGE_LOCALES[language];
  const num = (v: number | null, digits = 0) => (v === null ? text.none : v.toLocaleString(locale, { maximumFractionDigits: digits }));
  const usd = (v: number | null) => (v === null ? text.none : fmt(text.usd, { value: v.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }));
  const seconds = (ms: number | null) => (ms === null ? text.none : fmt(text.seconds, { seconds: num(ms / 1000, 1) }));
  const minutes = (ms: number | null) => (ms === null ? text.none : fmt(text.minutes, { minutes: num(ms / 60000, 1) }));
  const bytes = (b: number) => (b >= 1e9 ? `${num(b / 1e9, 2)} GB` : `${num(b / 1e6, 1)} MB`);
  const pct = (v: number | null) => (v === null ? text.none : `${num(v, 0)}%`);
  const ofLimit = (value: string, limit: number | null, show: (v: number) => string) => fmt(text.ofLimit, { value, limit: limit === null ? text.noLimit : show(limit) });
  return { text, fmt, num, usd, seconds, minutes, bytes, pct, ofLimit, t };
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function Overview({ overview: o }: { overview: VisualCoachingOverview }) {
  const { text, fmt, num, usd, seconds, minutes, bytes, pct, ofLimit, t } = useFormat();
  const s = text.overview;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{fmt(text.month, { month: o.month })}</p>
      <section className={card} aria-label={s.cost}>
        <h2 className="mb-3 font-semibold">{s.cost}</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label={s.aiCost} value={ofLimit(usd(o.cost.aiUsd), o.cost.limitUsd, (v) => usd(v))} />
          <Stat label={s.siteAiLessons} value={ofLimit(num(o.cost.siteAiLessons), o.cost.siteAiLessonsLimit, (v) => num(v))} />
          <Stat label={s.siteCharacters} value={ofLimit(num(o.cost.siteNarrationCharacters), o.cost.siteNarrationCharactersLimit, (v) => num(v))} />
        </div>
      </section>
      <section className={card} aria-label={s.aiLessons}>
        <h2 className="mb-3 font-semibold">{s.aiLessons}</h2>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label={s.asked} value={num(o.aiLessons.asked)} />
          <Stat label={s.ready} value={num(o.aiLessons.ready)} />
          <Stat label={s.failed} value={num(o.aiLessons.failed)} />
          <Stat label={s.success} value={pct(o.aiLessons.successPct)} />
          <Stat label={s.avgGeneration} value={seconds(o.aiLessons.avgGenerationMs)} />
          <Stat label={s.avgCost} value={usd(o.aiLessons.avgCostUsd)} />
        </div>
      </section>
      <section className={card} aria-label={s.lessons}>
        <h2 className="mb-3 font-semibold">{s.lessons}</h2>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Stat label={s.opened} value={num(o.lessons.opened)} />
          <Stat label={s.completed} value={num(o.lessons.completed)} />
          <Stat label={s.avgDuration} value={minutes(o.lessons.avgDurationMs)} />
          <Stat label={s.drivers} value={num(o.lessons.drivers)} />
          <Stat label={s.saved} value={num(o.lessons.saved)} />
        </div>
        <h3 className="mb-2 mt-4 text-sm font-semibold">{s.popular}</h3>
        {o.lessons.byTemplate.length === 0 ? (
          <p className="text-sm text-muted-foreground">{s.noPlays}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {o.lessons.byTemplate.map((row) => (
              <li key={row.template} className="flex justify-between gap-4 tabular-nums">
                <span>{(t.visualCoaching.card.categories as Record<string, string>)[row.template] ?? row.template}</span>
                <span className="text-muted-foreground">
                  {num(row.opened)} {s.opened.toLowerCase()} · {num(row.completed)} {s.completed.toLowerCase()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={card} aria-label={s.narration}>
        <h2 className="mb-3 font-semibold">{s.narration}</h2>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label={s.clips} value={num(o.narration.clips)} />
          <Stat label={s.characters} value={num(o.narration.characters)} />
          <Stat label={s.elevenLabs} value={num(o.narration.elevenLabsClips)} />
          <Stat label={s.measured} value={num(o.narration.measuredClips)} />
          <Stat label={s.narrationCost} value={o.narration.costUsd === null ? s.notPriced : usd(o.narration.costUsd)} />
          <Stat label={s.storage} value={`${bytes(o.storage.bytes)} · ${fmt(s.inPostgres, { size: bytes(o.storage.inlineBytes) })}`} />
        </div>
      </section>
      <section className={card} aria-label={s.practice}>
        <h2 className="mb-3 font-semibold">{s.practice}</h2>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Stat label={s.started} value={num(o.practice.started)} />
          <Stat label={s.achieved} value={num(o.practice.achieved)} />
          <Stat label={s.stopped} value={num(o.practice.stopped)} />
          <Stat label={s.active} value={num(o.practice.active)} />
          <Stat label={s.avgClosed} value={pct(o.practice.avgGapClosedPct)} />
        </div>
      </section>
    </div>
  );
}

// A limit typed as text: empty is unlimited (null), anything else a whole number
const limitText = (v: number | null) => (v === null ? '' : String(v));
const limitValue = (s: string): number | null | 'bad' => {
  const trimmed = s.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : 'bad';
};

async function saveSettings(settings: VisualCoachingSettings): Promise<{ ok: boolean; problems?: string[] }> {
  const response = await fetch('/api/admin/visual-coaching', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings }),
  }).catch(() => null);
  if (response?.ok) return { ok: true };
  const body = (await response?.json().catch(() => null)) as { problems?: string[] } | null;
  return { ok: false, problems: body?.problems ?? [] };
}

const LEVEL_FLAGS = ['access', 'aiLessons', 'narration', 'coach'] as const;
const LEVEL_LIMITS = ['aiLessonsPerMonth', 'narrationClipsPerMonth', 'savedLessons'] as const;
const SITE_FIELDS = ['siteAiLessonsPerMonth', 'siteNarrationCharactersPerMonth', 'monthlyAiCostLimitUsd', 'narrationPricePer1000Chars'] as const;

function Entitlements({ settings, defaults, onSaved }: { settings: VisualCoachingSettings; defaults: VisualCoachingSettings; onSaved: () => void }) {
  const { text, fmt } = useFormat();
  const e = text.entitlements;
  const [levels, setLevels] = useState(settings.levels);
  const [limits, setLimits] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const l of VC_LEVELS) for (const k of LEVEL_LIMITS) out[`${l}.${k}`] = limitText(settings.levels[l][k]);
    for (const k of SITE_FIELDS) out[k] = limitText(settings[k]);
    return out;
  });
  const [message, setMessage] = useState<string | null>(null);

  const reset = () => {
    setLevels(defaults.levels);
    const out: Record<string, string> = {};
    for (const l of VC_LEVELS) for (const k of LEVEL_LIMITS) out[`${l}.${k}`] = limitText(defaults.levels[l][k]);
    for (const k of SITE_FIELDS) out[k] = limitText(defaults[k]);
    setLimits(out);
    setMessage(null);
  };

  const save = async () => {
    const bad: string[] = [];
    const read = (key: string) => {
      const v = limitValue(limits[key] ?? '');
      if (v === 'bad') bad.push(key);
      return v === 'bad' ? null : v;
    };
    const nextLevels = Object.fromEntries(
      VC_LEVELS.map((l) => [l, { ...levels[l], ...Object.fromEntries(LEVEL_LIMITS.map((k) => [k, read(`${l}.${k}`)])) } as LevelEntitlement])
    ) as VisualCoachingSettings['levels'];
    const next: VisualCoachingSettings = { ...settings, levels: nextLevels, ...Object.fromEntries(SITE_FIELDS.map((k) => [k, read(k)])) };
    if (bad.length) {
      setMessage(fmt(e.problems, { fields: bad.join(', ') }));
      return;
    }
    const result = await saveSettings(next);
    setMessage(result.ok ? e.saved : fmt(e.problems, { fields: (result.problems ?? []).join(', ') || text.error }));
    if (result.ok) onSaved();
  };

  return (
    <div className="space-y-4">
      <p className="max-w-3xl text-sm text-muted-foreground">{e.intro}</p>
      <div className={`${card} overflow-x-auto`}>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="py-1 pr-3">{e.level}</th>
              {LEVEL_FLAGS.map((k) => (
                <th key={k} className="py-1 pr-3">
                  {e[k]}
                </th>
              ))}
              {LEVEL_LIMITS.map((k) => (
                <th key={k} className="py-1 pr-3">
                  {e[k]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {VC_LEVELS.map((l) => (
              <tr key={l} className="border-t border-border">
                <th scope="row" className="py-2 pr-3 text-left font-semibold">
                  {l}
                </th>
                {LEVEL_FLAGS.map((k) => (
                  <td key={k} className="py-2 pr-3">
                    <input
                      type="checkbox"
                      aria-label={`${l} ${e[k]}`}
                      checked={levels[l][k]}
                      disabled={k !== 'access' && !levels[l].access}
                      onChange={(event) => setLevels((v) => ({ ...v, [l]: { ...v[l], [k]: event.target.checked } }))}
                    />
                  </td>
                ))}
                {LEVEL_LIMITS.map((k) => (
                  <td key={k} className="py-2 pr-3">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      inputMode="numeric"
                      aria-label={`${l} ${e[k]}`}
                      placeholder={e.unlimited}
                      value={limits[`${l}.${k}`]}
                      onChange={(event) => setLimits((v) => ({ ...v, [`${l}.${k}`]: event.target.value }))}
                      className={input}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section className={card}>
        <h2 className="mb-3 font-semibold">{e.siteCaps}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {SITE_FIELDS.map((k) => (
            <label key={k} className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{e[k]}</span>
              <input
                type="number"
                min="0"
                step={k === 'monthlyAiCostLimitUsd' || k === 'narrationPricePer1000Chars' ? '0.01' : '1'}
                placeholder={k === 'narrationPricePer1000Chars' ? text.overview.notPriced : e.unlimited}
                value={limits[k]}
                onChange={(event) => setLimits((v) => ({ ...v, [k]: event.target.value }))}
                className={input}
              />
            </label>
          ))}
        </div>
      </section>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void save()} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">
          {e.save}
        </button>
        <button type="button" onClick={reset} className="rounded-md border border-border px-4 py-2 text-sm">
          {e.reset}
        </button>
        {message && (
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {message}
          </span>
        )}
      </div>
    </div>
  );
}

function Templates({ settings, onSaved }: { settings: VisualCoachingSettings; onSaved: () => void }) {
  const { text, fmt, t } = useFormat();
  const [templates, setTemplates] = useState(settings.templates);
  const [message, setMessage] = useState<string | null>(null);
  const toggle = async (id: (typeof TEMPLATE_IDS)[number]) => {
    const next = { ...templates, [id]: !templates[id] };
    const result = await saveSettings({ ...settings, templates: next });
    if (result.ok) {
      setTemplates(next);
      setMessage(text.entitlements.saved);
      onSaved();
    } else setMessage(fmt(text.entitlements.problems, { fields: (result.problems ?? []).join(', ') || text.error }));
  };
  return (
    <div className="space-y-3">
      <p className="max-w-3xl text-sm text-muted-foreground">{text.templates.intro}</p>
      <ul className={`${card} divide-y divide-border`}>
        {TEMPLATE_IDS.map((id) => (
          <li key={id} className="flex items-center justify-between gap-4 py-2">
            <span>{(t.visualCoaching.card.categories as Record<string, string>)[id] ?? id}</span>
            <button
              type="button"
              role="switch"
              aria-checked={templates[id]}
              aria-label={(t.visualCoaching.card.categories as Record<string, string>)[id] ?? id}
              onClick={() => void toggle(id)}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${templates[id] ? 'bg-emerald-500/15 text-emerald-500' : 'bg-secondary text-muted-foreground'}`}
            >
              {templates[id] ? text.templates.on : text.templates.off}
            </button>
          </li>
        ))}
      </ul>
      {message && (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {message}
        </p>
      )}
    </div>
  );
}

type Inspected = {
  id: number;
  userId: number;
  lapId: number;
  referenceId: string;
  trackKey: string;
  car: string;
  areaName: string;
  template: string | null;
  language: string;
  status: string;
  error: string | null;
  evidenceFingerprint: string;
  definition: unknown;
  rationale: string | null;
  dropped: unknown;
  model: string | null;
  rewrites: number | null;
  generationMs: number | null;
  narration: { id: number; spokenText: string; provider: string; alignment: string; durationMs: number; characters: number }[];
};

function Inspector() {
  const { text, seconds, num } = useFormat();
  const i = text.inspector;
  const [failedOnly, setFailedOnly] = useState(false);
  const [rows, setRows] = useState<InspectorRow[] | null>(null);
  const [open, setOpen] = useState<Inspected | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch(`/api/admin/visual-coaching/lessons${failedOnly ? '?failed=1' : ''}`, { cache: 'no-store' }).catch(() => null);
    if (!response?.ok) {
      setError(text.error);
      return;
    }
    setError(null);
    setRows(((await response.json()) as { lessons: InspectorRow[] }).lessons);
  }, [failedOnly, text.error]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const inspect = async (id: number) => {
    const response = await fetch(`/api/admin/visual-coaching/lessons/${id}`, { cache: 'no-store' }).catch(() => null);
    if (!response?.ok) {
      setError(text.error);
      return;
    }
    setOpen(((await response.json()) as { lesson: Inspected }).lesson);
  };

  return (
    <div className="space-y-3">
      <p className="max-w-3xl text-sm text-muted-foreground">{i.intro}</p>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={failedOnly} onChange={(event) => setFailedOnly(event.target.checked)} />
          {i.failedOnly}
        </label>
        <button type="button" onClick={() => void load()} className="rounded-md border border-border px-3 py-1">
          {i.refresh}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-500">
          {error}
        </p>
      )}
      {rows && rows.length === 0 && <p className="text-sm text-muted-foreground">{i.empty}</p>}
      {rows && rows.length > 0 && (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                {[i.lesson, i.account, i.track, i.corner, i.template, i.status, i.model, i.rewrites, i.generation, i.created, ''].map((h, n) => (
                  <th key={n} className="py-1 pr-3">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border align-top">
                  <td className="py-2 pr-3 tabular-nums">{r.id}</td>
                  <td className="py-2 pr-3 tabular-nums">{r.userId}</td>
                  <td className="py-2 pr-3">{r.trackKey}</td>
                  <td className="py-2 pr-3">{r.areaName}</td>
                  <td className="py-2 pr-3">{r.template ?? text.none}</td>
                  <td className={`py-2 pr-3 ${r.status === 'failed' ? 'text-red-500' : ''}`} title={r.error ?? undefined}>
                    {r.status}
                  </td>
                  <td className="py-2 pr-3">{r.model ?? text.none}</td>
                  <td className="py-2 pr-3 tabular-nums">{r.rewrites === null ? text.none : num(r.rewrites)}</td>
                  <td className="py-2 pr-3 tabular-nums">{seconds(r.generationMs)}</td>
                  <td className="py-2 pr-3 tabular-nums">{r.createdAt.slice(0, 16).replace('T', ' ')}</td>
                  <td className="py-2">
                    <button type="button" onClick={() => void inspect(r.id)} className="rounded-md border border-border px-2 py-0.5 text-xs">
                      {i.open}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && (
        <section className={`${card} space-y-3`} aria-label={`${i.lesson} ${open.id}`}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">
              {i.lesson} {open.id} · {open.trackKey} · {open.areaName}
            </h2>
            <button type="button" onClick={() => setOpen(null)} className="rounded-md border border-border px-2 py-0.5 text-xs">
              {i.close}
            </button>
          </div>
          <dl className="grid gap-2 text-sm sm:grid-cols-3">
            {(
              [
                [i.account, String(open.userId)],
                [i.lap, String(open.lapId)],
                [i.reference, open.referenceId],
                [i.template, open.template ?? text.none],
                [i.status, open.status],
                [i.model, open.model ?? text.none],
                [i.language, open.language],
                [i.generation, seconds(open.generationMs)],
                [i.evidence, open.evidenceFingerprint.slice(0, 16)],
              ] as const
            ).map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="break-all">{v}</dd>
              </div>
            ))}
          </dl>
          {open.error && (
            <p className="text-sm text-red-500">
              {i.error}: {open.error}
            </p>
          )}
          {open.rationale && (
            <div>
              <h3 className="text-sm font-semibold">{i.rationale}</h3>
              <p className="text-sm">{open.rationale}</p>
            </div>
          )}
          <Json title={i.dropped} value={open.dropped} />
          <Json title={i.definition} value={open.definition} />
          <div>
            <h3 className="text-sm font-semibold">{i.narration}</h3>
            {open.narration.length === 0 ? (
              <p className="text-sm text-muted-foreground">{i.noClips}</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {open.narration.map((c) => (
                  <li key={c.id}>
                    <span className="text-muted-foreground">
                      {c.provider} · {c.alignment} · {seconds(c.durationMs)} · {num(c.characters)}
                    </span>{' '}
                    {c.spokenText}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

// Stored JSON shown as text: never rendered as markup
function Json({ title, value }: { title: string; value: unknown }) {
  return (
    <details>
      <summary className="cursor-pointer text-sm font-semibold">{title}</summary>
      <pre className="mt-2 max-h-96 overflow-auto rounded-md bg-secondary p-2 text-xs">{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}
