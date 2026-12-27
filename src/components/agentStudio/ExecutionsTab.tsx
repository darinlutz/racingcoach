'use client';

import { Background, Controls, ReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import type { EdgeKind, GraphDefinition, NodeKind, NodeStatus, RunState } from '@/lib/agentStudio/types';
import { api, card, EXECUTION_COLOR, fmtMs, fmtUsd, heading, input, nodeTypes, primaryButton, secondaryButton, STATUS_STYLE, toFlowEdges, toFlowNodes } from './flow';

// Live Execution and Execution History. Live follows an execution as it runs: its frozen graph colored by each node's
// state, followed edges animated, through the execution's event stream (SSE). History lists past executions with
// filters, and replays one from its persisted events alone: nothing runs again and nothing costs anything.

type Summary = { id: string; workflowName: string; status: string; mode: string; priority: number; costUsd: number; tokens: number; nodeRuns: number; createdAt: string; finishedAt: string | null; error: string | null; subjectName: string | null };
type Approval = { id: number; executionId: string; nodeId: string; prompt: string; workflow: string; createdAt: string };
type StudioEvent = { id: number; at: string; type: string; nodeId: string | null; data: Record<string, unknown> };
type NodeRun = {
  id: number; nodeId: string; nodeKind: string; handler: string | null; agentId: string | null; agentVersion: number | null; iteration: number; attempt: number;
  status: string; outcome: string | null; model: string | null; provider: string | null; target: string | null; inputSummary: unknown; output: unknown;
  validation: unknown; error: string | null; inputTokens: number | null; outputTokens: number | null; costUsd: number | null; latencyMs: number | null; startedAt: string;
};
type Detail = {
  execution: { id: string; status: string; mode: string; priority: number; graph: GraphDefinition; runState: RunState; result: unknown; error: string | null; costUsd: number; tokens: number; nodeRuns: number; correlationId: string; workflowVersion: number | null; agentVersions: Record<string, number>; createdAt: string; startedAt: string | null; finishedAt: string | null };
  nodeRuns: NodeRun[];
  events: StudioEvent[];
};

const FINAL = new Set(['completed', 'failed', 'canceled']);

export default function ExecutionsTab({ mode, executionId, onSelect }: { mode: 'live' | 'history'; executionId: string | null; onSelect: (id: string) => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.executions;
  const [list, setList] = useState<Summary[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [status, setStatus] = useState('');
  const [runMode, setRunMode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const q = new URLSearchParams({ limit: mode === 'live' ? '30' : '100' });
    if (status) q.set('status', status);
    if (runMode) q.set('mode', runMode);
    return api<{ executions: Summary[]; approvals: Approval[] }>(`/api/admin/agent-studio/executions?${q}`)
      .then((d) => { setList(d.executions); setApprovals(d.approvals); setError(null); })
      .catch((e: Error) => setError(e.message));
  }, [mode, status, runMode]);
  useEffect(() => {
    load();
    if (mode !== 'live') return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [load, mode]);

  return (
    <div className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)]">
      <div className="space-y-3">
        {mode === 'live' && approvals.length > 0 && (
          <div className={`${card} border-purple-500/50`}>
            <h3 className={heading}>{s.approvalsWaiting}</h3>
            <ul className="mt-2 space-y-1 text-sm">
              {approvals.map((a) => (
                <li key={a.id}>
                  <button type="button" className="text-left text-purple-400 hover:underline" onClick={() => onSelect(a.executionId)}>{a.workflow}: {a.prompt}</button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {mode === 'history' && (
          <div className={`${card} grid grid-cols-2 gap-2`}>
            <select className={input} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">{s.allStatuses}</option>
              {Object.keys(EXECUTION_COLOR).map((k) => <option key={k} value={k}>{t.agentStudio.executionStatus[k as keyof typeof t.agentStudio.executionStatus]}</option>)}
            </select>
            <select className={input} value={runMode} onChange={(e) => setRunMode(e.target.value)}>
              <option value="">{s.allModes}</option>
              {(['production', 'test', 'dryRun'] as const).map((k) => <option key={k} value={k}>{t.agentStudio.modes[k]}</option>)}
            </select>
          </div>
        )}
        <div className={`${card} max-h-[720px] overflow-y-auto p-2`}>
          {error && <p className="p-2 text-sm text-red-500">{error}</p>}
          {list.length === 0 ? (
            <p className="p-2 text-sm text-muted-foreground">{s.none}</p>
          ) : (
            list.map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() => onSelect(e.id)}
                className={`mb-1 block w-full rounded-lg border p-2 text-left text-sm transition-colors ${executionId === e.id ? 'border-primary bg-primary/5' : 'border-transparent hover:bg-secondary'}`}
              >
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-foreground">{e.workflowName}</span>
                  <span className={`ml-auto rounded px-1.5 py-0.5 text-[10px] font-semibold ${EXECUTION_COLOR[e.status] ?? ''}`}>{t.agentStudio.executionStatus[e.status as keyof typeof t.agentStudio.executionStatus] ?? e.status}</span>
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                  <span>{new Date(e.createdAt).toLocaleString()}</span>
                  <span>P{e.priority}</span>
                  <span>{t.agentStudio.modes[e.mode as 'production' | 'test' | 'dryRun']}</span>
                  <span>{fmtUsd(e.costUsd)}</span>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
      <div>{executionId ? <ExecutionView key={executionId} id={executionId} replayable={mode === 'history'} onChanged={load} /> : <div className={`${card} text-sm text-muted-foreground`}>{s.pick}</div>}</div>
    </div>
  );
}

// Node states from the events alone, up to `upTo` (replay): what the log says happened, nothing re-run
function statesFromEvents(events: StudioEvent[], upTo: number): Record<string, NodeStatus> {
  const out: Record<string, NodeStatus> = {};
  for (const e of events) {
    if (e.id > upTo || !e.nodeId) continue;
    const map: Record<string, NodeStatus> = {
      'node.started': 'running', 'node.completed': 'completed', 'node.failed': 'failed', 'node.retrying': 'retrying',
      'node.waiting': 'waiting', 'node.awaitingApproval': 'awaitingApproval', 'node.resumed': 'pending', 'node.retryRequested': 'pending',
    };
    if (map[e.type]) out[e.nodeId] = map[e.type];
  }
  return out;
}

export function ExecutionView({ id, replayable, onChanged }: { id: string; replayable?: boolean; onChanged?: () => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.executions;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [eventFilter, setEventFilter] = useState('');
  const [replayAt, setReplayAt] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(() => api<Detail>(`/api/admin/agent-studio/executions/${id}`).then(setDetail).catch((e: Error) => setError(e.message)), [id]);
  useEffect(() => {
    load();
  }, [load]);

  // Follows the event stream while the execution isn't final; each event reloads the run state (at most every 400 ms)
  const status = detail?.execution.status;
  useEffect(() => {
    if (!status || FINAL.has(status)) return;
    const source = new EventSource(`/api/admin/agent-studio/executions/${id}/stream?after=${detail?.events.at(-1)?.id ?? 0}`);
    const refresh = () => {
      if (refreshTimer.current) return;
      refreshTimer.current = setTimeout(() => {
        refreshTimer.current = null;
        load();
        onChanged?.();
      }, 400);
    };
    source.addEventListener('studio', refresh);
    source.addEventListener('end', () => { source.close(); refresh(); });
    return () => source.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, status, load]);

  useEffect(() => {
    if (!playing || !detail) return;
    const events = detail.events;
    const timer = setInterval(() => {
      setReplayAt((at) => {
        const i = events.findIndex((e) => e.id > (at ?? 0));
        if (i < 0) { setPlaying(false); return at; }
        return events[i].id;
      });
    }, 350);
    return () => clearInterval(timer);
  }, [playing, detail]);

  const labels = useMemo(() => ({ kind: (k: string) => t.agentStudio.nodeKinds[k as NodeKind] ?? k, handler: (h?: string) => h }), [t]);
  const flow = useMemo(() => {
    if (!detail) return { nodes: [], edges: [] };
    const exec = detail.execution;
    let run: RunState = exec.runState;
    if (replayAt !== null) {
      const states = statesFromEvents(detail.events, replayAt);
      run = { ...run, nodes: Object.fromEntries(exec.graph.nodes.map((n) => [n.id, { ...run.nodes[n.id], status: states[n.id] ?? 'pending', error: undefined, runs: 0 }])), edges: {} };
      // Edges taken up to this point, from completed events' edge lists
      for (const e of detail.events) if (e.id <= replayAt && Array.isArray(e.data.edges)) for (const edge of e.data.edges as string[]) run.edges[edge] = 'active';
    }
    return {
      nodes: toFlowNodes(exec.graph, labels, run).map((n) => ({ ...n, selected: n.id === selected, draggable: false })),
      edges: toFlowEdges(exec.graph, run, (on) => t.agentStudio.edgeKinds[on as EdgeKind] ?? on),
    };
  }, [detail, replayAt, labels, selected, t]);

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/agent-studio/executions/${id}`, { method: 'POST', json: body });
      await load();
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!detail) return <div className={`${card} text-sm ${error ? 'text-red-500' : 'text-muted-foreground'}`}>{error ?? t.agentStudio.loading}</div>;
  const exec = detail.execution;
  const nodeState = selected ? exec.runState.nodes[selected] : null;
  const runs = detail.nodeRuns.filter((r) => !selected || r.nodeId === selected);
  const events = detail.events.filter((e) => (!eventFilter || e.type.startsWith(eventFilter)) && (!selected || e.nodeId === selected || !e.nodeId));
  const active = !FINAL.has(exec.status);

  return (
    <div className="space-y-3">
      <div className={`${card} flex flex-wrap items-center gap-3 text-sm`}>
        <span className={`rounded px-2 py-0.5 text-xs font-semibold ${EXECUTION_COLOR[exec.status] ?? ''}`}>{t.agentStudio.executionStatus[exec.status as keyof typeof t.agentStudio.executionStatus] ?? exec.status}</span>
        <span className="text-muted-foreground">{t.agentStudio.modes[exec.mode as 'production' | 'test' | 'dryRun']} · P{exec.priority} · {exec.workflowVersion ? `v${exec.workflowVersion}` : s.draft}</span>
        <span className="text-muted-foreground">{fmtUsd(exec.costUsd)} · {exec.tokens.toLocaleString()} {s.tokens} · {exec.nodeRuns} {s.nodeRuns}</span>
        <span className="font-mono text-[11px] text-muted-foreground" title={s.correlation}>{exec.correlationId.slice(0, 8)}</span>
        <div className="ml-auto flex gap-2">
          {active && <button type="button" className={secondaryButton} disabled={busy} onClick={() => window.confirm(s.cancelConfirm) && act({ action: 'cancel' })}>{s.cancel}</button>}
          {replayable && (
            <>
              <button type="button" className={secondaryButton} onClick={() => { setReplayAt(0); setPlaying(true); }}>{s.replay}</button>
              {replayAt !== null && <button type="button" className={secondaryButton} onClick={() => { setPlaying(false); setReplayAt(null); }}>{s.exitReplay}</button>}
            </>
          )}
        </div>
      </div>
      {exec.error && <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-500">{exec.error}</p>}
      {error && <p className="text-sm text-red-500">{error}</p>}
      {replayAt !== null && detail.events.length > 0 && (
        <div className={`${card} flex items-center gap-3`}>
          <button type="button" className={secondaryButton} onClick={() => setPlaying((p) => !p)}>{playing ? s.pause : s.play}</button>
          <input type="range" className="flex-1" min={0} max={detail.events.length} value={detail.events.findIndex((e) => e.id > replayAt) === -1 ? detail.events.length : detail.events.findIndex((e) => e.id > replayAt)} onChange={(e) => { setPlaying(false); const i = Number(e.target.value); setReplayAt(i === 0 ? 0 : detail.events[i - 1].id); }} />
          <span className="text-xs text-muted-foreground">{s.replayHint}</span>
        </div>
      )}
      <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
        {(['idle', 'waiting', 'running', 'completed', 'retrying', 'failed', 'awaitingApproval', 'skipped'] as const).map((k) => (
          <span key={k} className="flex items-center gap-1"><span className={`h-2 w-2 rounded-full ${STATUS_STYLE[k].dot}`} />{t.agentStudio.nodeStatus[k]}</span>
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="h-[600px] rounded-xl border border-border bg-card">
          <ReactFlow nodes={flow.nodes} edges={flow.edges} nodeTypes={nodeTypes} nodesConnectable={false} nodesDraggable={false} onNodeClick={(_, n) => setSelected((cur) => (cur === n.id ? null : n.id))} onPaneClick={() => setSelected(null)} fitView>
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        <div className={`${card} space-y-3 overflow-y-auto lg:max-h-[600px]`}>
          <h3 className={heading}>{selected ? exec.graph.nodes.find((n) => n.id === selected)?.label : s.inspector}</h3>
          {nodeState && (
            <div className="space-y-2 text-xs">
              <p className="text-muted-foreground">{t.agentStudio.nodeStatus[nodeState.status]}{nodeState.outcome ? ` · ${nodeState.outcome}` : ''} · {s.runs} {nodeState.runs}{nodeState.iterations ? ` · ${s.iterations} ${nodeState.iterations}` : ''}</p>
              {nodeState.error && <p className="text-red-500">{nodeState.error}</p>}
              {nodeState.status === 'awaitingApproval' && <ApprovalForm busy={busy} onDecide={(approve, note) => act({ action: approve ? 'approve' : 'reject', nodeId: selected, note })} />}
              {nodeState.status === 'failed' && exec.status === 'failed' && <button type="button" className={primaryButton} disabled={busy} onClick={() => act({ action: 'retry', nodeId: selected })}>{s.retryNode}</button>}
            </div>
          )}
          {!selected && exec.status === 'awaitingApproval' && <p className="text-xs text-purple-400">{s.selectApproval}</p>}
          {!selected && exec.result != null && <Json label={s.result} value={exec.result} />}
          <div className="space-y-2">
            {runs.map((r) => (
              <details key={r.id} className="rounded-lg border border-border p-2 text-xs">
                <summary className="cursor-pointer text-foreground">
                  <span className="font-semibold">{r.nodeId}</span> · {r.outcome ?? r.status} · {fmtMs(r.latencyMs)}
                  {r.model && <span className="text-muted-foreground"> · {r.model} ({r.target})</span>}
                  {r.attempt > 1 && <span className="text-orange-500"> · {s.attempt} {r.attempt}</span>}
                </summary>
                <div className="mt-2 space-y-1 text-muted-foreground">
                  <p>{s.agent}: {r.agentId ?? '—'} v{r.agentVersion ?? 0} · {s.iteration} {r.iteration}</p>
                  {r.model && <p>{s.tokens}: {r.inputTokens ?? 0} / {r.outputTokens ?? 0} · {fmtUsd(r.costUsd)}</p>}
                  {r.error && <p className="text-red-500">{r.error}</p>}
                  <Json label={s.input} value={r.inputSummary} />
                  <Json label={s.output} value={r.output} />
                  {r.validation != null && <Json label={s.validation} value={r.validation} />}
                </div>
              </details>
            ))}
          </div>
        </div>
      </div>
      <div className={card}>
        <div className="flex items-center gap-2">
          <h3 className={heading}>{s.events}</h3>
          <select className={`${input} ml-auto w-auto`} value={eventFilter} onChange={(e) => setEventFilter(e.target.value)}>
            <option value="">{s.allEvents}</option>
            <option value="node.">{s.nodeEvents}</option>
            <option value="execution.">{s.executionEvents}</option>
            <option value="approval.">{s.approvalEvents}</option>
          </select>
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">{s.eventsHint}</p>
        <ol className="mt-2 max-h-72 space-y-0.5 overflow-y-auto font-mono text-[11px]">
          {events.map((e) => (
            <li key={e.id} className={`flex gap-2 ${replayAt !== null && e.id > replayAt ? 'opacity-30' : ''}`}>
              <span className="text-muted-foreground">{new Date(e.at).toLocaleTimeString()}</span>
              <span className="text-foreground">{e.type}</span>
              {e.nodeId && <span className="text-primary">{e.nodeId}</span>}
              <span className="truncate text-muted-foreground">{summarizeData(e.data)}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function summarizeData(data: Record<string, unknown>) {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === null || v === undefined || k === 'edges') continue;
    parts.push(`${k}=${typeof v === 'object' ? JSON.stringify(v).slice(0, 60) : String(v).slice(0, 80)}`);
  }
  return parts.join(' ');
}

function Json({ label, value }: { label: string; value: unknown }) {
  if (value === null || value === undefined) return null;
  return (
    <div>
      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</p>
      <pre className="mt-0.5 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-secondary p-2 text-[11px] text-foreground">{JSON.stringify(value, null, 2)}</pre>
    </div>
  );
}

function ApprovalForm({ busy, onDecide }: { busy: boolean; onDecide: (approve: boolean, note: string) => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.executions;
  const [note, setNote] = useState('');
  return (
    <div className="space-y-2 rounded-lg border border-purple-500/40 bg-purple-500/5 p-2">
      <input className={input} placeholder={s.approvalNote} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex gap-2">
        <button type="button" className={primaryButton} disabled={busy} onClick={() => onDecide(true, note)}>{s.approve}</button>
        <button type="button" className={secondaryButton} disabled={busy} onClick={() => onDecide(false, note)}>{s.reject}</button>
      </div>
    </div>
  );
}
