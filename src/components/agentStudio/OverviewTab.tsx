'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { api, card, fmtMs, fmtUsd, heading } from './flow';

// Overview: what Agent Studio is doing now, from /api/admin/agent-studio (refreshed every 10 s)

type Lane = { queued: number; running: number; dead: number; oldestQueuedSeconds: number | null };
type Overview = {
  counts: { active: number; awaiting: number; completed24: number; failed24: number; cost24: number; cost30: number; runs30: number };
  daily: { day: string; completed: number; failed: number; cost: number }[];
  models: { provider: string; model: string; calls: number; failed: number; fallbacks: number; p50: number | null; cost: number }[];
  local: { mode: string; servers: { id: string; label: string; online: boolean; enabled: boolean; installedModels: string[]; loadedModels: string[]; activeRequests: number; maxConcurrency: number; freeMemoryBytes: number | null; totalMemoryBytes: number | null; circuit: string }[] };
  alerts: { level: 'warning' | 'critical'; text: string }[];
  queue: Record<'live' | 'interactive' | 'background', Lane>;
  worker: { workerId: string; running: Record<string, number>; slots: Record<string, number>; started: boolean };
  failures: { id: string; workflow: string; error: string | null; finishedAt: string }[];
};

export default function OverviewTab({ openExecution }: { openExecution: (id: string) => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.overview;
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      api<Overview>('/api/admin/agent-studio')
        .then((d) => live && (setData(d), setError(null)))
        .catch((e: Error) => live && setError(e.message));
    load();
    const timer = setInterval(load, 10_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  if (error && !data) return <p className="text-sm text-red-500">{error}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">{t.agentStudio.loading}</p>;
  const c = data.counts;
  const max = Math.max(1, ...data.daily.map((d) => d.completed + d.failed));
  const tiles: [string, string | number][] = [
    [s.active, c.active], [s.awaiting, c.awaiting], [s.completed24, c.completed24], [s.failed24, c.failed24],
    [s.cost24, fmtUsd(c.cost24)], [s.cost30, fmtUsd(c.cost30)],
  ];

  return (
    <div className="space-y-4">
      {data.alerts.length > 0 && (
        <div className="space-y-2">
          {data.alerts.map((a, i) => (
            <div key={i} className={`rounded-lg border px-3 py-2 text-sm ${a.level === 'critical' ? 'border-red-500/50 bg-red-500/10 text-red-500' : 'border-amber-500/50 bg-amber-500/10 text-amber-500'}`}>
              {a.text}
            </div>
          ))}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {tiles.map(([label, value]) => (
          <div key={label} className={card}>
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="mt-1 text-2xl font-bold text-foreground tabular-nums">{value}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className={card}>
          <h3 className={heading}>{s.daily}</h3>
          {data.daily.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">{s.noRuns}</p>
          ) : (
            <div className="mt-4 flex h-36 items-end gap-1" role="img" aria-label={s.daily}>
              {data.daily.map((d) => (
                <div key={d.day} className="flex flex-1 flex-col items-center gap-1" title={`${d.day}: ${d.completed} ${s.completedShort}, ${d.failed} ${s.failedShort}, ${fmtUsd(d.cost)}`}>
                  <div className="flex w-full flex-col justify-end" style={{ height: 112 }}>
                    <div className="w-full rounded-t bg-red-500/80" style={{ height: `${(d.failed / max) * 112}px` }} />
                    <div className="w-full bg-green-500/80" style={{ height: `${(d.completed / max) * 112}px` }} />
                  </div>
                  <span className="text-[9px] text-muted-foreground">{d.day.slice(5)}</span>
                </div>
              ))}
            </div>
          )}
          <div className="mt-2 flex gap-4 text-xs text-muted-foreground">
            <span><span className="mr-1 inline-block h-2 w-2 rounded-sm bg-green-500" />{s.completedShort}</span>
            <span><span className="mr-1 inline-block h-2 w-2 rounded-sm bg-red-500" />{s.failedShort}</span>
          </div>
        </div>

        <div className={card}>
          <h3 className={heading}>{s.queue}</h3>
          <table className="mt-3 w-full text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr><th className="text-left font-medium">{s.lane}</th><th className="text-right font-medium">{s.queued}</th><th className="text-right font-medium">{s.running}</th><th className="text-right font-medium">{s.slots}</th><th className="text-right font-medium">{s.oldest}</th><th className="text-right font-medium">{s.dead}</th></tr>
            </thead>
            <tbody>
              {(['live', 'interactive', 'background'] as const).map((lane) => (
                <tr key={lane} className="border-t border-border">
                  <td className="py-1 text-foreground">{t.agentStudio.lanes[lane]}</td>
                  <td className="text-right tabular-nums">{data.queue[lane].queued}</td>
                  <td className="text-right tabular-nums">{data.queue[lane].running}</td>
                  <td className="text-right tabular-nums">{data.worker.slots[lane]}</td>
                  <td className="text-right tabular-nums">{data.queue[lane].oldestQueuedSeconds == null ? '—' : `${data.queue[lane].oldestQueuedSeconds} s`}</td>
                  <td className={`text-right tabular-nums ${data.queue[lane].dead ? 'text-red-500' : ''}`}>{data.queue[lane].dead}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted-foreground">{data.worker.started ? s.workerOn : s.workerIdle}</p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className={card}>
          <h3 className={heading}>{s.localAi}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{s.localMode}: {data.local.mode}</p>
          {data.local.servers.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">{s.noServers}</p>
          ) : (
            data.local.servers.map((sv) => (
              <div key={sv.id} className="mt-3 rounded-lg border border-border p-3 text-sm">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${sv.online ? 'bg-green-500' : 'bg-slate-400'}`} />
                  <span className="font-semibold text-foreground">{sv.label}</span>
                  <span className="text-xs text-muted-foreground">{sv.online ? s.online : s.offline} · {s.circuit} {sv.circuit} · {sv.activeRequests}/{sv.maxConcurrency}</span>
                </div>
                <div className="mt-1 text-xs text-muted-foreground">{s.installed}: {sv.installedModels.join(', ') || '—'}</div>
                <div className="text-xs text-muted-foreground">{s.loaded}: {sv.loadedModels.join(', ') || '—'}</div>
                {sv.totalMemoryBytes && sv.freeMemoryBytes != null && (
                  <div className="mt-1 h-1.5 w-full rounded bg-secondary">
                    <div className="h-1.5 rounded bg-primary" style={{ width: `${100 - (sv.freeMemoryBytes / sv.totalMemoryBytes) * 100}%` }} />
                  </div>
                )}
              </div>
            ))
          )}
        </div>
        <div className={card}>
          <h3 className={heading}>{s.models}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{s.modelsHint}</p>
          {data.models.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">{s.noCalls}</p>
          ) : (
            <table className="mt-3 w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr><th className="text-left font-medium">{s.model}</th><th className="text-right font-medium">{s.calls}</th><th className="text-right font-medium">{s.failedShort}</th><th className="text-right font-medium">{s.fallbacks}</th><th className="text-right font-medium">p50</th><th className="text-right font-medium">{s.cost}</th></tr>
              </thead>
              <tbody>
                {data.models.map((m) => (
                  <tr key={`${m.provider}:${m.model}`} className="border-t border-border">
                    <td className="py-1 text-foreground">{m.model} <span className="text-xs text-muted-foreground">{m.provider}</span></td>
                    <td className="text-right tabular-nums">{m.calls}</td>
                    <td className="text-right tabular-nums">{m.failed}</td>
                    <td className="text-right tabular-nums">{m.fallbacks}</td>
                    <td className="text-right tabular-nums">{fmtMs(m.p50)}</td>
                    <td className="text-right tabular-nums">{fmtUsd(m.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className={card}>
        <h3 className={heading}>{s.recentFailures}</h3>
        {data.failures.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">{s.noFailures}</p>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {data.failures.map((f) => (
              <li key={f.id} className="flex flex-wrap items-baseline gap-2">
                <button type="button" onClick={() => openExecution(f.id)} className="font-semibold text-primary hover:underline">{f.workflow}</button>
                <span className="text-xs text-muted-foreground">{new Date(f.finishedAt).toLocaleString()}</span>
                <span className="text-muted-foreground">{f.error}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
