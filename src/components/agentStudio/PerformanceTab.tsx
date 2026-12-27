'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { api, card, fmtMs, fmtUsd, heading } from './flow';

// Performance & Evaluation: what each agent did in the last 30 days by model and target (local or cloud), the QA
// evaluators' pass rates, the benchmark history, and routing suggestions from measured runs. Suggestions are only
// shown: an Admin changes an agent in the Agent Registry, as a new version.

type Perf = {
  agents: { agent_id: string; target: string | null; model: string | null; runs: number; failed: number; p50: number | null; p95: number | null; cost: number; tokens: number }[];
  qa: { node_id: string; workflow: string; checks: number; passed: number; unchanged: number }[];
  benchmarks: { id: number; dataset: string; agent_id: string; model: string; cases: number; passed: number; avg_latency_ms: number | null; cost_usd: number | null; created_at: string }[];
  recommendations: { agentId: string; text: string; basis: string }[];
};

export default function PerformanceTab() {
  const { t } = useLanguage();
  const s = t.agentStudio.performance;
  const [data, setData] = useState<Perf | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Perf>('/api/admin/agent-studio/performance').then(setData).catch((e: Error) => setError(e.message));
  }, []);
  if (!data) return <p className={`text-sm ${error ? 'text-red-500' : 'text-muted-foreground'}`}>{error ?? t.agentStudio.loading}</p>;
  return (
    <div className="space-y-4">
      <div className={card}>
        <h3 className={heading}>{s.recommendations}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{s.recommendationsHint}</p>
        {data.recommendations.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">{s.noRecommendations}</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {data.recommendations.map((r, i) => <li key={i}><b className="text-foreground">{r.agentId}</b>: {r.text} <span className="text-xs text-muted-foreground">({r.basis})</span></li>)}
          </ul>
        )}
      </div>
      <div className={`${card} overflow-x-auto`}>
        <h3 className={heading}>{s.byAgent}</h3>
        {data.agents.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">{s.noRuns}</p> : (
          <table className="mt-2 w-full text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr><th className="text-left font-medium">{s.agent}</th><th className="text-left font-medium">{s.model}</th><th className="text-left font-medium">{s.target}</th><th className="text-right font-medium">{s.runs}</th><th className="text-right font-medium">{s.success}</th><th className="text-right font-medium">p50</th><th className="text-right font-medium">p95</th><th className="text-right font-medium">{s.tokens}</th><th className="text-right font-medium">{s.cost}</th></tr>
            </thead>
            <tbody>
              {data.agents.map((r, i) => (
                <tr key={i} className="border-t border-border">
                  <td className="py-1 text-foreground">{r.agent_id}</td>
                  <td className="text-muted-foreground">{r.model ?? '—'}</td>
                  <td>{r.target ?? '—'}</td>
                  <td className="text-right tabular-nums">{r.runs}</td>
                  <td className="text-right tabular-nums">{r.runs ? `${Math.round(((r.runs - r.failed) / r.runs) * 100)}%` : '—'}</td>
                  <td className="text-right tabular-nums">{fmtMs(r.p50)}</td>
                  <td className="text-right tabular-nums">{fmtMs(r.p95)}</td>
                  <td className="text-right tabular-nums">{r.tokens.toLocaleString()}</td>
                  <td className="text-right tabular-nums">{fmtUsd(r.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className={card}>
          <h3 className={heading}>{s.qa}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{s.qaHint}</p>
          {data.qa.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">{s.noRuns}</p> : (
            <ul className="mt-2 space-y-1 text-sm">
              {data.qa.map((q) => <li key={`${q.workflow}:${q.node_id}`}>{q.workflow} · {q.node_id}: {q.passed}/{q.checks} {s.passed}{q.unchanged ? `, ${q.unchanged} ${s.unchanged}` : ''}</li>)}
            </ul>
          )}
        </div>
        <div className={card}>
          <h3 className={heading}>{s.benchmarks}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{s.benchmarksHint}</p>
          {data.benchmarks.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">{s.noBenchmarks}</p> : (
            <table className="mt-2 w-full text-sm">
              <tbody>
                {data.benchmarks.map((b) => (
                  <tr key={b.id} className="border-t border-border">
                    <td className="py-1 text-muted-foreground">{new Date(b.created_at).toLocaleDateString()}</td>
                    <td className="text-foreground">{b.model}</td>
                    <td className="text-right tabular-nums">{b.passed}/{b.cases}</td>
                    <td className="text-right tabular-nums">{fmtMs(b.avg_latency_ms)}</td>
                    <td className="text-right tabular-nums">{fmtUsd(b.cost_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
