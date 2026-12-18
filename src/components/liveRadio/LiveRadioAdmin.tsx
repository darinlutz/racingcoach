'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { COMM_CATEGORIES, COMM_PROFILES, SESSION_KINDS, type CommsSettings, type CommProfile, type ProfileSettings } from '@/lib/liveRadio/comms';
import type { DecisionRow, DecisionSummary } from '@/lib/liveRadio/commsStore';
import { DECISIONS } from '@/lib/liveRadio/radioEngine';

// Admin > Live Radio (docs/live-radio.md): the Intelligent Radio Decision Engine's Communication Intelligence
// settings (GET/PUT /api/admin/live-radio/comms) and the Communication Decision Log (GET /api/admin/live-radio/decisions).

const input = 'w-full rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground';
const card = 'rounded-xl border border-border bg-card p-4';
const heading = 'text-sm font-bold uppercase tracking-widest text-foreground';

export default function LiveRadioAdmin() {
  const { t } = useLanguage();
  const a = t.liveRadio.admin;
  const [tab, setTab] = useState<'settings' | 'log'>('settings');
  return (
    <div className="mt-6 space-y-4">
      <div className="flex overflow-hidden rounded-md border border-border text-sm w-fit">
        {(['settings', 'log'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`px-4 py-2 font-semibold ${tab === k ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {a.tabs[k]}
          </button>
        ))}
      </div>
      {tab === 'settings' ? <SettingsEditor /> : <DecisionLog />}
    </div>
  );
}

function NumberField({ value, onChange, step = 1, nullable = false, placeholder }: { value: number | null; onChange: (v: number | null) => void; step?: number; nullable?: boolean; placeholder?: string }) {
  return (
    <input
      type="number"
      step={step}
      value={value ?? ''}
      placeholder={placeholder}
      onChange={(e) => {
        const raw = e.target.value.trim();
        if (raw === '') onChange(nullable ? null : 0);
        else if (Number.isFinite(Number(raw))) onChange(Number(raw));
      }}
      className={input}
    />
  );
}

function SettingsEditor() {
  const { t } = useLanguage();
  const s = t.liveRadio.admin.settings;
  const [settings, setSettings] = useState<CommsSettings | null>(null);
  const [defaults, setDefaults] = useState<CommsSettings | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed' | 'loadFailed'>('idle');

  useEffect(() => {
    fetch('/api/admin/live-radio/comms', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((body) => {
        setSettings(body.settings);
        setDefaults(body.defaults);
      })
      .catch(() => setStatus('loadFailed'));
  }, []);

  const save = async () => {
    if (!settings) return;
    setStatus('saving');
    try {
      const response = await fetch('/api/admin/live-radio/comms', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.settings) throw new Error();
      setSettings(body.settings);
      setStatus('saved');
    } catch {
      setStatus('failed');
    }
  };

  if (status === 'loadFailed') return <p className="text-sm text-red-500">{s.loadFailed}</p>;
  if (!settings) return <p className="text-sm text-muted-foreground">…</p>;

  const set = (patch: Partial<CommsSettings>) => {
    setSettings({ ...settings, ...patch });
    setStatus('idle');
  };
  const setProfile = (p: CommProfile, patch: Partial<ProfileSettings>) => set({ profiles: { ...settings.profiles, [p]: { ...settings.profiles[p], ...patch } } });
  const top = (label: string, field: keyof CommsSettings, step = 1) => (
    <label className="block space-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <NumberField value={settings[field] as number} step={step} onChange={(v) => set({ [field]: v ?? 0 } as Partial<CommsSettings>)} />
    </label>
  );

  return (
    <div className="space-y-4">
      <section className={card}>
        <h2 className={heading}>{s.profiles}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{s.disabledHint}</p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[56rem] text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 pr-2">{s.profile}</th>
                <th className="py-1 pr-2">{s.cooldown}</th>
                <th className="py-1 pr-2">{s.threshold}</th>
                <th className="py-1 pr-2">{s.perLap}</th>
                <th className="py-1 pr-2">{s.minLoss}</th>
                <th className="py-1 pr-2">{s.minLaps}</th>
                <th className="py-1 pr-2">{s.budget}</th>
              </tr>
            </thead>
            <tbody>
              {COMM_PROFILES.map((p) => {
                const v = settings.profiles[p];
                return (
                  <tr key={p} className="border-t border-border">
                    <td className="py-1 pr-2 font-semibold text-foreground">{t.liveRadio.comms.profiles[p].label}</td>
                    <td className="py-1 pr-2"><NumberField nullable placeholder={s.disabled} value={v.routineCooldownSeconds} onChange={(x) => setProfile(p, { routineCooldownSeconds: x })} /></td>
                    <td className="py-1 pr-2"><NumberField nullable placeholder={s.disabled} value={v.threshold} onChange={(x) => setProfile(p, { threshold: x })} /></td>
                    <td className="py-1 pr-2"><NumberField value={v.maxCoachingPerLap} onChange={(x) => setProfile(p, { maxCoachingPerLap: x ?? 0 })} /></td>
                    <td className="py-1 pr-2"><NumberField step={0.01} value={v.coachingMinLossSeconds} onChange={(x) => setProfile(p, { coachingMinLossSeconds: x ?? 0 })} /></td>
                    <td className="py-1 pr-2"><NumberField value={v.coachingMinLaps} onChange={(x) => setProfile(p, { coachingMinLaps: x ?? 1 })} /></td>
                    <td className="py-1 pr-2"><NumberField value={v.budgetPerFiveMinutes} onChange={(x) => setProfile(p, { budgetPerFiveMinutes: x ?? 0 })} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className={card}>
        <h2 className={heading}>{s.sessionDefaults}</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {SESSION_KINDS.map((k) => (
            <label key={k} className="block space-y-1">
              <span className="text-xs text-muted-foreground">{s.sessions[k]}</span>
              <select
                value={settings.sessionDefaults[k]}
                onChange={(e) => set({ sessionDefaults: { ...settings.sessionDefaults, [k]: e.target.value as CommProfile } })}
                className={input}
              >
                {COMM_PROFILES.map((p) => (
                  <option key={p} value={p}>
                    {t.liveRadio.comms.profiles[p].label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </section>

      <section className={card}>
        <h2 className={heading}>{s.categories}</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[28rem] text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 pr-2">{s.category}</th>
                <th className="py-1 pr-2">{s.categoryCooldown}</th>
                <th className="py-1 pr-2">{s.expiry}</th>
              </tr>
            </thead>
            <tbody>
              {COMM_CATEGORIES.map((c) => (
                <tr key={c} className="border-t border-border">
                  <td className="py-1 pr-2 font-semibold text-foreground">{s.categoryNames[c]}</td>
                  <td className="py-1 pr-2">
                    <NumberField value={settings.categoryCooldownSeconds[c]} onChange={(x) => set({ categoryCooldownSeconds: { ...settings.categoryCooldownSeconds, [c]: x ?? 0 } })} />
                  </td>
                  <td className="py-1 pr-2">
                    <NumberField value={settings.expirySeconds[c]} onChange={(x) => set({ expirySeconds: { ...settings.expirySeconds, [c]: x ?? 1 } })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={card}>
        <h2 className={heading}>{s.significance}</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {(Object.keys(settings.significance) as (keyof CommsSettings['significance'])[]).map((k) => (
            <label key={k} className="block space-y-1">
              <span className="text-xs text-muted-foreground">{s.significanceFields[k]}</span>
              <NumberField step={0.05} value={settings.significance[k]} onChange={(x) => set({ significance: { ...settings.significance, [k]: x ?? 0 } })} />
            </label>
          ))}
        </div>
      </section>

      <section className={card}>
        <h2 className={heading}>{s.engine}</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {top(s.minConfidence, 'minConfidence', 0.05)}
          {top(s.staleDataSeconds, 'staleDataSeconds')}
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">{s.workloadSensitivity}</span>
            <select value={settings.workloadSensitivity} onChange={(e) => set({ workloadSensitivity: e.target.value as CommsSettings['workloadSensitivity'] })} className={input}>
              {(['relaxed', 'normal', 'strict'] as const).map((w) => (
                <option key={w} value={w}>
                  {s.sensitivities[w]}
                </option>
              ))}
            </select>
          </label>
          {top(s.maxDeferSeconds, 'maxDeferSeconds')}
          {top(s.aggregationSeconds, 'aggregationSeconds')}
          {top(s.duplicateSimilarity, 'duplicateSimilarity', 0.05)}
          {top(s.duplicateWindowSeconds, 'duplicateWindowSeconds')}
          {top(s.conversationQuietSeconds, 'conversationQuietSeconds')}
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">{s.criticalReminder}</span>
            <NumberField value={settings.critical.reminderSeconds} onChange={(x) => set({ critical: { ...settings.critical, reminderSeconds: x ?? 0 } })} />
          </label>
        </div>
        <div className="mt-3 space-y-2 text-sm text-foreground">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.aggregation} onChange={(e) => set({ aggregation: e.target.checked })} className="accent-primary" />
            {s.aggregation}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.critical.waitForDriver}
              onChange={(e) => set({ critical: { ...settings.critical, waitForDriver: e.target.checked } })}
              className="accent-primary"
            />
            {s.criticalWait}
          </label>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void save()}
          disabled={status === 'saving'}
          className="rounded-lg bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-strong disabled:opacity-50"
        >
          {status === 'saving' ? s.saving : s.save}
        </button>
        {defaults && (
          <button
            type="button"
            onClick={() => set(structuredClone(defaults))}
            className="rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground hover:bg-secondary"
          >
            {s.reset}
          </button>
        )}
        {status === 'saved' && <span className="text-sm text-emerald-500">{s.saved}</span>}
        {status === 'failed' && <span className="text-sm text-red-500">{s.failed}</span>}
      </div>
    </div>
  );
}

function DecisionLog() {
  const { t } = useLanguage();
  const l = t.liveRadio.admin.log;
  const names = t.liveRadio.admin.settings.categoryNames;
  const [filter, setFilter] = useState({ days: 7, decision: '', category: '', userId: '', sessionId: '' });
  const [data, setData] = useState<{ rows: DecisionRow[]; summary: DecisionSummary } | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (f: typeof filter) => {
    setFailed(false);
    const q = new URLSearchParams({ days: String(f.days) });
    if (f.decision) q.set('decision', f.decision);
    if (f.category) q.set('category', f.category);
    if (f.userId.trim()) q.set('userId', f.userId.trim());
    if (f.sessionId.trim()) q.set('sessionId', f.sessionId.trim());
    try {
      const response = await fetch(`/api/admin/live-radio/decisions?${q}`, { cache: 'no-store' });
      if (!response.ok) throw new Error();
      setData(await response.json());
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first load with the default filters
    void load({ days: 7, decision: '', category: '', userId: '', sessionId: '' });
  }, [load]);

  const decisionName = (d: string) => l.decisions[d as keyof typeof l.decisions] ?? d;
  const counts = (record: Record<string, number>, label: (k: string) => string) =>
    Object.entries(record)
      .sort((x, y) => y[1] - x[1])
      .map(([k, n]) => (
        <div key={k} className="flex justify-between gap-3 text-sm">
          <span className="text-muted-foreground">{label(k)}</span>
          <span className="font-mono tabular-nums text-foreground">{n}</span>
        </div>
      ));
  const sm = data?.summary;
  const fmt = (n: number | null, digits = 0) => (n === null || n === undefined ? '—' : n.toFixed(digits));

  return (
    <div className="space-y-4">
      <section className={card}>
        <h2 className={heading}>{l.filters}</h2>
        <form
          className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-6"
          onSubmit={(e) => {
            e.preventDefault();
            void load(filter);
          }}
        >
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">{l.days}</span>
            <select value={filter.days} onChange={(e) => setFilter({ ...filter, days: Number(e.target.value) })} className={input}>
              {[1, 7, 14, 30].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">{l.decision}</span>
            <select value={filter.decision} onChange={(e) => setFilter({ ...filter, decision: e.target.value })} className={input}>
              <option value="">{l.any}</option>
              {DECISIONS.map((d) => (
                <option key={d} value={d}>
                  {decisionName(d)}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">{l.category}</span>
            <select value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value })} className={input}>
              <option value="">{l.any}</option>
              {COMM_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {names[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">{l.user}</span>
            <input value={filter.userId} inputMode="numeric" onChange={(e) => setFilter({ ...filter, userId: e.target.value })} className={input} />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">{l.session}</span>
            <input value={filter.sessionId} onChange={(e) => setFilter({ ...filter, sessionId: e.target.value })} className={input} />
          </label>
          <div className="flex items-end gap-2">
            <button type="submit" className="rounded-lg bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground hover:bg-primary-strong">
              {l.apply}
            </button>
            <button type="button" onClick={() => void load(filter)} className="rounded-lg border border-border px-3 py-1.5 text-sm text-foreground hover:bg-secondary">
              {l.refresh}
            </button>
          </div>
        </form>
      </section>

      {failed && <p className="text-sm text-red-500">{l.loadFailed}</p>}

      {sm && (
        <section className="grid gap-4 lg:grid-cols-4">
          <div className={card}>
            <h3 className={heading}>{l.summary}</h3>
            <div className="mt-2 space-y-1">
              {counts(
                {
                  [l.total]: sm.total,
                  [l.sessions]: sm.sessions,
                },
                (k) => k
              )}
              <div className="flex justify-between gap-3 text-sm">
                <span className="text-muted-foreground">{l.perHour}</span>
                <span className="font-mono text-foreground">{fmt(sm.transmittedPerHour, 1)}</span>
              </div>
              <div className="flex justify-between gap-3 text-sm">
                <span className="text-muted-foreground">{l.averageScore}</span>
                <span className="font-mono text-foreground">{fmt(sm.averageScoreTransmitted, 1)}</span>
              </div>
            </div>
          </div>
          <div className={card}>
            <h3 className={heading}>{l.byDecision}</h3>
            <div className="mt-2 space-y-1">{counts(sm.byDecision, decisionName)}</div>
          </div>
          <div className={card}>
            <h3 className={heading}>{l.byCategory}</h3>
            <div className="mt-2 space-y-1">{counts(sm.byCategory, (k) => names[k as keyof typeof names] ?? k)}</div>
          </div>
          <div className={card}>
            <h3 className={heading}>{l.byProfile}</h3>
            <div className="mt-2 space-y-1">
              {counts(sm.byProfile, (k) => t.liveRadio.comms.profiles[k as CommProfile]?.label ?? k)}
            </div>
          </div>
        </section>
      )}

      {data && (
        <section className={`${card} overflow-x-auto`}>
          {data.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{l.empty}</p>
          ) : (
            <table className="w-full min-w-[80rem] text-xs">
              <thead className="text-left text-muted-foreground">
                <tr>
                  {(['at', 'session', 'user', 'lap', 'category', 'message', 'priority', 'score', 'confidence', 'novelty', 'actionability', 'workload', 'profile', 'decision', 'reason'] as const).map(
                    (c) => (
                      <th key={c} className="py-1 pr-2 font-semibold">
                        {l.columns[c]}
                      </th>
                    )
                  )}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} className={`border-t border-border align-top ${r.decision === 'transmitted' ? 'bg-emerald-500/5' : ''}`}>
                    <td className="py-1 pr-2 whitespace-nowrap font-mono">{new Date(r.at).toLocaleString()}</td>
                    <td className="py-1 pr-2 font-mono" title={r.radioSessionId ?? ''}>{r.radioSessionId ? r.radioSessionId.slice(0, 8) : '—'}</td>
                    <td className="py-1 pr-2">{r.userName ?? `#${r.userId}`}</td>
                    <td className="py-1 pr-2 font-mono">{r.lap ?? '—'}</td>
                    <td className="py-1 pr-2">{names[r.category as keyof typeof names] ?? r.category}</td>
                    <td className="py-1 pr-2 max-w-[24rem]">{r.message}</td>
                    <td className="py-1 pr-2 font-mono">{r.priority}</td>
                    <td className="py-1 pr-2 font-mono">{fmt(r.score)}</td>
                    <td className="py-1 pr-2 font-mono">{fmt(r.confidence, 2)}</td>
                    <td className="py-1 pr-2 font-mono">{fmt(r.novelty)}</td>
                    <td className="py-1 pr-2 font-mono">{fmt(r.actionability)}</td>
                    <td className="py-1 pr-2">{t.liveRadio.comms.workloadLevels[r.workload as keyof typeof t.liveRadio.comms.workloadLevels] ?? r.workload}</td>
                    <td className="py-1 pr-2">{t.liveRadio.comms.profiles[r.profile as CommProfile]?.label ?? r.profile}</td>
                    <td className={`py-1 pr-2 font-semibold ${r.decision === 'transmitted' ? 'text-emerald-500' : r.decision.startsWith('deferred') ? 'text-amber-500' : 'text-muted-foreground'}`}>
                      {decisionName(r.decision)}
                    </td>
                    <td className="py-1 pr-2 text-muted-foreground">{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
