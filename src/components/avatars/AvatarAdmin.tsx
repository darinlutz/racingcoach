'use client';

// The AI Avatars admin area (docs/ai-avatars.md): Runway's status, this month's usage and estimated cost (kept apart
// from what Runway itself reports), and the settings. Through /api/admin/avatars, Admins only.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import type { ProviderStatus } from '@/lib/avatars/provider';
import { AVATAR_CHARACTERS, AVATAR_LIMITS, AVATAR_TIERS, type AvatarSettings } from '@/lib/avatars/rules';
import type { AvatarOverview } from '@/lib/avatars/store';
import { LANGUAGE_LOCALES } from '@/lib/i18n/languages';

type Loaded = {
  settings: AvatarSettings;
  status: ProviderStatus;
  overview: AvatarOverview;
  configured: { runway: boolean; livekit: boolean; character: boolean };
  characterId: string | null;
};

const card = 'rounded-xl border border-border bg-card p-4';
const input = 'w-28 rounded-md border border-border bg-background px-2 py-1 text-sm tabular-nums';

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold tabular-nums wrap-anywhere">{value}</div>
    </div>
  );
}
function Card({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className={card} aria-label={title}>
      <h2 className="font-semibold">{title}</h2>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export default function AvatarAdmin() {
  const { t, language } = useLanguage();
  const text = t.avatars.admin;
  const locale = LANGUAGE_LOCALES[language];
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch('/api/admin/avatars', { cache: 'no-store' }).catch(() => null);
    setError(!response?.ok);
    if (response?.ok) setData((await response.json()) as Loaded);
  }, []);
  useEffect(() => {
    // The first load; later ones follow Refresh
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const num = (v: number | null, digits = 0) => (v === null ? '—' : v.toLocaleString(locale, { maximumFractionDigits: digits }));
  const usd = (v: number | null) => (v === null ? '—' : v.toLocaleString(locale, { style: 'currency', currency: 'USD' }));
  const minutes = (s: number) => `${num(s / 60, 1)} min`;
  const seconds = (ms: number | null) => (ms === null ? '—' : `${num(ms / 1000, 1)} s`);
  const when = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });

  if (!data) return error ? <p role="alert" className="text-sm text-tele-warn">{text.error}</p> : <p className="text-sm text-muted-foreground">{text.loading}</p>;
  const { status, overview: o, configured } = data;
  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button type="button" onClick={() => void load()} className="rounded-md border border-border px-3 py-1.5 text-sm font-semibold hover:bg-secondary">{text.refresh}</button>
      </div>
      <Card title={text.provider} note={text.providerNote}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Runway" value={status.ok ? text.connected : text.notConnected} />
          <Stat label="RUNWAY_API_KEY" value={configured.runway ? text.set : text.missing} />
          <Stat label="LIVEKIT_*" value={configured.livekit ? text.set : text.missing} />
          <Stat label={text.character} value={status.characterName ? `${status.characterName} (${status.characterStatus})` : '—'} />
          <Stat label={text.characterId} value={data.characterId ?? '—'} />
          <Stat label={text.credits} value={num(status.creditBalance)} />
          <Stat label={text.accountLimit} value={num(status.accountConcurrency)} />
        </div>
        {status.error && status.error !== 'notConfigured' && <p role="alert" className="mt-3 text-sm text-tele-warn">{status.error}</p>}
      </Card>
      <Card title={text.usage} note={text.usageNote}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Stat label={text.active} value={num(o.active)} />
          <Stat label={text.sessionsToday} value={num(o.today.sessions)} />
          <Stat label={text.costToday} value={usd(o.today.usd)} />
          <Stat label={text.sessionsMonth} value={num(o.month.sessions)} />
          <Stat label={text.costMonth} value={usd(o.month.usd)} />
          <Stat label={text.duration} value={minutes(o.month.seconds)} />
          <Stat label={text.creditsUsed} value={num(o.month.credits)} />
          <Stat label={text.failed} value={num(o.month.failed)} />
          <Stat label={text.avgInit} value={seconds(o.month.avgInitMs)} />
          <Stat label={text.avgResponse} value={seconds(o.month.avgResponseMs)} />
        </div>
        {o.byTier.length > 0 && (
          <ul className="mt-4 space-y-1 text-sm">
            {o.byTier.map((row) => (
              <li key={row.tier} className="flex justify-between gap-4 tabular-nums">
                <span>{row.tier}</span>
                <span className="text-muted-foreground">{num(row.sessions)} · {minutes(row.seconds)} · {usd(row.usd)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <SettingsForm saved={data.settings} />
      <Card title={text.recent}>
        {o.recent.length === 0 ? <p className="text-sm text-muted-foreground">{text.none}</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm tabular-nums">
              <thead className="text-xs text-muted-foreground">
                <tr>{[text.started, text.user, text.tier, text.duration, text.avgInit, text.costEstimated, text.ended].map((h) => <th key={h} className="py-1 pr-4 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody>
                {o.recent.map((r) => (
                  <tr key={r.id} className="border-t border-border">
                    <td className="py-1 pr-4 whitespace-nowrap">{when(r.startedAt)}</td>
                    <td className="py-1 pr-4">#{r.userId}</td>
                    <td className="py-1 pr-4">{r.tier}</td>
                    <td className="py-1 pr-4">{num(r.seconds)} s</td>
                    <td className="py-1 pr-4">{seconds(r.initMs)}</td>
                    <td className="py-1 pr-4">{usd(r.usd)}</td>
                    <td className="py-1 pr-4 font-mono text-xs">{r.endReason ?? r.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title={text.errors}>
        {o.errors.length === 0 ? <p className="text-sm text-muted-foreground">{text.none}</p> : (
          <ul className="space-y-1 text-sm">
            {o.errors.map((e, i) => <li key={i} className="wrap-anywhere"><span className="text-muted-foreground">{when(e.at)}</span> <span className="font-mono text-xs">{e.code}</span> {e.message}</li>)}
          </ul>
        )}
      </Card>
    </div>
  );
}

type NumberKey = 'maxConcurrent' | 'maxSessionMinutes' | 'idleSeconds';
type PriceKey = keyof AvatarSettings['price'];
const NUMBERS: NumberKey[] = ['maxConcurrent', 'maxSessionMinutes', 'idleSeconds'];
const BUDGETS = ['dailyLimitUsd', 'monthlyLimitUsd'] as const;
const PRICES: PriceKey[] = ['startCredits', 'intervalCredits', 'intervalSeconds', 'usdPerCredit'];

function SettingsForm({ saved }: { saved: AvatarSettings }) {
  const { t } = useLanguage();
  const text = t.avatars.admin;
  const words = text.settings;
  const [draft, setDraft] = useState(saved);
  // Number boxes are kept as typed, so a half-typed value isn't rewritten
  const [typed, setTyped] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(NUMBERS.map((k) => [k, String(saved[k])])),
    ...Object.fromEntries(BUDGETS.map((k) => [k, saved[k] === null ? '' : String(saved[k])])),
    ...Object.fromEntries(PRICES.map((k) => [`price.${k}`, String(saved.price[k])])),
  }));
  const [result, setResult] = useState<'saving' | 'saved' | 'failed' | string[] | null>(null);
  const value = (key: string) => (typed[key].trim() === '' ? NaN : Number(typed[key]));

  async function save() {
    setResult('saving');
    const settings = {
      ...draft,
      ...Object.fromEntries(NUMBERS.map((k) => [k, value(k)])),
      // Empty is no limit
      ...Object.fromEntries(BUDGETS.map((k) => [k, typed[k].trim() === '' ? null : value(k)])),
      price: Object.fromEntries(PRICES.map((k) => [k, value(`price.${k}`)])),
    };
    // A budget that isn't a number would become JSON's null, which is no limit at all
    const wrong = BUDGETS.filter((k) => Number.isNaN(settings[k as keyof typeof settings] as number));
    if (wrong.length) return setResult([...wrong]);
    const response = await fetch('/api/admin/avatars', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings }),
    }).catch(() => null);
    const body = await response?.json().catch(() => null);
    setResult(response?.ok ? 'saved' : Array.isArray(body?.problems) ? body.problems : 'failed');
  }

  const box = (key: string, label: string, range: { min: number; max: number }) => (
    <label key={key} className="flex items-center justify-between gap-3 text-sm">
      {label}
      <input
        type="number" step="any" min={range.min} max={range.max} value={typed[key]} aria-invalid={Array.isArray(result) && result.includes(key)}
        onChange={(e) => setTyped({ ...typed, [key]: e.target.value })} className={`${input} aria-invalid:border-red-500`}
      />
    </label>
  );
  const check = (key: string, label: string, on: boolean, change: (on: boolean) => void) => (
    <label key={key} className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={on} onChange={(e) => change(e.target.checked)} className="size-4 accent-primary" />
      {label}
    </label>
  );

  return (
    <Card title={words.title} note={words.note}>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-2">
          {check('enabled', words.enabled, draft.enabled, (enabled) => setDraft({ ...draft, enabled }))}
          {AVATAR_CHARACTERS.map((c) => check(c, t.avatars.characters[c], draft.characters[c], (on) => setDraft({ ...draft, characters: { ...draft.characters, [c]: on } })))}
          {check('defaultOn', words.defaultOn, draft.defaultOn, (defaultOn) => setDraft({ ...draft, defaultOn }))}
          <h3 className="pt-2 text-sm font-semibold">{words.tiers}</h3>
          {AVATAR_TIERS.map((tier) => check(tier, tier, draft.tiers[tier], (on) => setDraft({ ...draft, tiers: { ...draft.tiers, [tier]: on } })))}
          <p className="text-xs text-muted-foreground">{words.tiersNote}</p>
        </div>
        <div className="space-y-2">
          {NUMBERS.map((k) => box(k, words[k], AVATAR_LIMITS[k]))}
          {BUDGETS.map((k) => box(k, words[k], AVATAR_LIMITS.usd))}
          <p className="text-xs text-muted-foreground">{words.limitsNote}</p>
        </div>
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{words.price}</h3>
          {PRICES.map((k) => box(`price.${k}`, words[k], AVATAR_LIMITS[k]))}
          <p className="text-xs text-muted-foreground">{words.priceNote}</p>
        </div>
      </div>
      <p className="mt-4 text-sm text-muted-foreground">{words.fallbackNote}</p>
      <div className="mt-4 flex items-center gap-3">
        <button type="button" onClick={() => void save()} disabled={result === 'saving'} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-strong disabled:opacity-60">{words.save}</button>
        <span role="status" className="text-sm">{result === 'saved' ? words.saved : result === 'failed' ? text.error : Array.isArray(result) ? words.check : ''}</span>
      </div>
    </Card>
  );
}
