'use client';

import { Background, Controls, MiniMap, ReactFlow, type Connection, type EdgeChange, type NodeChange } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { publishIssues, type GraphIssue } from '@/lib/agentStudio/graph';
import type { HandlerSpec } from '@/lib/agentStudio/handlerSpecs';
import {
  CONDITION_OPS, EDGE_KINDS, HANDLER_KINDS, LIMIT_CEILINGS, NODE_KINDS, PRIORITIES, PRIORITY_LABELS,
  type EdgeKind, type GraphDefinition, type NodeDef, type NodeKind,
} from '@/lib/agentStudio/types';
import { api, card, heading, input, nodeTypes, primaryButton, secondaryButton, toFlowEdges, toFlowNodes } from './flow';

// Graph Builder: palette on the left, the canvas in the middle, the inspector on the right. The draft is saved to the
// server (optimistic, 409 when someone saved meanwhile), checked live with the same validator the server uses
// (graph.ts), run in the Testing Lab's dry-run mode, and published as a new immutable version. Restoring a version
// copies it into the draft.

type Workflow = { id: number; key: string; name: string; description: string; trigger: string; draft: GraphDefinition; draftUpdatedAt: string; publishedVersion: number | null };
type Palette = { nodeKinds: NodeKind[]; edgeKinds: EdgeKind[]; handlers: (HandlerSpec & { available: boolean })[]; templates: { key: string; name: string; description: string }[] };
type Version = { version: number; note: string; publishedAt: string; nodes: number };

const DEFAULT_EDGE: Partial<Record<NodeKind, EdgeKind>> = { condition: 'true', evaluator: 'pass', approval: 'approved' };

