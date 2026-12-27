'use client';

import { Handle, MarkerType, Position, type Edge, type Node, type NodeProps } from '@xyflow/react';
import { memo } from 'react';
import type { EdgeDef, GraphDefinition, NodeDef, NodeStatus, RunState } from '@/lib/agentStudio/types';

// The pieces the Graph Builder and Live Execution share: one node component for every kind, the colors of each
// node state (gray idle, yellow waiting, blue running, green completed, orange retrying, red failed, purple awaiting
// approval) and the conversion between a GraphDefinition and React Flow's nodes and edges.

export type StudioNodeData = {
  def: NodeDef;
  status?: NodeStatus;
  detail?: string | null;
  issue?: boolean;
  handlerLabel?: string;
  kindLabel: string;
};
export type StudioNode = Node<StudioNodeData, 'studio'>;

export const STATUS_STYLE: Record<NodeStatus | 'idle', { border: string; bg: string; dot: string }> = {
  idle: { border: 'border-slate-400/60', bg: 'bg-card', dot: 'bg-slate-400' },
  pending: { border: 'border-slate-400/60', bg: 'bg-card', dot: 'bg-slate-400' },
  skipped: { border: 'border-slate-400/30 border-dashed', bg: 'bg-card opacity-50', dot: 'bg-slate-300' },
  waiting: { border: 'border-yellow-400', bg: 'bg-yellow-400/10', dot: 'bg-yellow-400' },
  running: { border: 'border-blue-500', bg: 'bg-blue-500/10', dot: 'bg-blue-500' },
  completed: { border: 'border-green-500', bg: 'bg-green-500/10', dot: 'bg-green-500' },
  retrying: { border: 'border-orange-500', bg: 'bg-orange-500/10', dot: 'bg-orange-500' },
  failed: { border: 'border-red-500', bg: 'bg-red-500/10', dot: 'bg-red-500' },
  awaitingApproval: { border: 'border-purple-500', bg: 'bg-purple-500/10', dot: 'bg-purple-500' },
};

const KIND_ACCENT: Record<string, string> = {
  trigger: 'text-sky-400', agent: 'text-primary', model: 'text-fuchsia-400', tool: 'text-teal-400', calculation: 'text-teal-400',
  condition: 'text-amber-400', parallel: 'text-indigo-400', merge: 'text-indigo-400', evaluator: 'text-emerald-400', loop: 'text-amber-400',
  approval: 'text-purple-400', output: 'text-sky-400', success: 'text-green-500', failure: 'text-red-500',
};

export const StudioNodeView = memo(function StudioNodeView({ data, selected }: NodeProps<StudioNode>) {
  const status = data.status ?? 'idle';
  const style = STATUS_STYLE[status];
  const pulsing = status === 'running' || status === 'retrying';
  return (
    <div
      className={`relative min-w-[150px] max-w-[220px] rounded-lg border-2 px-3 py-2 text-left shadow-sm ${style.border} ${style.bg} ${selected ? 'ring-2 ring-primary ring-offset-1 ring-offset-background' : ''} ${data.issue ? 'outline outline-2 outline-red-500/70' : ''}`}
    >
      {pulsing && <span className={`absolute inset-0 -z-10 rounded-lg ${style.dot} opacity-30 animate-ping`} />}
      <Handle type="target" position={Position.Top} className="!bg-slate-400" />
      <div className="flex items-center gap-1.5">
        <span className={`h-2 w-2 shrink-0 rounded-full ${style.dot} ${pulsing ? 'animate-pulse' : ''}`} />
        <span className={`text-[10px] font-bold uppercase tracking-wider ${KIND_ACCENT[data.def.kind] ?? 'text-muted-foreground'}`}>{data.kindLabel}</span>
      </div>
      <div className="mt-0.5 text-sm font-semibold text-foreground leading-tight">{data.def.label}</div>
      {data.handlerLabel && <div className="text-[11px] text-muted-foreground leading-tight">{data.handlerLabel}</div>}
      {data.detail && <div className="mt-1 text-[11px] text-muted-foreground leading-tight line-clamp-2">{data.detail}</div>}
      <Handle type="source" position={Position.Bottom} className="!bg-slate-400" />
    </div>
  );
});

export const nodeTypes = { studio: StudioNodeView };

const EDGE_COLOR: Record<string, string> = {
  next: '#94a3b8', failure: '#ef4444', timeout: '#f97316', true: '#22c55e', false: '#f59e0b', pass: '#22c55e', fail: '#f97316',
  approved: '#a855f7', rejected: '#ef4444', exhausted: '#f59e0b',
};

export function toFlowNodes(graph: GraphDefinition, labels: { kind: (k: string) => string; handler: (id?: string) => string | undefined }, run?: RunState | null, issues?: Set<string>): StudioNode[] {
  return graph.nodes.map((def) => {
    const st = run?.nodes[def.id];
    return {
      id: def.id,
      type: 'studio',
      position: def.position ?? { x: 0, y: 0 },
      data: {
        def,
        status: st?.status,
        detail: st?.error ?? (st && st.runs > 1 ? `×${st.runs}` : null),
        issue: issues?.has(def.id),
        handlerLabel: labels.handler(def.handler),
        kindLabel: labels.kind(def.kind),
      },
    };
  });
}

export function toFlowEdges(graph: GraphDefinition, run?: RunState | null, edgeLabel?: (on: string) => string): Edge[] {
  return graph.edges.map((e: EdgeDef) => {
    const taken = run?.edges[e.id];
    const target = run?.nodes[e.target]?.status;
    const live = taken === 'active' && (target === 'running' || target === 'retrying' || target === 'waiting');
    const color = EDGE_COLOR[e.on] ?? '#94a3b8';
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      label: e.on === 'next' ? undefined : edgeLabel ? edgeLabel(e.on) : e.on,
      animated: live || (!run && false),
      data: { on: e.on },
      style: {
        stroke: color,
        strokeWidth: taken === 'active' ? 2.5 : 1.5,
        opacity: taken === 'dead' ? 0.25 : 1,
        strokeDasharray: e.on === 'failure' || e.on === 'timeout' || e.on === 'fail' ? '5 4' : undefined,
      },
      markerEnd: { type: MarkerType.ArrowClosed, color },
      labelStyle: { fontSize: 10, fill: color, fontWeight: 600 },
      labelBgStyle: { fillOpacity: 0.85 },
    };
  });
}

export const fmtMs = (ms: number | null | undefined) => (ms == null ? '—' : ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`);
export const fmtUsd = (v: number | null | undefined) => (v == null ? '—' : v === 0 ? '$0' : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);

export const EXECUTION_COLOR: Record<string, string> = {
  queued: 'bg-slate-500/20 text-slate-300',
  running: 'bg-blue-500/20 text-blue-400',
  awaitingApproval: 'bg-purple-500/20 text-purple-400',
  completed: 'bg-green-500/20 text-green-500',
  failed: 'bg-red-500/20 text-red-500',
  canceled: 'bg-slate-500/20 text-muted-foreground',
};

export async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((data as { error?: string }).error ?? `HTTP ${res.status}`), { status: res.status, data });
  return data as T;
}

export const card = 'rounded-xl border border-border bg-card p-4';
export const heading = 'text-sm font-bold uppercase tracking-widest text-foreground';
export const input = 'w-full rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground';
export const button = 'rounded-md px-3 py-1.5 text-sm font-semibold transition-colors disabled:opacity-50';
export const primaryButton = `${button} bg-primary text-white hover:bg-primary-strong`;
export const secondaryButton = `${button} border border-border text-foreground hover:bg-secondary`;
