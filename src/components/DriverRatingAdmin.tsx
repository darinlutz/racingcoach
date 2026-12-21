'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { fmt } from '@/lib/i18n/languages';
import type { DriverRatingText } from '@/lib/i18n/dictionaries/driverRatingText';
import type { readOverview, simulateDriver } from '@/lib/driverRating/admin';
import type { listJobs } from '@/lib/driverRating/jobs';
import type { ConfigVersion } from '@/lib/driverRating/store';
import { DEFAULT_DRIVER_RATING_CONFIG, RATING_CATEGORIES } from '@/lib/driverRating/config';
import DriverRatingScenario from './DriverRatingScenario';

type Props = {
  t: DriverRatingText;
  overview: Awaited<ReturnType<typeof readOverview>>;
  versions: ConfigVersion[];
  jobs: Awaited<ReturnType<typeof listJobs>>;
};
type Inspection = {
  driver: { id: number; userName: string };
  state: { displayed: string | null } | null;
  sessions: {
    id: number;
    ended_at: string;
    car: string;
    track: string;
    lap_count: number;
    status: string;
    result?: { performance: number | null };
  }[];
  history: { at: string; reason: string; new_displayed: string; superseded_at: string | null }[];
  contexts: { label: string; mean: number; sessions: number }[];
  coaching: { created_at: string; assessment: string | null; status: string }[];
  audit: { created_at: string; action: string }[];
};
type Simulation = Extract<Awaited<ReturnType<typeof simulateDriver>>, { active: unknown }> & { driver: Inspection['driver'] };
const pretty = (value: unknown) => JSON.stringify(value, null, 2);
const button = 'rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-strong disabled:opacity-50';
const field = 'block rounded-lg border border-border bg-background px-3 py-2 text-foreground max-w-full';
const panel = 'rounded-xl border border-border bg-card p-4 space-y-3';
const keys = <T extends object>(obj: T) => Object.keys(obj) as (keyof T & string)[];
const date = (s: string) => s.slice(0, 16).replace('T', ' ') + ' UTC';

function Detail({ label, value, children }: { label: string; value: unknown; children?: React.ReactNode }) {
  return (
    <details className="border-t border-border py-2">
      <summary className="cursor-pointer break-words">{label}</summary>
      {children}
      <pre className="my-2 max-h-96 overflow-auto rounded-lg bg-background p-3 text-xs">{pretty(value)}</pre>
    </details>
  );
}