export default function GraphBuilder({ workflowId, onWorkflow, openExecution }: { workflowId: number | null; onWorkflow: (id: number) => void; openExecution: (id: string) => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.builder;
  const [list, setList] = useState<Workflow[]>([]);
  const [palette, setPalette] = useState<Palette | null>(null);
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [graph, setGraph] = useState<GraphDefinition | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [dirty, setDirty] = useState(false);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);

  const loadList = useCallback(() => api<{ workflows: Workflow[]; palette: Palette }>('/api/admin/agent-studio/workflows').then((d) => { setList(d.workflows); setPalette(d.palette); return d; }), []);
  useEffect(() => {
    loadList().then((d) => { if (!workflowId && d.workflows[0]) onWorkflow(d.workflows[0].id); }).catch((e: Error) => setMessage({ text: e.message, error: true }));
  }, [loadList, workflowId, onWorkflow]);

  const applyWorkflow = useCallback((d: { workflow: Workflow; versions: Version[] }) => {
    setWorkflow(d.workflow);
    setGraph(d.workflow.draft);
    setVersions(d.versions);
    setDirty(false);
    setSelectedNode(null);
    setSelectedEdge(null);
  }, []);
  const loadWorkflow = useCallback(
    (id: number) => api<{ workflow: Workflow; versions: Version[] }>(`/api/admin/agent-studio/workflows/${id}`).then(applyWorkflow),
    [applyWorkflow]
  );
  useEffect(() => {
    if (!workflowId) return;
    let live = true;
    api<{ workflow: Workflow; versions: Version[] }>(`/api/admin/agent-studio/workflows/${workflowId}`)
      .then((d) => live && applyWorkflow(d))
      .catch((e: Error) => live && setMessage({ text: e.message, error: true }));
    return () => {
      live = false;
    };
  }, [workflowId, applyWorkflow]);

  const handlerById = useMemo(() => new Map((palette?.handlers ?? []).map((h) => [h.id, h])), [palette]);
  const issues: GraphIssue[] = useMemo(() => (graph ? publishIssues(graph) : []), [graph]);
  const issueNodes = useMemo(() => new Set(issues.map((i) => i.nodeId).filter(Boolean) as string[]), [issues]);
  const labels = useMemo(() => ({ kind: (k: string) => t.agentStudio.nodeKinds[k as NodeKind] ?? k, handler: (id?: string) => (id ? handlerById.get(id)?.label ?? id : undefined) }), [t, handlerById]);
  const nodes = useMemo(() => (graph ? toFlowNodes(graph, labels, null, issueNodes).map((n) => ({ ...n, selected: n.id === selectedNode })) : []), [graph, labels, issueNodes, selectedNode]);
  const edges = useMemo(() => (graph ? toFlowEdges(graph, null, (on) => t.agentStudio.edgeKinds[on as EdgeKind] ?? on).map((e) => ({ ...e, selected: e.id === selectedEdge })) : []), [graph, selectedEdge, t]);

  const update = useCallback((fn: (g: GraphDefinition) => GraphDefinition) => {
    setGraph((g) => (g ? fn(g) : g));
    setDirty(true);
  }, []);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      for (const c of changes) {
        if (c.type === 'select') {
          if (c.selected) { setSelectedNode(c.id); setSelectedEdge(null); } else setSelectedNode((cur) => (cur === c.id ? null : cur));
        }
      }
      const moved = changes.filter((c) => c.type === 'position' && c.position);
      const removed = new Set(changes.filter((c) => c.type === 'remove').map((c) => (c as { id: string }).id));
      if (!moved.length && !removed.size) return;
      update((g) => ({
        ...g,
        nodes: g.nodes
          .filter((n) => !removed.has(n.id))
          .map((n) => {
            const m = moved.find((c) => (c as { id: string }).id === n.id) as { position: { x: number; y: number } } | undefined;
            return m ? { ...n, position: { x: Math.round(m.position.x), y: Math.round(m.position.y) } } : n;
          }),
        edges: removed.size ? g.edges.filter((e) => !removed.has(e.source) && !removed.has(e.target)) : g.edges,
      }));
    },
    [update]
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      for (const c of changes) if (c.type === 'select') {
        if (c.selected) { setSelectedEdge(c.id); setSelectedNode(null); } else setSelectedEdge((cur) => (cur === c.id ? null : cur));
      }
      const removed = new Set(changes.filter((c) => c.type === 'remove').map((c) => (c as { id: string }).id));
      if (removed.size) update((g) => ({ ...g, edges: g.edges.filter((e) => !removed.has(e.id)) }));
    },
    [update]
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target) return;
      update((g) => {
        const source = g.nodes.find((n) => n.id === c.source);
        const used = new Set(g.edges.filter((e) => e.source === c.source).map((e) => e.on));
        let on: EdgeKind = DEFAULT_EDGE[source?.kind ?? 'agent'] ?? 'next';
        if (on === 'true' && used.has('true')) on = 'false';
        if (on === 'pass' && used.has('pass')) on = 'fail';
        if (on === 'approved' && used.has('approved')) on = 'rejected';
        let n = g.edges.length + 1;
        while (g.edges.some((e) => e.id === `e${n}`)) n += 1;
        return { ...g, edges: [...g.edges, { id: `e${n}`, source: c.source!, target: c.target!, on }] };
      });
    },
    [update]
  );

  const addNode = (kind: NodeKind) => {
    if (!graph) return;
    let n = graph.nodes.length + 1;
    while (graph.nodes.some((x) => x.id === `${kind}${n}`)) n += 1;
    const id = `${kind}${n}`;
    const maxY = Math.max(0, ...graph.nodes.map((x) => x.position.y));
    const node: NodeDef = { id, kind, label: t.agentStudio.nodeKinds[kind], position: { x: 40, y: maxY + 120 } };
    if (kind === 'loop' || kind === 'evaluator') node.config = { maxIterations: 3 };
    if (kind === 'condition') node.config = { path: '', op: 'truthy' };
    if (kind === 'approval') node.config = { prompt: '' };
    if (kind === 'output') node.config = { paths: [] };
    update((g) => ({ ...g, nodes: [...g.nodes, node] }));
    setSelectedNode(id);
    setSelectedEdge(null);
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      if (!workflow || !graph) return;
      const d = await api<{ updatedAt: string }>(`/api/admin/agent-studio/workflows/${workflow.id}`, { method: 'PUT', json: { graph, expectedUpdatedAt: workflow.draftUpdatedAt } });
      setWorkflow({ ...workflow, draft: graph, draftUpdatedAt: d.updatedAt });
      setDirty(false);
      setMessage({ text: s.saved });
    });

  const publish = () =>
    run(async () => {
      if (!workflow) return;
      if (dirty) throw new Error(s.saveFirst);
      const note = window.prompt(s.publishNote) ?? '';
      const d = await api<{ version: number }>(`/api/admin/agent-studio/workflows/${workflow.id}`, { method: 'POST', json: { action: 'publish', note } });
      setMessage({ text: s.published.replace('{version}', String(d.version)) });
      await loadWorkflow(workflow.id);
      await loadList();
    });

  const testRun = () =>
    run(async () => {
      if (!workflow) return;
      if (dirty) throw new Error(s.saveFirst);
      const d = await api<{ id: string }>('/api/admin/agent-studio/executions', { method: 'POST', json: { workflowId: workflow.id, mode: 'dryRun', useDraft: true } });
      openExecution(d.id);
    });

  const restore = (version: number) =>
    run(async () => {
      if (!workflow || !window.confirm(s.restoreConfirm.replace('{version}', String(version)))) return;
      await api(`/api/admin/agent-studio/workflows/${workflow.id}`, { method: 'POST', json: { action: 'restore', version } });
      await loadWorkflow(workflow.id);
      setMessage({ text: s.restored.replace('{version}', String(version)) });
    });

  const node = graph?.nodes.find((n) => n.id === selectedNode) ?? null;
  const edge = graph?.edges.find((e) => e.id === selectedEdge) ?? null;
  const setNode = (patch: Partial<NodeDef>) => node && update((g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === node.id ? { ...n, ...patch } : n)) }));
  const setConfig = (patch: Record<string, unknown>) => node && setNode({ config: { ...(node.config ?? {}), ...patch } });

  return (
    <div className="space-y-3">
      <div className={`${card} flex flex-wrap items-center gap-2`}>
        <select className={`${input} w-auto`} value={workflow?.id ?? ''} onChange={(e) => { if (dirty && !window.confirm(s.discard)) return; onWorkflow(Number(e.target.value)); }}>
          {list.map((w) => <option key={w.id} value={w.id}>{w.name}{w.publishedVersion ? ` (v${w.publishedVersion})` : ` (${s.unpublished})`}</option>)}
        </select>
        <button type="button" className={secondaryButton} onClick={() => setCreating((v) => !v)}>{s.newWorkflow}</button>
        <span className="mx-1 h-6 w-px bg-border" />
        <button type="button" className={primaryButton} disabled={busy || !dirty} onClick={save}>{s.save}</button>
        <button type="button" className={secondaryButton} disabled={busy} onClick={testRun}>{s.testRun}</button>
        <button type="button" className={secondaryButton} disabled={busy || issues.length > 0} onClick={publish} title={issues.length ? s.fixFirst : undefined}>{s.publish}</button>
        {versions.length > 0 && (
          <select className={`${input} w-auto`} value="" onChange={(e) => e.target.value && restore(Number(e.target.value))}>
            <option value="">{s.restore}</option>
            {versions.map((v) => <option key={v.version} value={v.version}>v{v.version} · {new Date(v.publishedAt).toLocaleDateString()}{v.note ? ` · ${v.note}` : ''}</option>)}
          </select>
        )}
        {dirty && <span className="text-xs text-amber-500">{s.unsaved}</span>}
        {message && <span className={`text-xs ${message.error ? 'text-red-500' : 'text-muted-foreground'}`}>{message.text}</span>}
      </div>
      {creating && palette && <NewWorkflow templates={palette.templates} onCreated={(id) => { setCreating(false); loadList().then(() => onWorkflow(id)); }} />}
      {workflow && <p className="text-sm text-muted-foreground">{workflow.description} <span className="text-xs">· {s.trigger}: {workflow.trigger}</span></p>}

      <div className="grid gap-3 lg:grid-cols-[170px_minmax(0,1fr)_320px]">
        <div className={`${card} space-y-1`}>
          <h3 className={heading}>{s.palette}</h3>
          <p className="text-[11px] text-muted-foreground">{s.paletteHint}</p>
          {NODE_KINDS.map((k) => (
            <button key={k} type="button" onClick={() => addNode(k)} className="block w-full rounded-md border border-border px-2 py-1 text-left text-xs text-foreground hover:bg-secondary">
              + {t.agentStudio.nodeKinds[k]}
            </button>
          ))}
        </div>
        <div className="h-[640px] rounded-xl border border-border bg-card">
          {graph && (
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onPaneClick={() => { setSelectedNode(null); setSelectedEdge(null); }}
              fitView
              deleteKeyCode={['Backspace', 'Delete']}
              colorMode={undefined}
              proOptions={{ hideAttribution: false }}
            >
              <Background />
              <Controls />
              <MiniMap pannable zoomable className="!bg-background" />
            </ReactFlow>
          )}
        </div>
        <div className={`${card} space-y-3 overflow-y-auto lg:max-h-[640px]`}>
          <h3 className={heading}>{s.inspector}</h3>
          {node && graph && <NodeInspector node={node} graph={graph} handlers={palette?.handlers ?? []} setNode={setNode} setConfig={setConfig} />}
          {edge && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">{edge.source} → {edge.target}</p>
              <label className="block text-xs text-muted-foreground">
                {s.edgeOn}
                <select className={input} value={edge.on} onChange={(e) => update((g) => ({ ...g, edges: g.edges.map((x) => (x.id === edge.id ? { ...x, on: e.target.value as EdgeKind } : x)) }))}>
                  {EDGE_KINDS.map((k) => <option key={k} value={k}>{t.agentStudio.edgeKinds[k]}</option>)}
                </select>
              </label>
              <button type="button" className={secondaryButton} onClick={() => update((g) => ({ ...g, edges: g.edges.filter((x) => x.id !== edge.id) }))}>{s.deleteEdge}</button>
            </div>
          )}
          {!node && !edge && graph && <GraphSettings graph={graph} update={update} />}
          <div className="border-t border-border pt-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{s.issues} ({issues.length})</h4>
            {issues.length === 0 ? (
              <p className="mt-1 text-xs text-green-500">{s.valid}</p>
            ) : (
              <ul className="mt-1 space-y-1 text-xs">
                {issues.map((i, n) => (
                  <li key={n}>
                    <button type="button" className="text-left text-red-500 hover:underline" onClick={() => { if (i.nodeId) setSelectedNode(i.nodeId); if (i.edgeId) setSelectedEdge(i.edgeId); }}>
                      {i.message}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function NodeInspector({ node, graph, handlers, setNode, setConfig }: { node: NodeDef; graph: GraphDefinition; handlers: (HandlerSpec & { available: boolean })[]; setNode: (p: Partial<NodeDef>) => void; setConfig: (p: Record<string, unknown>) => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.builder;
  const spec = handlers.find((h) => h.id === node.handler);
  const outputs = graph.nodes.filter((n) => n.output).map((n) => n.output!);
  const paths = [...Object.keys(graph.input).map((k) => `input.${k}`), 'input.userId', ...outputs];
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{t.agentStudio.nodeKinds[node.kind]} · <span className="font-mono">{node.id}</span></p>
      <label className="block text-xs text-muted-foreground">
        {s.label}
        <input className={input} maxLength={80} value={node.label} onChange={(e) => setNode({ label: e.target.value })} />
      </label>
      {HANDLER_KINDS.includes(node.kind) && (
        <>
          <label className="block text-xs text-muted-foreground">
            {s.handler}
            <select className={input} value={node.handler ?? ''} onChange={(e) => setNode({ handler: e.target.value || undefined, inputs: {} })}>
              <option value="">—</option>
              {handlers.filter((h) => h.kinds.includes(node.kind)).map((h) => <option key={h.id} value={h.id} disabled={!h.available}>{h.label}{h.available ? '' : ` (${s.notAvailable})`}</option>)}
            </select>
          </label>
          {spec && (
            <div className="rounded-md bg-secondary p-2 text-[11px] text-muted-foreground">
              <p>{spec.description}</p>
              <p className="mt-1">{s.permissions}: {spec.permissions.join(', ') || '—'}</p>
              {spec.consequential && <p className="mt-1 text-amber-500">{s.consequential}</p>}
            </div>
          )}
          {spec?.inputs.map((p) => (
            <label key={p.name} className="block text-xs text-muted-foreground">
              {p.name}{p.required ? ' *' : ''} <span className="text-[10px]">{p.description}</span>
              <input className={`${input} font-mono`} list={`paths-${node.id}`} value={node.inputs?.[p.name] ?? ''} onChange={(e) => {
                const next = { ...(node.inputs ?? {}) };
                if (e.target.value) next[p.name] = e.target.value; else delete next[p.name];
                setNode({ inputs: next });
              }} />
            </label>
          ))}
          <datalist id={`paths-${node.id}`}>{paths.map((p) => <option key={p} value={p} />)}</datalist>
          <label className="block text-xs text-muted-foreground">
            {s.output}
            <input className={`${input} font-mono`} value={node.output ?? ''} onChange={(e) => setNode({ output: e.target.value || undefined })} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs text-muted-foreground">
              {s.timeout}
              <input type="number" className={input} value={node.timeoutMs ?? ''} placeholder={s.agentDefault} onChange={(e) => setNode({ timeoutMs: e.target.value ? Number(e.target.value) : undefined })} />
            </label>
            <label className="block text-xs text-muted-foreground">
              {s.retries}
              <input type="number" className={input} value={node.maxRetries ?? ''} placeholder={s.agentDefault} onChange={(e) => setNode({ maxRetries: e.target.value ? Number(e.target.value) : undefined })} />
            </label>
          </div>
        </>
      )}
      {(node.kind === 'loop' || node.kind === 'evaluator') && (
        <label className="block text-xs text-muted-foreground">
          {s.maxIterations}
          <input type="number" min={1} max={10} className={input} value={Number(node.config?.maxIterations ?? 3)} onChange={(e) => setConfig({ maxIterations: Number(e.target.value) })} />
        </label>
      )}
      {node.kind === 'condition' && (
        <div className="grid grid-cols-3 gap-2">
          <label className="col-span-3 block text-xs text-muted-foreground">
            {s.conditionPath}
            <input className={`${input} font-mono`} list={`paths-c-${node.id}`} value={String(node.config?.path ?? '')} onChange={(e) => setConfig({ path: e.target.value })} />
            <datalist id={`paths-c-${node.id}`}>{paths.map((p) => <option key={p} value={p} />)}</datalist>
          </label>
          <select className={input} value={String(node.config?.op ?? 'truthy')} onChange={(e) => setConfig({ op: e.target.value })}>
            {CONDITION_OPS.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
          <input className={`${input} col-span-2`} placeholder={s.conditionValue} value={node.config?.value === undefined ? '' : String(node.config.value)} onChange={(e) => setConfig({ value: e.target.value === '' ? undefined : Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : e.target.value })} />
        </div>
      )}
      {node.kind === 'approval' && (
        <label className="block text-xs text-muted-foreground">
          {s.approvalPrompt}
          <input className={input} maxLength={500} value={String(node.config?.prompt ?? '')} onChange={(e) => setConfig({ prompt: e.target.value })} />
        </label>
      )}
      {node.kind === 'output' && (
        <label className="block text-xs text-muted-foreground">
          {s.outputPaths}
          <input className={`${input} font-mono`} value={((node.config?.paths as string[]) ?? []).join(', ')} onChange={(e) => setConfig({ paths: e.target.value.split(',').map((p) => p.trim()).filter(Boolean) })} />
        </label>
      )}
    </div>
  );
}

function GraphSettings({ graph, update }: { graph: GraphDefinition; update: (fn: (g: GraphDefinition) => GraphDefinition) => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.builder;
  const [newKey, setNewKey] = useState('');
  const limit = (key: keyof GraphDefinition['limits'], step: number) => (
    <label className="block text-xs text-muted-foreground">
      {s.limits[key]}
      <input type="number" step={step} min={0} max={LIMIT_CEILINGS[key]} className={input} value={graph.limits[key]} onChange={(e) => update((g) => ({ ...g, limits: { ...g.limits, [key]: Number(e.target.value) } }))} />
    </label>
  );
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{s.graphHint}</p>
      <label className="block text-xs text-muted-foreground">
        {s.priority}
        <select className={input} value={graph.priority} onChange={(e) => update((g) => ({ ...g, priority: Number(e.target.value) as GraphDefinition['priority'] }))}>
          {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        {limit('maxCostUsd', 0.05)}
        {limit('maxTokens', 1000)}
        {limit('maxNodeRuns', 1)}
        {limit('maxDurationMs', 1000)}
      </div>
      <h4 className="pt-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">{s.inputs}</h4>
      {Object.entries(graph.input).map(([key, type]) => (
        <div key={key} className="flex items-center gap-2 text-xs">
          <span className="font-mono text-foreground">{key}</span>
          <select className={`${input} w-auto`} value={type} onChange={(e) => update((g) => ({ ...g, input: { ...g.input, [key]: e.target.value as typeof type } }))}>
            {(['string', 'number', 'boolean', 'string[]', 'number[]'] as const).map((x) => <option key={x}>{x}</option>)}
          </select>
          <button type="button" className="text-red-500" onClick={() => update((g) => { const next = { ...g.input }; delete next[key]; return { ...g, input: next }; })}>×</button>
        </div>
      ))}
      <div className="flex gap-2">
        <input className={`${input} font-mono`} placeholder={s.inputKey} value={newKey} onChange={(e) => setNewKey(e.target.value.replace(/[^A-Za-z0-9_]/g, ''))} />
        <button type="button" className={secondaryButton} disabled={!newKey || newKey === 'userId'} onClick={() => { update((g) => ({ ...g, input: { ...g.input, [newKey]: 'string' } })); setNewKey(''); }}>+</button>
      </div>
    </div>
  );
}

function NewWorkflow({ templates, onCreated }: { templates: { key: string; name: string; description: string }[]; onCreated: (id: number) => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.builder;
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [template, setTemplate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setError(null);
    try {
      const d = await api<{ id: number }>('/api/admin/agent-studio/workflows', { method: 'POST', json: { key, name, template: template || undefined } });
      onCreated(d.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className={`${card} grid gap-2 sm:grid-cols-4`}>
      <input className={`${input} font-mono`} placeholder={s.key} value={key} onChange={(e) => setKey(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} />
      <input className={input} placeholder={s.name} value={name} onChange={(e) => setName(e.target.value)} />
      <select className={input} value={template} onChange={(e) => setTemplate(e.target.value)}>
        <option value="">{s.empty}</option>
        {templates.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}
      </select>
      <button type="button" className={primaryButton} disabled={!key || !name} onClick={create}>{s.create}</button>
      {error && <p className="text-xs text-red-500 sm:col-span-4">{error}</p>}
    </div>
  );
}
