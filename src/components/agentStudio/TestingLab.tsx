'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { api, card, fmtMs, fmtUsd, heading, input, primaryButton } from './flow';

// Testing Lab: runs a workflow on the signed-in Admin's own account in dry-run (no model call, no external action,
// fixture data) or test mode (real models and the Admin's own laps, nothing published), from its draft or its
// published version; and compares models side by side on the built-in fixture session.

type Workflow = { id: number; name: string; publishedVersion: number | null; draft: { input: Record<string, string> } };
type Comparison = { model: string; cases: number; passed: number; avgLatencyMs: number; costUsd: number; results: { case: string; pass: boolean; issues: string[]; latencyMs: number; costUsd: number; tokens: number; output: unknown }[] };

export default function TestingLab({ openExecution }: { openExecution: (id: string) => void }) {
  const { t } = useLanguage();
  const s = t.agentStudio.lab;
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [workflowId, setWorkflowId] = useState<number | null>(null);
  const [mode, setMode] = useState<'dryRun' | 'test'>('dryRun');
  const [useDraft, setUseDraft] = useState(true);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<string[]>([]);
  const [save, setSave] = useState(true);
  const [comparison, setComparison] = useState<Comparison[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ workflows: Workflow[] }>('/api/admin/agent-studio/workflows').then((d) => { setWorkflows(d.workflows); setWorkflowId(d.workflows[0]?.id ?? null); }).catch((e: Error) => setError(e.message));
    api<{ models: string[] }>('/api/admin/agent-studio/agents').then((d) => setModels(d.models)).catch(() => {});
  }, []);
  const workflow = workflows.find((w) => w.id === workflowId);

  const start = async () => {
    if (!workflow) return;
    setBusy(true);
    setError(null);
    try {
      const input: Record<string, unknown> = {};
      for (const [k, type] of Object.entries(workflow.draft.input)) {
        const raw = inputs[k]?.trim();
        if (!raw) continue;
        input[k] = type === 'number' ? Number(raw) : type === 'boolean' ? raw === 'true' : type.endsWith('[]') ? raw.split(',').map((x) => (type === 'number[]' ? Number(x.trim()) : x.trim())).filter((x) => x !== '') : raw;
      }
      const d = await api<{ id: string }>('/api/admin/agent-studio/executions', { method: 'POST', json: { workflowId: workflow.id, mode, useDraft, input } });
      openExecution(d.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const compare = async () => {
    setBusy(true);
    setError(null);
    setComparison(null);
    try {
      const d = await api<{ results: Comparison[] }>('/api/admin/agent-studio/performance', { method: 'POST', json: { models: picked, save } });
      setComparison(d.results);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-red-500">{error}</p>}
      <div className={`${card} space-y-3`}>
        <h3 className={heading}>{s.runWorkflow}</h3>
        <p className="text-xs text-muted-foreground">{s.runHint}</p>
        <div className="grid gap-2 sm:grid-cols-3">
          <select className={input} value={workflowId ?? ''} onChange={(e) => setWorkflowId(Number(e.target.value))}>
            {workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
          <select className={input} value={mode} onChange={(e) => setMode(e.target.value as 'dryRun' | 'test')}>
            <option value="dryRun">{t.agentStudio.modes.dryRun}</option>
            <option value="test">{t.agentStudio.modes.test}</option>
          </select>
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input type="checkbox" checked={useDraft} onChange={(e) => setUseDraft(e.target.checked)} disabled={!workflow?.publishedVersion} /> {s.useDraft}
          </label>
        </div>
        <p className="text-xs text-muted-foreground">{mode === 'dryRun' ? s.dryRunHint : s.testHint}</p>
        {workflow && Object.entries(workflow.draft.input).map(([k, type]) => (
          <label key={k} className="block text-xs text-muted-foreground">
            {k} <span className="font-mono">({type})</span>
            <input className={input} value={inputs[k] ?? ''} onChange={(e) => setInputs((v) => ({ ...v, [k]: e.target.value }))} />
          </label>
        ))}
        <button type="button" className={primaryButton} disabled={busy || !workflow} onClick={start}>{s.start}</button>
      </div>

      <div className={`${card} space-y-3`}>
        <h3 className={heading}>{s.compare}</h3>
        <p className="text-xs text-muted-foreground">{s.compareHint}</p>
        <div className="flex flex-wrap gap-2">
          {models.map((m) => (
            <label key={m} className={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs ${picked.includes(m) ? 'border-primary text-foreground' : 'border-border text-muted-foreground'}`}>
              <input type="checkbox" checked={picked.includes(m)} disabled={!picked.includes(m) && picked.length >= 3} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, m] : p.filter((x) => x !== m)))} /> {m}
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-foreground"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> {s.saveBenchmark}</label>
        <button type="button" className={primaryButton} disabled={busy || picked.length === 0} onClick={compare}>{busy ? s.running : s.runCompare}</button>
        {comparison && (
          <div className="grid gap-3 lg:grid-cols-3">
            {comparison.map((c) => (
              <div key={c.model} className="rounded-lg border border-border p-3 text-sm">
                <div className="font-semibold text-foreground">{c.model}</div>
                <div className="text-xs text-muted-foreground">{c.passed}/{c.cases} {s.passedQa} · {fmtMs(c.avgLatencyMs)} · {fmtUsd(c.costUsd)}</div>
                {c.results.map((r) => (
                  <details key={r.case} className="mt-2 text-xs">
                    <summary className={r.pass ? 'text-green-500' : 'text-red-500'}>{r.case}: {r.pass ? s.pass : s.fail}</summary>
                    {r.issues.length > 0 && <ul className="mt-1 list-disc pl-4 text-muted-foreground">{r.issues.map((i, n) => <li key={n}>{i}</li>)}</ul>}
                    {r.output != null && <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-secondary p-2 text-[11px] text-foreground">{JSON.stringify(r.output, null, 2)}</pre>}
                  </details>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
