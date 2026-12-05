'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { MAP_FEATURES, MAP_TIERS, type MapFeature, type MapServicesSettings, type MapTier } from '@/lib/track3d/mapAccess';
import type { MapUsageReport } from '@/lib/track3d/mapServicesStore';

// Admin > 3D Map Services (docs/track-3d-analysis.md, phase 7): the map providers (on/off, whether this server has
// their credentials, their health), the default mode and fallback, what each membership level may use, the monthly
// limits and the prices behind the cost estimates, and this month's usage. Measured figures are kept apart from
// estimates and from what browsers report.

type State = {
  settings: MapServicesSettings;
  updatedAt: string | null;
  configured: { esri: boolean; cesiumIon: boolean; google: boolean; meteredServices: boolean };
  measured: { esriFetchesToday: number; esriDailyLimit: number };
  esriDefaultPer1000: number;
  report: MapUsageReport;
};

const PROVIDERS = ['esri', 'cesiumIon', 'google'] as const;
const LIMITS = ['sessionsPerUserMonth', 'photorealPerMonth', 'photorealPerUserMonth', 'monthlyBudgetUsd'] as const;
const PRICES = ['googlePer1000Roots', 'cesiumIonMonthly', 'esriPer1000Tiles'] as const;

const card = 'rounded-xl border border-border bg-card p-4 sm:p-5';
const input = 'w-28 rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground';

