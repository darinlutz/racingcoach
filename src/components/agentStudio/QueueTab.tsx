'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { api, card, heading, secondaryButton } from './flow';

// Task Queue: the durable PostgreSQL queue (queue.ts) by lane, with the waiting order, leases, retries and the dead
// letter queue. Refreshed every 3 s.

type Task = { id: string; executionId: string; workflowName: string; priority: number; lane: 'live' | 'interactive' | 'background'; status: string; attempts: number; maxAttempts: number; runAfter: string; leaseUntil: string | null; claimedBy: string | null; lastError: string | null; createdAt: string; position: number | null };
type Queue = { lanes: Record<string, { queued: number; running: number; dead: number; oldestQueuedSeconds: number | null }>; tasks: Task[]; worker: { workerId: string; running: Record<string, number>; slots: Record<string, number>; started: boolean } };

const STATUS_COLOR: Record<string, string> = { queued: 'text-slate-400', running: 'text-blue-400', done: 'text-green-500', failed: 'text-orange-500', dead: 'text-red-500', canceled: 'text-muted-foreground' };

export default function QueueTab({ openExecution }: { openExecution: (id: string) => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.queue;
  const [data, setData] = useState<Queue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Queue>('/api/admin/agent-studio/queue').then((d) => { setData(d); setError(null); }).catch((e: Error) => setError(e.message)), []);
  useEffect(() => {
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [load]);
  const act = (action: 'cancel' | 'requeue', taskId: string) => api('/api/admin/agent-studio/queue', { method: 'POST', json: { action, taskId } }).then(load).catch((e: Error) => setError(e.message));

  if (!data) return <p className={`text-sm ${error ? 'text-red-500' : 'text-muted-foreground'}`}>{error ?? t.agentStudio.loading}</p>;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{s.intro}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {(['live', 'interactive', 'background'] as const).map((lane) => (
          <div key={lane} className={card}>
            <h3 className={heading}>{t.agentStudio.lanes[lane]}</h3>
            <p className="mt-1 text-xs text-muted-foreground">{s.laneHint[lane]}</p>
            <div className="mt-2 flex gap-4 text-sm">
              <span>{s.queued} <b className="tabular-nums">{data.lanes[lane].queued}</b></span>
              <span>{s.running} <b className="tabular-nums">{data.lanes[lane].running}/{data.worker.slots[lane]}</b></span>
              <span className={data.lanes[lane].dead ? 'text-red-500' : ''}>{s.dead} <b className="tabular-nums">{data.lanes[lane].dead}</b></span>
            </div>
          </div>
        ))}
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      <div className={`${card} overflow-x-auto`}>
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="text-left font-medium">#</th><th className="text-left font-medium">{s.workflow}</th><th className="text-left font-medium">{s.priority}</th>
              <th className="text-left font-medium">{s.status}</th><th className="text-right font-medium">{s.attempts}</th><th className="text-left font-medium">{s.runAfter}</th>
              <th className="text-left font-medium">{s.lastError}</th><th />
            </tr>
          </thead>
          <tbody>
            {data.tasks.length === 0 && <tr><td colSpan={8} className="py-3 text-muted-foreground">{s.empty}</td></tr>}
            {data.tasks.map((task) => (
              <tr key={task.id} className="border-t border-border align-top">
                <td className="py-1 tabular-nums text-muted-foreground">{task.position ?? ''}</td>
                <td><button type="button" className="text-primary hover:underline" onClick={() => openExecution(task.executionId)}>{task.workflowName}</button></td>
                <td>P{task.priority}</td>
                <td className={STATUS_COLOR[task.status]}>{s.statuses[task.status as keyof typeof s.statuses] ?? task.status}</td>
                <td className="text-right tabular-nums">{task.attempts}/{task.maxAttempts}</td>
                <td className="text-xs text-muted-foreground">{new Date(task.runAfter).toLocaleTimeString()}</td>
                <td className="max-w-xs truncate text-xs text-muted-foreground" title={task.lastError ?? ''}>{task.lastError}</td>
                <td className="text-right">
                  {task.status === 'queued' && <button type="button" className={secondaryButton} onClick={() => act('cancel', task.id)}>{s.cancel}</button>}
                  {task.status === 'dead' && <button type="button" className={secondaryButton} onClick={() => act('requeue', task.id)}>{s.requeue}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