export default function DriverRatingAdmin({ t, overview: o, versions, jobs }: Props) {
  const a = t.admin;
  const router = useRouter();
  const active = versions.find((v) => v.active)?.config ?? DEFAULT_DRIVER_RATING_CONFIG;
  const [tab, select] = useState<keyof typeof a.tabs>('overview');
  const [config, edit] = useState(() => pretty(active));
  const [note, setNote] = useState('');
  const [driver, setDriver] = useState('');
  const [target, setTarget] = useState('');
  const [dryRun, setDryRun] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, report] = useState('');
  const [inspection, inspect] = useState<Inspection>();
  const [simulation, simulate] = useState<Simulation>();

  async function request(path: string, method = 'GET', body?: object) {
    setBusy(true);
    report('');
    try {
      const response = await fetch('/api/admin/driver-rating' + path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) {
        report(data.problems?.join(' · ') || data.error || a.error);
        return;
      }
      if (path.startsWith('/inspect')) inspect(data);
      else if (path === '/simulate') simulate(data);
      else {
        if (path === '/coaching') await request('/inspect?driver=' + inspection?.driver.id);
        if (data.jobId || path === '/jobs') select('recalculation');
        report(a.saved);
        router.refresh();
      }
    } catch {
      report(a.error);
    } finally {
      setBusy(false);
    }
  }

  function submitConfig() {
    let parsed;
    try {
      parsed = JSON.parse(config);
    } catch {
      report(a.invalidJson);
      return;
    }
    if (tab === 'configuration') void request('/config', 'POST', { config: parsed, note });
    else void request('/simulate', 'POST', { config: parsed, driver });
  }

  const driverField = (
    <label>
      {a.driver}
      <input
        className={field}
        value={driver}
        required
        maxLength={200}
        onChange={(e) => {
          setDriver(e.target.value);
          inspect(undefined);
          simulate(undefined);
        }}
      />
    </label>
  );
  const changeConfig = (text: string) => {
    edit(text);
    simulate(undefined);
    report('');
  };
  const max = Math.max(1, ...o.histogram.map((r) => r.drivers));

  return (
    <div className="space-y-5 text-sm">
      <nav className="flex flex-wrap gap-2">
        {keys(a.tabs).map((key) => (
          <button
            key={key}
            aria-pressed={tab === key}
            className="rounded-lg border border-border px-3 py-2 font-semibold aria-pressed:border-primary aria-pressed:bg-primary/10"
            onClick={() => {
              select(key);
              report('');
            }}
          >
            {a.tabs[key]}
          </button>
        ))}
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{fmt(a.activeVersion, { version: o.activeVersion, methodology: o.methodology })}</span>
        <button className="underline" onClick={() => router.refresh()}>
          {a.refresh}
        </button>
      </div>
      <p role="status" className="break-words font-semibold">
        {busy ? a.loading : message}
      </p>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        {tab === 'overview' && (
          <>
            <form
              className={panel}
              onSubmit={(e) => {
                e.preventDefault();
                void request('', 'PUT', { mode: new FormData(e.currentTarget).get('mode') });
              }}
            >
              <h2 className="text-lg font-bold">{a.mode}</h2>
              <p>{a.modeHint}</p>
              <div className="flex flex-wrap items-center gap-4">
                {keys(a.modes).map((mode) => (
                  <label key={mode}>
                    <input type="radio" name="mode" value={mode} defaultChecked={o.settings.mode === mode} /> {a.modes[mode]}
                  </label>
                ))}
                <button className={button}>{a.saveMode}</button>
              </div>
              {o.settings.activatedAt && <p>{fmt(a.activatedAt, { date: date(o.settings.activatedAt) })}</p>}
            </form>
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              {keys(o.counts).map((k) => (
                <div className={panel} key={k}>
                  <dt>{a.counts[k]}</dt>
                  <dd className="text-2xl font-bold tabular-nums">{o.counts[k]}</dd>
                </div>
              ))}
            </dl>
            <div className="grid gap-4 md:grid-cols-2">
              <section className={panel}>
                <h2 className="font-bold">{a.distribution}</h2>
                {o.histogram.map((r) => (
                  <div key={r.rating} className="flex items-center gap-3 tabular-nums">
                    <span className="w-20">{r.rating === 10 ? '10.0' : r.rating + '.0–' + r.rating + '.9'}</span>
                    <div className="flex-1">
                      <div className="h-2 rounded bg-primary" style={{ width: (100 * r.drivers) / max + '%' }} />
                    </div>
                    {r.drivers}
                  </div>
                ))}
                {o.distribution.map((r) => (
                  <p key={r.classification + r.confidence}>
                    {t.classifications[r.classification as keyof typeof t.classifications]} ·{' '}
                    {t.confidenceLevels[r.confidence as keyof typeof t.confidenceLevels]} · {r.drivers}
                  </p>
                ))}
                {!o.distribution.length && a.none}
              </section>
              <section className={panel}>
                <h2 className="font-bold">{a.recent}</h2>
                {o.recent.map((r) => (
                  <button
                    key={r.user_id}
                    className="block underline"
                    onClick={() => {
                      setDriver(String(r.user_id));
                      inspect(undefined);
                      simulate(undefined);
                      select('inspector');
                      void request('/inspect?driver=' + r.user_id);
                    }}
                  >
                    #{r.user_id} · {r.displayed.toFixed(1)} · {date(r.at)}
                  </button>
                ))}
                {!o.recent.length && a.none}
              </section>
              <section className={panel}>
                <h2 className="font-bold">{a.insufficientReasons}</h2>
                {o.insufficientReasons.map((r) => (
                  <p key={r.code}>
                    {r.code} · {r.sessions}
                  </p>
                ))}
                {!o.insufficientReasons.length && a.none}
              </section>
              <section className={panel}>
                <h2 className="font-bold">{a.recentFailures}</h2>
                {o.recentFailures.map((r) => (
                  <Detail key={r.user_id + r.session_key} label={'#' + r.user_id + ' · ' + date(r.updated_at)} value={r} />
                ))}
                {!o.recentFailures.length && a.none}
              </section>
            </div>
          </>
        )}
        {tab === 'configuration' && (
          <section className={panel}>
            <h2 className="font-bold">{a.versions}</h2>
            <p>{a.configIntro}</p>
            {versions.map((v) => (
              <div key={v.version} className="flex flex-wrap items-center gap-3 border-t border-border pt-2">
                <strong>{fmt(a.version, { version: v.version })}</strong>
                {date(v.createdAt)} {v.note}
                <button className="ml-auto underline" onClick={() => changeConfig(pretty(v.config))}>
                  {a.loadVersion}
                </button>
                {v.active ? (
                  a.active
                ) : (
                  <button
                    className={button}
                    onClick={() => {
                      const confirm = window.prompt(fmt(a.activateConfirm, { version: v.version }));
                      if (confirm === 'ACTIVATE') void request('/config', 'PUT', { version: v.version, confirm });
                    }}
                  >
                    {a.activate}
                  </button>
                )}
              </div>
            ))}
          </section>
        )}
        {(tab === 'configuration' || tab === 'simulator') && (
          <>
            {tab === 'simulator' && <DriverRatingScenario config={config} activeConfig={active} t={t} />}
            <form
              className={panel}
              onSubmit={(e) => {
                e.preventDefault();
                submitConfig();
              }}
            >
              {tab === 'simulator' && (
                <>
                  <p>{a.simulatorIntro}</p>
                  {driverField}
                </>
              )}
              <button type="button" className="underline" onClick={() => changeConfig(pretty(DEFAULT_DRIVER_RATING_CONFIG))}>
                {a.loadDefaults}
              </button>
              <label className="block">
                {a.configJson}
                <textarea
                  className={field + ' w-full font-mono text-xs'}
                  rows={16}
                  spellCheck={false}
                  value={config}
                  onChange={(e) => changeConfig(e.target.value)}
                />
              </label>
              {tab === 'configuration' && (
                <label className="block">
                  {a.note}
                  <input className={field + ' w-full'} value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
              )}
              <button className={button}>{tab === 'configuration' ? a.saveVersion : a.simulate}</button>
            </form>
          </>
        )}
        {tab === 'simulator' && simulation && (
          <>
            <h2>
              {simulation.driver.userName} · {fmt(a.simulatedSessions, { n: simulation.sessions })}
            </h2>
            <div className="grid gap-4 md:grid-cols-2">
              {(['active', 'candidate'] as const).map((k) => {
                const result = simulation[k];
                return (
                  <section key={k} className={panel}>
                    <h3>{k === 'active' ? a.activeResult : a.candidateResult}</h3>
                    <strong className="text-3xl">{result.snapshot.displayed?.toFixed(1) ?? a.noState}</strong>
                    {RATING_CATEGORIES.map((c) => (
                      <p key={c}>
                        {t.categories[c]} · {result.categories[c] ?? '—'}
                      </p>
                    ))}
                    <Detail label={a.historyTitle} value={result} />
                  </section>
                );
              })}
            </div>
          </>
        )}
        {tab === 'inspector' && (
          <>
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void request('/inspect?driver=' + encodeURIComponent(driver));
              }}
            >
              {driverField}
              <button className={button}>{a.inspect}</button>
            </form>
            {inspection && (
              <section className={panel}>
                <h2 className="text-xl font-bold">
                  {inspection.driver.userName} · #{inspection.driver.id}
                </h2>
                <Detail
                  label={inspection.state?.displayed ? a.columns.rating + ' · ' + Number(inspection.state.displayed).toFixed(1) : a.noState}
                  value={inspection.state}
                />
                {inspection.state?.displayed && (
                  <button className={button} onClick={() => request('/coaching', 'POST', { driver: String(inspection.driver.id) })}>
                    {a.regenerate}
                  </button>
                )}
                <h3 className="font-bold">{a.sessionsTitle}</h3>
                {inspection.sessions.map((s) => (
                  <Detail
                    key={s.id}
                    label={[date(s.ended_at), s.car, s.track, s.lap_count + ' ' + a.columns.laps, s.status, s.result?.performance].join(
                      ' · '
                    )}
                    value={s}
                  >
                    <button
                      className={button}
                      onClick={() =>
                        request('/jobs', 'POST', {
                          driver: String(inspection.driver.id),
                          kind: 'recalculate',
                          assessmentId: s.id,
                          dryRun: false,
                        })
                      }
                    >
                      {a.reprocess}
                    </button>
                  </Detail>
                ))}
                {(
                  [
                    [
                      a.historyTitle,
                      inspection.history.map((r) =>
                        [date(r.at), r.new_displayed, r.reason, r.superseded_at && a.columns.superseded].filter(Boolean).join(' · ')
                      ),
                      inspection.history,
                    ],
                    [
                      a.contextsTitle,
                      inspection.contexts.map((r) => [r.label, r.mean, r.sessions + ' ' + a.columns.sessions].join(' · ')),
                      inspection.contexts,
                    ],
                    [
                      a.coachingTitle,
                      inspection.coaching.map((r) => date(r.created_at) + ' · ' + (r.assessment || r.status)),
                      inspection.coaching,
                    ],
                    [a.auditTitle, inspection.audit.map((r) => date(r.created_at) + ' · ' + r.action), inspection.audit],
                  ] as const
                ).map(([title, labels, rows]) => (
                  <details key={title}>
                    <summary className="cursor-pointer font-bold">
                      {title} ({rows.length})
                    </summary>
                    {labels.map((label, i) => (
                      <Detail key={i} label={label} value={rows[i]} />
                    ))}
                  </details>
                ))}
              </section>
            )}
          </>
        )}
        {tab === 'recalculation' && (
          <>
            <form
              className={panel}
              onSubmit={(e) => {
                e.preventDefault();
                const confirm = !dryRun && !target.trim() ? window.prompt(a.confirmAll) : '';
                if (!dryRun && !target.trim() && confirm !== 'RECALCULATE') return;
                void request('/jobs', 'POST', { kind: new FormData(e.currentTarget).get('kind'), driver: target, dryRun, confirm });
              }}
            >
              <p>{a.recalcIntro}</p>
              <select className={field} name="kind" aria-label={a.columns.kind}>
                {keys(a.kinds).map((k) => (
                  <option key={k} value={k}>
                    {a.kinds[k]}
                  </option>
                ))}
              </select>
              <label className="block">
                {a.driver}
                <input
                  className={field + ' w-full'}
                  maxLength={200}
                  value={target}
                  placeholder={a.allDrivers}
                  onChange={(e) => setTarget(e.target.value)}
                />
              </label>
              <label className="block">
                <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} /> {a.dryRun}
              </label>
              <button className={button}>{a.start}</button>
            </form>
            <h2 className="font-bold">{a.jobsTitle}</h2>
            {jobs.map((j) => (
              <section key={j.id} className={panel}>
                <strong>
                  #{j.id} · {a.kinds[j.kind]} · {a.jobStatus[j.status as keyof typeof a.jobStatus]} · {date(j.createdAt)}{' '}
                  {j.userId && ' · #' + j.userId} {j.dryRun && a.dryRun}
                </strong>
                <p>{fmt(a.jobProgress, { ...j.progress, sessions: j.progress.sessionsFound, done: Number(j.progress.done) })}</p>
                {j.error && <p>{j.error}</p>}
                {['queued', 'running'].includes(j.status) && (
                  <button className="underline" onClick={() => request('/jobs?id=' + j.id, 'DELETE')}>
                    {a.cancel}
                  </button>
                )}
              </section>
            ))}
          </>
        )}
      </fieldset>
    </div>
  );
}