export default function MapServicesManager() {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.track3d.mapServices;
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<MapServicesSettings | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/map-services');
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      setMessage({ kind: 'error', text: data?.error ?? t.loadFailed });
      return;
    }
    setState(data);
    setDraft(data.settings);
  }, [t.loadFailed]);
  useEffect(() => {
    // Loaded once the page is open (an Admin's own page; nothing is fetched for anyone else)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setMessage(null);
    const res = await fetch('/api/admin/map-services', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: draft }) });
    const data = await res.json().catch(() => null);
    setSaving(false);
    if (!res.ok || !data) {
      setMessage({ kind: 'error', text: data?.error ?? t.saveFailed });
      return;
    }
    setState(data);
    setDraft(data.settings);
    setMessage({ kind: 'ok', text: t.saved });
  };

  if (!state || !draft) {
    return <p className="text-sm text-muted-foreground">{message?.text ?? t.loading}</p>;
  }
  const { report } = state;
  const money = (usd: number) => usd.toLocaleString(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
  const n = (v: number) => v.toLocaleString(locale);
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.settings);
  const setProvider = (p: (typeof PROVIDERS)[number], on: boolean) => setDraft({ ...draft, providers: { ...draft.providers, [p]: on } });
  const toggleFeature = (tier: MapTier, f: MapFeature) => {
    const list = draft.access[tier];
    setDraft({ ...draft, access: { ...draft.access, [tier]: list.includes(f) ? list.filter((x) => x !== f) : MAP_FEATURES.filter((x) => x === f || list.includes(x)) } });
  };
  const numberField = (group: 'limits' | 'prices', key: string, value: number | null, placeholder: string) => (
    <input
      type="number"
      min={0}
      step="any"
      value={value ?? ''}
      placeholder={placeholder}
      onChange={(e) =>
        setDraft({ ...draft, [group]: { ...draft[group], [key]: e.target.value === '' ? null : Number(e.target.value) } } as MapServicesSettings)
      }
      className={input}
    />
  );
  const health = (p: (typeof PROVIDERS)[number]) => report.providers.find((x) => x.provider === p);
  const budget = draft.limits.monthlyBudgetUsd;
  const minutes = (s: number | null) => (s === null ? '—' : fmt(t.usage.minutes, { n: (s / 60).toLocaleString(locale, { maximumFractionDigits: 1 }) }));

  return (
    <div className="space-y-5">
      {!state.configured.meteredServices && <p className="rounded-lg border border-red-400/50 bg-red-500/10 px-4 py-3 text-sm text-red-200">{t.stopped}</p>}

      {/* Providers */}
      <section className={card} aria-labelledby="map-providers">
        <h2 id="map-providers" className="text-lg font-bold text-foreground">{t.providers.title}</h2>
        <p className="mb-3 text-sm text-muted-foreground">{t.providers.intro}</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 pr-3">{t.providers.provider}</th>
                <th className="py-1 pr-3">{t.providers.enabled}</th>
                <th className="py-1 pr-3">{t.providers.credentials}</th>
                <th className="py-1 pr-3">{t.providers.errors24h}</th>
                <th className="py-1">{t.providers.lastError}</th>
              </tr>
            </thead>
            <tbody>
              {PROVIDERS.map((p) => {
                const h = health(p);
                return (
                  <tr key={p} className="border-t border-border align-top">
                    <td className="py-2 pr-3">
                      <p className="font-semibold text-foreground">{t.providers.names[p]}</p>
                      <p className="text-xs text-muted-foreground">{t.providers.uses[p]}</p>
                    </td>
                    <td className="py-2 pr-3">
                      <input type="checkbox" checked={draft.providers[p]} onChange={(e) => setProvider(p, e.target.checked)} className="accent-primary" aria-label={t.providers.names[p]} />
                    </td>
                    <td className={`py-2 pr-3 ${state.configured[p] ? 'text-emerald-300' : 'text-amber-300'}`}>
                      {state.configured[p] ? t.providers.configured : t.providers.missing[p]}
                    </td>
                    <td className="py-2 pr-3 tele-num">{h ? n(h.errors24h) : 0}</td>
                    <td className="py-2 text-xs text-muted-foreground">{h?.lastError ? `${h.lastError} (${new Date(h.lastErrorAt!).toLocaleString(locale)})` : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Defaults and fallback */}
      <section className={card} aria-labelledby="map-defaults">
        <h2 id="map-defaults" className="text-lg font-bold text-foreground">{t.defaults.title}</h2>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-3 text-sm">
          <label className="flex items-center gap-2">
            <span className="text-muted-foreground">{t.defaults.mode}</span>
            <select value={draft.defaults.mode} onChange={(e) => setDraft({ ...draft, defaults: { ...draft.defaults, mode: e.target.value as MapServicesSettings['defaults']['mode'] } })} className={input + ' w-auto'}>
              {(['satellite2d', 'satellite3d', 'photoreal', 'engineering'] as const).map((m) => (
                <option key={m} value={m}>{dictionary.track3d.modes[m]}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-muted-foreground">{t.defaults.imagery}</span>
            <select value={draft.defaults.imagery} onChange={(e) => setDraft({ ...draft, defaults: { ...draft.defaults, imagery: e.target.value as 'esri' | 'none' } })} className={input + ' w-auto'}>
              <option value="esri">{t.providers.names.esri}</option>
              <option value="none">{t.defaults.none}</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-muted-foreground">{t.defaults.terrain}</span>
            <select value={draft.defaults.terrain} onChange={(e) => setDraft({ ...draft, defaults: { ...draft.defaults, terrain: e.target.value as 'cesiumWorldTerrain' | 'none' } })} className={input + ' w-auto'}>
              <option value="cesiumWorldTerrain">{t.providers.names.cesiumIon}</option>
              <option value="none">{t.defaults.none}</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-muted-foreground">{t.defaults.fallback}</span>
            <select value={draft.fallback} onChange={(e) => setDraft({ ...draft, fallback: e.target.value as 'satellite3d' | 'engineering' })} className={input + ' w-auto'}>
              <option value="satellite3d">{dictionary.track3d.modes.satellite3d}</option>
              <option value="engineering">{dictionary.track3d.modes.engineering}</option>
            </select>
          </label>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{t.defaults.note}</p>
      </section>

      {/* Access per membership level */}
      <section className={card} aria-labelledby="map-access">
        <h2 id="map-access" className="text-lg font-bold text-foreground">{t.access.title}</h2>
        <p className="mb-3 text-sm text-muted-foreground">{t.access.intro}</p>
        <div className="overflow-x-auto">
          <table className="text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 pr-6">{t.access.feature}</th>
                {MAP_TIERS.map((tier) => (
                  <th key={tier} className="px-3 py-1 text-center">{dictionary.track3d.mapServices.tiers[tier]}</th>
                ))}
                <th className="px-3 py-1 text-center">{t.access.admins}</th>
              </tr>
            </thead>
            <tbody>
              {MAP_FEATURES.map((f) => (
                <tr key={f} className="border-t border-border">
                  <td className="py-1.5 pr-6">
                    <p className="text-foreground">{t.features[f]}</p>
                  </td>
                  {MAP_TIERS.map((tier) => (
                    <td key={tier} className="px-3 py-1.5 text-center">
                      <input type="checkbox" checked={draft.access[tier].includes(f)} onChange={() => toggleFeature(tier, f)} className="accent-primary" aria-label={`${t.features[f]}: ${t.tiers[tier]}`} />
                    </td>
                  ))}
                  <td className="px-3 py-1.5 text-center text-emerald-300">✓</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{t.access.note}</p>
      </section>

      {/* Limits and prices */}
      <section className={card} aria-labelledby="map-limits">
        <h2 id="map-limits" className="text-lg font-bold text-foreground">{t.limits.title}</h2>
        <p className="mb-3 text-sm text-muted-foreground">{t.limits.intro}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {LIMITS.map((key) => (
            <label key={key} className="flex items-center justify-between gap-3 text-sm">
              <span className="text-muted-foreground">{t.limits[key]}</span>
              {numberField('limits', key, draft.limits[key], t.limits.none)}
            </label>
          ))}
        </div>
        <h3 className="mt-4 text-sm font-semibold text-foreground">{t.prices.title}</h3>
        <p className="mb-2 text-xs text-muted-foreground">{t.prices.intro}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {PRICES.map((key) => (
            <label key={key} className="flex items-center justify-between gap-3 text-sm">
              <span className="text-muted-foreground">{t.prices[key]}</span>
              {numberField('prices', key, draft.prices[key], key === 'esriPer1000Tiles' ? fmt(t.prices.serverDefault, { n: String(state.esriDefaultPer1000) }) : '')}
            </label>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={save} disabled={!dirty || saving} className="rounded-lg bg-primary px-5 py-2 text-sm font-semibold text-white hover:bg-primary-strong disabled:opacity-40" data-track="map-services-save">
          {saving ? t.saving : t.save}
        </button>
        {dirty && <button type="button" onClick={() => setDraft(state.settings)} className="text-sm text-muted-foreground hover:text-foreground">{t.discard}</button>}
        {message && <p className={`text-sm ${message.kind === 'ok' ? 'text-emerald-300' : 'text-red-300'}`} role="status">{message.text}</p>}
        {state.updatedAt && <p className="ml-auto text-xs text-muted-foreground">{fmt(t.updatedAt, { at: new Date(state.updatedAt).toLocaleString(locale) })}</p>}
      </div>

      {/* Usage this month */}
      <section className={card} aria-labelledby="map-usage">
        <h2 id="map-usage" className="text-lg font-bold text-foreground">{fmt(t.usage.title, { month: report.month })}</h2>
        <p className="mb-3 text-sm text-muted-foreground">{t.usage.intro}</p>
        <div className="grid gap-4 md:grid-cols-3">
          <div>
            <h3 className="tele-label mb-1">{t.usage.measured}</h3>
            <dl className="space-y-1 text-sm">
              <Row label={t.usage.sessions} value={n(report.usage.sessions)} />
              <Row label={t.usage.sessionsToday} value={n(report.sessionsToday)} />
              <Row label={t.usage.photorealSessions} value={`${n(report.usage.photorealSessions)}${draft.limits.photorealPerMonth !== null ? ` / ${n(draft.limits.photorealPerMonth)}` : ''}`} />
              <Row label={t.usage.averageSession} value={minutes(report.averageSessionSeconds)} />
              <Row label={t.usage.esriFetchesToday} value={`${n(state.measured.esriFetchesToday)} / ${n(state.measured.esriDailyLimit)}`} />
            </dl>
            <p className="mt-1 text-[11px] text-muted-foreground">{t.usage.esriFetchesNote}</p>
          </div>
          <div>
            <h3 className="tele-label mb-1">{t.usage.estimated}</h3>
            <dl className="space-y-1 text-sm">
              <Row label={t.providers.names.google} value={money(report.cost.google)} />
              <Row label={t.providers.names.esri} value={money(report.cost.esri)} />
              <Row label={t.providers.names.cesiumIon} value={money(report.cost.cesium)} />
              <Row label={t.usage.total} value={`${money(report.cost.total)}${budget !== null ? ` / ${money(budget)}` : ''}`} strong />
            </dl>
            <p className="mt-1 text-[11px] text-muted-foreground">{t.usage.estimatedNote}</p>
          </div>
          <div>
            <h3 className="tele-label mb-1">{t.usage.reported}</h3>
            <dl className="space-y-1 text-sm">
              <Row label={t.usage.imageryTiles} value={n(report.reportedTiles.imagery)} />
              <Row label={t.usage.terrainTiles} value={n(report.reportedTiles.terrain)} />
              <Row label={t.usage.photorealTiles} value={n(report.reportedTiles.photoreal)} />
            </dl>
            <p className="mt-1 text-[11px] text-muted-foreground">{t.usage.reportedNote}</p>
          </div>
        </div>

        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <div>
            <h3 className="mb-1 text-sm font-semibold text-foreground">{t.usage.byTier}</h3>
            <SimpleTable
              head={[t.usage.tier, t.usage.sessions, t.usage.photorealSessions, t.usage.users]}
              rows={report.byTier.map((r) => [t.tiers[r.tier as MapTier] ?? r.tier, n(r.sessions), n(r.photoreal), n(r.users)])}
              empty={t.usage.none}
            />
            <h3 className="mb-1 mt-4 text-sm font-semibold text-foreground">{t.usage.byMode}</h3>
            <SimpleTable
              head={[t.usage.mode, t.usage.sessions]}
              rows={report.byMode.map((r) => [dictionary.track3d.modes[r.mode as keyof typeof dictionary.track3d.modes] ?? r.mode, n(r.sessions)])}
              empty={t.usage.none}
            />
          </div>
          <div>
            <h3 className="mb-1 text-sm font-semibold text-foreground">{t.usage.topUsers}</h3>
            <SimpleTable
              head={[t.usage.user, t.usage.tier, t.usage.sessions, t.usage.photorealSessions, t.usage.time]}
              rows={report.topUsers.map((u) => [u.name ?? t.usage.deleted, t.tiers[u.tier as MapTier] ?? u.tier, n(u.sessions), n(u.photoreal), minutes(u.seconds)])}
              empty={t.usage.none}
            />
          </div>
        </div>

        <h3 className="mb-1 mt-5 text-sm font-semibold text-foreground">{t.usage.errors}</h3>
        <SimpleTable
          head={[t.usage.when, t.providers.provider, t.usage.mode, t.usage.tier, t.usage.message, t.usage.fallback]}
          rows={report.recentErrors.map((e) => [
            new Date(e.at).toLocaleString(locale),
            t.providers.names[e.provider as (typeof PROVIDERS)[number]] ?? e.provider,
            dictionary.track3d.modes[e.mode as keyof typeof dictionary.track3d.modes] ?? e.mode,
            t.tiers[e.tier as MapTier] ?? e.tier,
            e.message ?? '—',
            e.fallbackTo ? (dictionary.track3d.modes[e.fallbackTo as keyof typeof dictionary.track3d.modes] ?? e.fallbackTo) : '—',
          ])}
          empty={t.usage.noErrors}
        />
      </section>
    </div>
  );
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={`tele-num ${strong ? 'font-semibold text-foreground' : 'text-foreground'}`}>{value}</dd>
    </div>
  );
}

function SimpleTable({ head, rows, empty }: { head: string[]; rows: string[][]; empty: string }) {
  if (rows.length === 0) return <p className="text-xs text-muted-foreground">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="text-left text-muted-foreground">
          <tr>
            {head.map((h) => (
              <th key={h} className="py-1 pr-3 font-normal">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-border">
              {r.map((c, j) => (
                <td key={j} className="py-1 pr-3 text-foreground">{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
