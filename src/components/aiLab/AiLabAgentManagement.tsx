'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import { buttonClass, dangerClass, errorText, formatBytes, formatDuration, labApi, LabApiError, Notice, Panel, primaryClass, StatusDot } from './aiLabUi';

const SECTIONS = ['overview', 'agents', 'queue', 'active', 'history', 'circuitFactory', 'blender', 'evaluations', 'pilot', 'schedules', 'resources', 'memory', 'settings'] as const;
type Section = (typeof SECTIONS)[number];
const GROUPS: { key: 'operate' | 'factory' | 'learn'; sections: Section[] }[] = [
  { key: 'operate', sections: ['overview', 'agents', 'queue', 'active', 'history', 'resources', 'settings'] },
  { key: 'factory', sections: ['circuitFactory', 'blender'] },
  { key: 'learn', sections: ['evaluations', 'pilot', 'schedules', 'memory'] },
];

// Circuit Factory's groups (src/lib/agentPlatform/circuitLoops.ts): the circuit's visuals and performance, and
// broadcast camera coverage, which is a Broadcast Quality agent. Coaching and engineering agents aren't circuit jobs.
// Build Initial Environment and Validate Circuit run on Road Atlanta's bundled Blender reference only, so they aren't offered.
const VISUAL_OBJECTIVES = ['visual', 'vegetation', 'terrain', 'buildings', 'surface', 'pit', 'trackside', 'curbs', 'performance', 'complete'] as const;
type CircuitObjective = (typeof VISUAL_OBJECTIVES)[number] | 'cameras' | 'buildInitial' | 'validate';
const MAX_HISTORY = 6;
const BROADCAST_AGENTS = [
  { key: 'broadcastDirector', agentId: 'broadcast-director', objective: 'Evaluate director camera policy', pipeline: 'broadcast' },
  { key: 'announcer', agentId: 'announcer-evaluation', objective: 'Score commentary against events', pipeline: 'announcer' },
] as const;
const COACHING_AGENTS = [
  { key: 'driverDevelopment', agentId: 'driver-development', objective: 'Synthetic driver hypotheses from measured relative losses', pipeline: 'driver' },
  { key: 'setupEngineer', agentId: 'setup-engineer', objective: 'Evidence-backed setup proposals for Admin review', pipeline: 'setup' },
  { key: 'raceStrategy', agentId: 'race-strategy', objective: 'Score held-out fuel and pit numbers', pipeline: 'strategy' },
] as const;

type Overview = {
  settings: { pauseBackground: boolean; emergencyStop: boolean; overnightProcessing: boolean; maxConcurrentAgents: number; minDiskBytes: number };
  worker: { serverId: string; receivedAt: string; stale: boolean; payload: Record<string, unknown> } | null;
  counts: Record<string, number>;
  agents: { id: string; kind: string; name: string; enabled: boolean; priority: number }[];
  recent: Job[];
  now: string;
};

type Job = {
  id: string;
  agentId: string;
  kind: string;
  status: string;
  objective: string;
  circuit: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  iteration: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

type Agent = {
  id: string;
  kind: string;
  name: string;
  description: string;
  enabled: boolean;
  config: { languageModel: string; visionModel: string; allowedTools: string[]; maxIterations: number; maxRuntimeMs: number; cloudFallback: boolean; requireApproval: boolean; objective: string };
};

type Schedule = { id: number; agentId: string; cron: string; enabled: boolean; lastEnqueuedAt: string | null };
type MemoryNote = { id: string; scope: string; key: string; body: string; confidence: number | null; provenance: string; approved: boolean; createdAt: string };

const SCHEDULE_AGENTS = [
  'resource-probe',
  'broadcast-director',
  'announcer-evaluation',
  'race-strategy',
  'model-evaluation',
  'performance-optimization',
] as const;

export default function AiLabAgentManagement() {
  const { t, number } = useLanguage();
  const a = t.aiLab.agentManagement;
  const ask = useConfirm();
  const [section, setSection] = useState<Section>('overview');
  const [data, setData] = useState<Overview | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [memories, setMemories] = useState<MemoryNote[]>([]);
  const [cronDraft, setCronDraft] = useState('0 7 * * *');
  const [scheduleAgent, setScheduleAgent] = useState<string>('resource-probe');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = useCallback((e: unknown) => setError(errorText(e, t.aiLab.errors, t.aiLab.common.failed)), [t]);

  const loadOverview = useCallback(async () => {
    try {
      setData(await labApi<Overview>('/api/admin/agent-platform'));
      setError(null);
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  useEffect(() => {
    const fromHash = () => {
      const [tab, sub] = window.location.hash.replace(/^#/, '').split(':');
      if (tab === 'agentManagement' && (SECTIONS as readonly string[]).includes(sub)) setSection(sub as Section);
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    return () => window.removeEventListener('hashchange', fromHash);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load plus a 5s poll while the tab is visible
    void loadOverview();
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void loadOverview();
    }, 5000);
    return () => clearInterval(id);
  }, [loadOverview]);

  useEffect(() => {
    if (section !== 'agents') return;
    labApi<{ agents: Agent[] }>('/api/admin/agent-platform/agents')
      .then((r) => setAgents(r.agents))
      .catch(fail);
  }, [section, fail]);

  useEffect(() => {
    const status = section === 'queue' ? 'queued' : section === 'active' ? 'active' : section === 'history' ? 'history' : null;
    if (section === 'evaluations') {
      labApi<{ jobs: Job[] }>('/api/admin/agent-platform/jobs')
        .then((r) =>
          setJobs(
            r.jobs.filter(
              (j) =>
                j.kind === 'broadcastDirector' ||
                j.kind === 'announcerEvaluation' ||
                j.kind === 'raceStrategy' ||
                j.kind === 'modelEvaluation' ||
                j.kind === 'performanceOptimization'
            )
          )
        )
        .catch(fail);
      return;
    }
    if (section === 'pilot') {
      labApi<{ jobs: Job[] }>('/api/admin/agent-platform/jobs')
        .then((r) => setJobs(r.jobs.filter((j) => j.kind === 'driverDevelopment' || j.kind === 'setupEngineer')))
        .catch(fail);
      return;
    }
    if (section === 'schedules') {
      labApi<{ schedules: Schedule[] }>('/api/admin/agent-platform/schedules')
        .then((r) => setSchedules(r.schedules))
        .catch(fail);
      return;
    }
    if (section === 'memory') {
      labApi<{ memories: MemoryNote[] }>('/api/admin/agent-platform/memories')
        .then((r) => setMemories(r.memories))
        .catch(fail);
      return;
    }
    if (!status) return;
    labApi<{ jobs: Job[] }>(`/api/admin/agent-platform/jobs?status=${status}`)
      .then((r) => setJobs(r.jobs))
      .catch(fail);
  }, [section, data?.now, fail]);

  const go = (next: Section) => {
    setSection(next);
    window.history.replaceState(null, '', `#agentManagement:${next}`);
  };

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      await loadOverview();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const payload = data?.worker?.payload ?? {};
  const blender = asRecord(payload.blender);
  const ollama = asRecord(payload.ollama);
  const vision = asRecord(payload.vision);
  const workerOnline = Boolean(data?.worker) && !data?.worker?.stale;

  return (
    <div className="flex flex-col lg:flex-row gap-6">
      <nav aria-label={a.title} className="lg:w-56 shrink-0">
        <div className="lg:sticky lg:top-4 space-y-4">
          <div>
            <h2 className="text-lg font-bold text-foreground">{a.title}</h2>
            <p className="text-xs text-muted-foreground">{a.intro}</p>
          </div>
          {GROUPS.map((g) => (
            <div key={g.key}>
              <div className="text-[11px] uppercase tracking-wide font-semibold text-muted-foreground mb-1">{a.groups[g.key]}</div>
              <ul className="flex lg:flex-col flex-wrap gap-1">
                {g.sections.map((s) => (
                  <li key={s}>
                    <button
                      type="button"
                      aria-current={section === s ? 'page' : undefined}
                      className={`w-full text-left px-3 py-1.5 rounded-lg text-sm transition-colors ${section === s ? 'bg-primary/15 text-foreground font-semibold' : 'text-muted-foreground hover:text-foreground hover:bg-card'}`}
                      onClick={() => go(s)}
                    >
                      {a.sections[s]}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </nav>

      <div className="flex-1 min-w-0 space-y-4">
        {error && <Notice tone="error">{error}</Notice>}

        {section === 'overview' && (
          <Panel title={a.overview.title} intro={a.overview.intro}>
            {!data ? (
              <p className="text-sm text-muted-foreground">{t.aiLab.common.loading}</p>
            ) : (
              <>
                <div className="grid sm:grid-cols-2 gap-3">
                  <StatusCard
                    name={a.overview.worker}
                    ok={workerOnline}
                    detail={data.worker ? `${data.worker.serverId} · ${new Date(data.worker.receivedAt).toLocaleString()}` : a.overview.workerDown}
                    down={a.overview.workerDown}
                  />
                  <StatusCard name={a.overview.ollama} ok={Boolean(ollama.available)} detail={list(ollama.models)} down={a.overview.ollamaDown} />
                  <StatusCard name={a.overview.vision} ok={Boolean(vision.available)} detail={String(vision.model ?? '')} down={a.overview.visionDown} />
                  <StatusCard name={a.overview.blender} ok={Boolean(blender.available)} detail={String(blender.version ?? blender.bin ?? '')} down={a.overview.blenderDown} />
                </div>
                <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
                  <Metric label={a.overview.queued} value={data.counts.queued ?? 0} />
                  <Metric label={a.overview.running} value={(data.counts.claimed ?? 0) + (data.counts.running ?? 0)} />
                  <Metric label={a.overview.paused} value={data.counts.paused ?? 0} />
                  <Metric label={a.overview.awaiting} value={data.counts.awaiting_approval ?? 0} />
                  <Metric label={a.overview.completed} value={data.counts.completed ?? 0} />
                  <Metric label={a.overview.failed} value={data.counts.failed ?? 0} />
                  <Metric
                    label={a.overview.cpu}
                    value={
                      formatBytes(num(payload.freeMemoryBytes), number) && formatBytes(num(payload.totalMemoryBytes), number)
                        ? `${formatBytes(num(payload.freeMemoryBytes), number)} / ${formatBytes(num(payload.totalMemoryBytes), number)}`
                        : t.aiLab.common.notMeasured
                    }
                  />
                  <Metric label={a.overview.disk} value={formatBytes(num(payload.freeDiskBytes), number) ?? t.aiLab.common.notMeasured} />
                </dl>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={primaryClass} disabled={busy} onClick={() => act(() => enqueue('resource-probe', 'Probe local environment'))}>
                    {a.overview.start}
                  </button>
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        if (data.settings.pauseBackground) {
                          await labApi('/api/admin/agent-platform/settings', { method: 'PUT', body: { settings: { ...data.settings, pauseBackground: false } } });
                          return;
                        }
                        if (!(await ask.confirm({ message: a.overview.confirmPause, tone: 'primary' }))) return;
                        await labApi('/api/admin/agent-platform/settings', { method: 'PUT', body: { settings: { ...data.settings, pauseBackground: true } } });
                      })
                    }
                  >
                    {data.settings.pauseBackground ? a.overview.resumeAll : a.overview.pauseAll}
                  </button>
                  <button
                    type="button"
                    className={dangerClass}
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        if (data.settings.emergencyStop) {
                          await labApi('/api/admin/agent-platform/settings', { method: 'PUT', body: { settings: { ...data.settings, emergencyStop: false } } });
                          return;
                        }
                        if (!(await ask.confirm({ message: a.overview.confirmEmergency, action: 'confirm' }))) return;
                        await labApi('/api/admin/agent-platform/settings', { method: 'PUT', body: { settings: { ...data.settings, emergencyStop: true } } });
                      })
                    }
                  >
                    {data.settings.emergencyStop ? a.overview.clearStop : a.overview.emergency}
                  </button>
                </div>
              </>
            )}
          </Panel>
        )}

        {section === 'agents' && (
          <Panel title={a.agents.title}>
            <ul className="space-y-3">
              {agents.map((agent) => (
                <li key={agent.id} className="rounded-lg border border-border p-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold text-foreground">{agent.name}</h3>
                    <span className="text-xs text-muted-foreground">{agent.enabled ? a.agents.enabled : a.agents.disabled}</span>
                    <button type="button" className={primaryClass} disabled={busy || !agent.enabled} onClick={() => act(() => enqueue(agent.id, agent.config.objective || agent.description))}>
                      {a.agents.runNow}
                    </button>
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => act(async () => {
                        const { agent: updated } = await labApi<{ agent: Agent }>(`/api/admin/agent-platform/agents/${agent.id}`, {
                          method: 'PUT', body: { enabled: !agent.enabled },
                        });
                        setAgents(rows => rows.map(row => row.id === updated.id ? updated : row));
                      })}
                    >
                      {agent.enabled ? a.agents.disable : a.agents.enable}
                    </button>
                  </div>
                  <p className="text-sm text-muted-foreground">{agent.description}</p>
                  <p className="text-xs text-muted-foreground">
                    {a.agents.model}: {agent.config.languageModel} · {a.agents.vision}: {agent.config.visionModel} · {a.agents.tools}: {agent.config.allowedTools.join(', ')}
                  </p>
                </li>
              ))}
            </ul>
          </Panel>
        )}

        {(section === 'queue' || section === 'active' || section === 'history') && (
          <Panel title={a.sections[section]}>
            <JobList jobs={jobs} busy={busy} onAct={act} />
          </Panel>
        )}

        {section === 'circuitFactory' && <CircuitFactory busy={busy} act={act} enqueue={enqueue} tick={data?.now ?? null} />}

        {section === 'blender' && (
          <Panel title={a.blender.title} intro={a.blender.intro}>
            <dl className="grid sm:grid-cols-2 gap-3 text-sm">
              <Metric label={a.blender.version} value={String(blender.version || t.aiLab.common.notMeasured)} />
              <Metric label={a.blender.bin} value={String(blender.bin || t.aiLab.common.notMeasured)} />
              <Metric label={a.blender.python} value={String(blender.python || t.aiLab.common.notMeasured)} />
              <Metric label={a.blender.engines} value={list(blender.engines) || t.aiLab.common.notMeasured} />
              <Metric
                label={a.blender.devices}
                value={
                  Array.isArray(blender.devices)
                    ? blender.devices
                        .map((d) => (d && typeof d === 'object' && 'name' in d ? String((d as { name: string }).name) : ''))
                        .filter(Boolean)
                        .join(', ') || t.aiLab.common.notMeasured
                    : t.aiLab.common.notMeasured
                }
              />
              <Metric label={a.blender.metal} value={blender.metal === true ? t.aiLab.common.yes : blender.metal === false ? t.aiLab.common.no : t.aiLab.common.notMeasured} />
              <Metric
                label={a.blender.currentJob}
                value={
                  payload.blenderBusy
                    ? String(asRecord(payload.blenderCurrent).script || payload.blenderCurrent || 'running')
                    : a.blender.idle
                }
              />
              <Metric
                label={a.blender.lastJob}
                value={
                  asRecord(payload.lastBlender).job
                    ? String(asRecord(payload.lastBlender).ok === false ? asRecord(payload.lastBlender).error : asRecord(payload.lastBlender).job)
                    : a.blender.none
                }
              />
              <Metric
                label={a.blender.duration}
                value={
                  typeof asRecord(payload.lastBlender).durationMs === 'number'
                    ? formatDuration(Math.round(Number(asRecord(payload.lastBlender).durationMs) / 1000))
                    : t.aiLab.common.notMeasured
                }
              />
              <Metric label={a.blender.output} value={String(asRecord(payload.lastBlender).job || t.aiLab.common.notMeasured)} />
            </dl>
            {asRecord(asRecord(payload.lastBlender).qa).issues !== undefined && (
              <pre className="text-xs overflow-auto bg-card rounded-lg p-2 max-h-48">{JSON.stringify(asRecord(payload.lastBlender).qa, null, 2)}</pre>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primaryClass} disabled={busy} onClick={() => act(() => enqueue('resource-probe', 'Test Connection'))}>
                {a.blender.testConnection}
              </button>
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => act(() => enqueue('circuit-supervisor', 'Test Render', undefined, { script: 'test_render.py' }))}
              >
                {a.blender.testRender}
              </button>
              <button
                type="button"
                className={dangerClass}
                disabled={busy || !data?.recent.some((j) => j.status === 'running' || j.status === 'claimed')}
                onClick={() =>
                  act(async () => {
                    const running = data?.recent.find((j) => j.status === 'running' || j.status === 'claimed');
                    if (!running) return;
                    if (!(await ask.confirm({ message: a.jobs.confirmCancel }))) return;
                    await labApi(`/api/admin/agent-platform/jobs/${running.id}`, { body: { action: 'cancel' } });
                  })
                }
              >
                {a.blender.cancelRender}
              </button>
            </div>
          </Panel>
        )}

        {section === 'evaluations' && (
          <Panel title={a.evaluations.title} intro={a.evaluations.intro}>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={primaryClass}
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    if (!(await ask.confirm({ message: a.evaluations.confirmDirector, tone: 'primary' }))) return;
                    await labApi('/api/admin/agent-platform/agents/broadcast-director', { method: 'PUT', body: { enabled: true } });
                    await enqueue('broadcast-director', 'Evaluate director camera policy', undefined, { pipeline: 'broadcast' });
                  })
                }
              >
                {a.evaluations.runDirector}
              </button>
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    if (!(await ask.confirm({ message: a.evaluations.confirmAnnouncer, tone: 'primary' }))) return;
                    await labApi('/api/admin/agent-platform/agents/announcer-evaluation', { method: 'PUT', body: { enabled: true } });
                    await enqueue('announcer-evaluation', 'Score commentary against events', undefined, { pipeline: 'announcer' });
                  })
                }
              >
                {a.evaluations.runAnnouncer}
              </button>
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    if (!(await ask.confirm({ message: a.evaluations.confirmStrategy, tone: 'primary' }))) return;
                    await labApi('/api/admin/agent-platform/agents/race-strategy', { method: 'PUT', body: { enabled: true } });
                    await enqueue('race-strategy', 'Score held-out fuel and pit numbers', undefined, { pipeline: 'strategy' });
                  })
                }
              >
                {a.evaluations.runStrategy}
              </button>
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    if (!(await ask.confirm({ message: a.evaluations.confirmModel, tone: 'primary' }))) return;
                    await labApi('/api/admin/agent-platform/agents/model-evaluation', { method: 'PUT', body: { enabled: true } });
                    await enqueue('model-evaluation', 'Score held-out candidate answers', undefined, { pipeline: 'model' });
                  })
                }
              >
                {a.evaluations.runModel}
              </button>
            </div>
            {!jobs.length ? (
              <p className="text-sm text-muted-foreground">{a.evaluations.empty}</p>
            ) : (
              <ul className="space-y-3">
                {jobs.map((job) => {
                  const findings = job.result && typeof job.result.findings === 'object' && job.result.findings ? (job.result.findings as Record<string, unknown>) : {};
                  const director = findings.director && typeof findings.director === 'object' ? (findings.director as { score?: number }) : null;
                  const announcer = findings.announcer && typeof findings.announcer === 'object' ? (findings.announcer as { metrics?: { scores?: { overall?: number } } }) : null;
                  const strategy = findings.strategy && typeof findings.strategy === 'object' ? (findings.strategy as { score?: number }) : null;
                  const models = findings.models && typeof findings.models === 'object' ? (findings.models as { score?: number }) : null;
                  const score =
                    typeof director?.score === 'number'
                      ? director.score
                      : announcer?.metrics?.scores?.overall ??
                        (typeof strategy?.score === 'number' ? strategy.score : typeof models?.score === 'number' ? models.score : undefined);
                  const label =
                    job.kind === 'broadcastDirector'
                      ? a.evaluations.directorScore
                      : job.kind === 'announcerEvaluation'
                        ? a.evaluations.announcerScore
                        : job.kind === 'raceStrategy'
                          ? a.evaluations.strategyScore
                          : a.evaluations.modelScore;
                  return (
                    <li key={job.id} className="rounded-lg border border-border p-3 space-y-1 text-sm">
                      <div className="flex flex-wrap gap-2 items-center">
                        <span className="font-semibold text-foreground">{label}</span>
                        <span className="text-muted-foreground">{job.status}</span>
                        {typeof score === 'number' && <span className="font-semibold">{score}/100</span>}
                      </div>
                      <p>{job.objective}</p>
                      {(director || announcer || strategy || models) && <p className="text-xs text-muted-foreground">{a.evaluations.unchanged}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        )}
        {section === 'pilot' && (
          <Panel title={a.pilot.title} intro={a.pilot.intro}>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={primaryClass}
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    if (!(await ask.confirm({ message: a.pilot.confirmDriver, tone: 'primary' }))) return;
                    await labApi('/api/admin/agent-platform/agents/driver-development', { method: 'PUT', body: { enabled: true } });
                    await enqueue('driver-development', 'Synthetic driver hypotheses from measured relative losses', undefined, { pipeline: 'driver' });
                  })
                }
              >
                {a.pilot.runDriver}
              </button>
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    if (!(await ask.confirm({ message: a.pilot.confirmSetup, tone: 'primary' }))) return;
                    await labApi('/api/admin/agent-platform/agents/setup-engineer', { method: 'PUT', body: { enabled: true } });
                    await enqueue('setup-engineer', 'Evidence-backed setup proposals for Admin review', undefined, { pipeline: 'setup' });
                  })
                }
              >
                {a.pilot.runSetup}
              </button>
            </div>
            {!jobs.length ? (
              <p className="text-sm text-muted-foreground">{a.pilot.empty}</p>
            ) : (
              <ul className="space-y-3">
                {jobs.map((job) => {
                  const findings = job.result && typeof job.result.findings === 'object' && job.result.findings ? (job.result.findings as Record<string, unknown>) : {};
                  const driver = findings.driver && typeof findings.driver === 'object' ? (findings.driver as { hypotheses?: unknown[] }) : null;
                  const setup = findings.setup && typeof findings.setup === 'object' ? (findings.setup as { kept?: unknown[] }) : null;
                  const count = Array.isArray(driver?.hypotheses) ? driver.hypotheses.length : Array.isArray(setup?.kept) ? setup.kept.length : null;
                  return (
                    <li key={job.id} className="rounded-lg border border-border p-3 space-y-1 text-sm">
                      <div className="flex flex-wrap gap-2 items-center">
                        <span className="font-semibold text-foreground">{job.kind === 'driverDevelopment' ? a.pilot.driverScore : a.pilot.setupScore}</span>
                        <span className="text-muted-foreground">{job.status}</span>
                        {typeof count === 'number' && <span className="font-semibold">{count}</span>}
                      </div>
                      <p>{job.objective}</p>
                      {(driver || setup) && <p className="text-xs text-muted-foreground">{a.pilot.unchanged}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        )}
        {section === 'schedules' && (
          <Panel title={a.schedules.title} intro={a.schedules.intro}>
            <form
              className="flex flex-wrap gap-2 items-end"
              onSubmit={(e) => {
                e.preventDefault();
                void act(async () => {
                  try {
                    await labApi('/api/admin/agent-platform/schedules', { method: 'POST', body: { agentId: scheduleAgent, cron: cronDraft, enabled: false } });
                    const r = await labApi<{ schedules: Schedule[] }>('/api/admin/agent-platform/schedules');
                    setSchedules(r.schedules);
                  } catch (err) {
                    if (err instanceof LabApiError && err.code === 'notSchedulable') throw new Error(a.schedules.notSchedulable);
                    if (err instanceof LabApiError && err.code === 'cron') throw new Error(a.schedules.cronInvalid);
                    throw err;
                  }
                });
              }}
            >
              <label className="text-sm">
                <span className="block text-muted-foreground">{a.schedules.agent}</span>
                <select className="rounded-md border border-border bg-background px-2 py-1" value={scheduleAgent} onChange={(e) => setScheduleAgent(e.target.value)}>
                  {SCHEDULE_AGENTS.map((id) => (
                    <option key={id} value={id}>
                      {data?.agents.find((agent) => agent.id === id)?.name ?? id}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm grow">
                <span className="block text-muted-foreground">{a.schedules.cron}</span>
                <input className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono" value={cronDraft} onChange={(e) => setCronDraft(e.target.value)} />
              </label>
              <button type="submit" className={primaryClass} disabled={busy}>
                {a.schedules.add}
              </button>
            </form>
            <p className="text-xs text-muted-foreground">{a.schedules.cronHint}</p>
            {!schedules.length ? (
              <p className="text-sm text-muted-foreground">{a.schedules.empty}</p>
            ) : (
              <ul className="space-y-3">
                {schedules.map((row) => (
                  <li key={row.id} className="rounded-lg border border-border p-3 space-y-1 text-sm">
                    <div className="flex flex-wrap gap-2 items-center">
                      <span className="font-semibold text-foreground">{row.agentId}</span>
                      <span className="font-mono text-muted-foreground">{row.cron}</span>
                      <label className="ml-auto flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={row.enabled}
                          disabled={busy}
                          onChange={() =>
                            act(async () => {
                              await labApi(`/api/admin/agent-platform/schedules/${row.id}`, { method: 'PUT', body: { enabled: !row.enabled } });
                              const r = await labApi<{ schedules: Schedule[] }>('/api/admin/agent-platform/schedules');
                              setSchedules(r.schedules);
                            })
                          }
                        />
                        {a.schedules.enable}
                      </label>
                      <button
                        type="button"
                        className={dangerClass}
                        disabled={busy}
                        onClick={() =>
                          act(async () => {
                            if (!(await ask.confirm({ message: a.schedules.confirmDelete }))) return;
                            await labApi(`/api/admin/agent-platform/schedules/${row.id}`, { method: 'DELETE' });
                            setSchedules((list) => list.filter((item) => item.id !== row.id));
                          })
                        }
                      >
                        {a.jobs.cancel}
                      </button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {a.schedules.last}: {row.lastEnqueuedAt ? new Date(row.lastEnqueuedAt).toLocaleString() : a.schedules.never}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}
        {section === 'resources' && (
          <Panel title={a.resources.title} intro={a.resources.intro}>
            <p className="text-sm text-muted-foreground">{a.resources.exclusive}</p>
          </Panel>
        )}
        {section === 'memory' && (
          <Panel title={a.memory.title} intro={a.memory.intro}>
            {!memories.length ? (
              <p className="text-sm text-muted-foreground">{a.memory.empty}</p>
            ) : (
              <ul className="space-y-3">
                {memories.map((note) => (
                  <li key={note.id} className="rounded-lg border border-border p-3 space-y-1 text-sm">
                    <div className="flex flex-wrap gap-2 items-center">
                      <span className="font-semibold text-foreground">{note.key}</span>
                      <span className="text-muted-foreground">{note.scope}</span>
                      <span className="text-xs">{note.approved ? a.memory.approved : a.memory.unapproved}</span>
                    </div>
                    <p>{note.body}</p>
                    <p className="text-xs text-muted-foreground">{note.provenance}</p>
                    {!note.approved && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={primaryClass}
                          disabled={busy}
                          onClick={() =>
                            act(async () => {
                              if (!(await ask.confirm({ message: a.memory.confirmApprove, tone: 'primary' }))) return;
                              await labApi(`/api/admin/agent-platform/memories/${note.id}`, { body: { action: 'approve' } });
                              const r = await labApi<{ memories: MemoryNote[] }>('/api/admin/agent-platform/memories');
                              setMemories(r.memories);
                            })
                          }
                        >
                          {a.memory.approve}
                        </button>
                        <button
                          type="button"
                          className={dangerClass}
                          disabled={busy}
                          onClick={() =>
                            act(async () => {
                              if (!(await ask.confirm({ message: a.memory.confirmReject }))) return;
                              await labApi(`/api/admin/agent-platform/memories/${note.id}`, { body: { action: 'reject' } });
                              setMemories((list) => list.filter((item) => item.id !== note.id));
                            })
                          }
                        >
                          {a.memory.reject}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}
        {section === 'settings' && data && (
          <Panel title={a.settings.title}>
            <p className="text-sm">
              {a.settings.pauseBackground}: {data.settings.pauseBackground ? t.aiLab.common.yes : t.aiLab.common.no}
            </p>
            <p className="text-sm">
              {a.settings.emergencyStop}: {data.settings.emergencyStop ? t.aiLab.common.yes : t.aiLab.common.no}
            </p>
            <p className="text-sm">
              {a.settings.overnight}: {data.settings.overnightProcessing ? t.aiLab.common.yes : t.aiLab.common.no}
            </p>
            <p className="text-sm">
              {a.settings.maxConcurrent}: {data.settings.maxConcurrentAgents}
            </p>
          </Panel>
        )}
      </div>
    </div>
  );

  async function enqueue(agentId: string, objective: string, circuit?: string, payload?: Record<string, unknown>) {
    try {
      await labApi('/api/admin/agent-platform/jobs', { method: 'POST', body: { agentId, objective, circuit, payload } });
    } catch (e) {
      if (e instanceof LabApiError && e.code === 'duplicate') throw new Error(a.jobs.duplicate);
      if (e instanceof LabApiError && e.code === 'disabled') throw new Error(a.jobs.disabled);
      if (e instanceof LabApiError && e.code === 'notPilot') throw new Error(a.jobs.notPilot);
      if (e instanceof LabApiError && e.code === 'unverified') throw new Error(a.jobs.unverified);
      if (e instanceof LabApiError && e.code === 'memoryConsent') throw new Error(a.jobs.memoryConsent);
      if (e instanceof LabApiError && e.code === 'crossUser') throw new Error(a.jobs.crossUser);
      throw e;
    }
  }
}

type FactoryCircuit = { id: string; name: string; category: string };
type GroupStats = {
  loops: number;
  earlierRuns: number;
  lastRunAt: string | null;
  jobs: { applied: number; awaiting: number; inProgress: number; failed: number; rejected: number; canceled: number };
};
type LoopStats = {
  groups: { circuit: GroupStats; broadcast: GroupStats };
  recent: {
    id: string;
    group: 'circuit' | 'broadcast';
    at: string;
    objectives: string[];
    statuses: Record<string, string>;
    publish: { status: string; note: string | null; revision: number | null } | null;
  }[];
};
type LoopResult = { loops: { circuit: string; loopId: string | null; queued: { objective: string }[]; refused: { objective: string; reason: string }[] }[] };
type Enqueue = (agentId: string, objective: string, circuit?: string, payload?: Record<string, unknown>) => Promise<void>;

function CircuitFactory({ busy, act, enqueue, tick }: { busy: boolean; act: (fn: () => Promise<void>) => Promise<void>; enqueue: Enqueue; tick: string | null }) {
  const { t, number } = useLanguage();
  const a = t.aiLab.agentManagement;
  const c = a.circuit;
  const [type, setType] = useState('Road Course');
  const [categories, setCategories] = useState<string[]>([]);
  const [circuits, setCircuits] = useState<FactoryCircuit[] | null>(null);
  // The circuits picked: each gets its own improvement loop
  const [picked, setPicked] = useState<string[]>([]);
  const [stats, setStats] = useState<Record<string, LoopStats>>({});
  const [visual, setVisual] = useState<Set<CircuitObjective>>(new Set());
  const [broadcast, setBroadcast] = useState<Set<string>>(new Set());
  const [coaching, setCoaching] = useState<Set<string>>(new Set());
  // The automatic reviewer approves or rejects each step, so a loop runs through (src/lib/agentPlatform/loopReview.ts)
  const [autoReview, setAutoReview] = useState(true);
  // Once a loop has finished, the Circuit Publisher validates and publishes the circuit's draft (loopPublish.ts)
  const [publish, setPublish] = useState(false);
  const [message, setMessage] = useState<{ tone: 'info' | 'warn' | 'error'; text: string } | null>(null);

  // Only the picked Track Type's circuits are loaded
  useEffect(() => {
    let live = true;
    labApi<{ categories: string[]; circuits: FactoryCircuit[] }>(`/api/admin/agent-platform/circuits?type=${encodeURIComponent(type)}`)
      .then((r) => {
        if (!live) return;
        setCategories(r.categories);
        setCircuits(r.circuits);
        setPicked((current) => current.filter((id) => r.circuits.some((x) => x.id === id)));
      })
      .catch((e) => live && setMessage({ tone: 'error', text: errorText(e, t.aiLab.errors, t.aiLab.common.failed) }));
    return () => {
      live = false;
    };
  }, [type, t]);

  // The picked circuits' loops (the first few), refreshed with the page's 5 s poll
  const historyIds = picked.slice(0, MAX_HISTORY).join(',');
  useEffect(() => {
    if (!historyIds) return;
    let live = true;
    Promise.all(
      historyIds.split(',').map((id) =>
        labApi<LoopStats>(`/api/admin/agent-platform/circuits?id=${encodeURIComponent(id)}`)
          .then((r) => [id, r] as const)
          .catch(() => null)
      )
    ).then((rows) => {
      if (!live) return;
      setStats((previous) => {
        const next = { ...previous };
        for (const row of rows) if (row) next[row[0]] = row[1];
        return next;
      });
    });
    return () => {
      live = false;
    };
  }, [historyIds, tick]);

  const selected = picked.map((id) => circuits?.find((x) => x.id === id)).filter((x): x is FactoryCircuit => !!x);
  const circuitName = (id: string) => circuits?.find((x) => x.id === id)?.name ?? id;
  const labels = Object.fromEntries([...VISUAL_OBJECTIVES, 'cameras' as const].map((key) => [key, a.objectives[key]]));
  const reason = (code: string) => c.reasons[code] ?? code;
  const toggle = <T,>(set: Set<T>, value: T, change: (next: Set<T>) => void) => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    change(next);
  };

  const startLoop = async (group: 'circuit' | 'broadcast', objectives: CircuitObjective[]) => {
    const r = await labApi<LoopResult>('/api/admin/agent-platform/circuits', {
      method: 'POST',
      body: { circuits: picked, group, objectives, labels, autoReview, publish: group === 'circuit' && publish },
    });
    const many = r.loops.length > 1;
    return {
      queued: r.loops.reduce((sum, loop) => sum + loop.queued.length, 0),
      refused: r.loops.flatMap((loop) =>
        loop.refused.map((x) => `${many ? `${circuitName(loop.circuit)}: ` : ''}${a.objectives[x.objective as CircuitObjective] ?? x.objective} (${reason(x.reason)})`)
      ),
    };
  };

  const report = (queued: number, refused: string[]) => {
    const parts = [];
    if (queued) parts.push(c.queued.replace('{n}', String(queued)));
    if (refused.length) parts.push(c.refused.replace('{list}', refused.join('; ')));
    setMessage({ tone: refused.length ? (queued ? 'warn' : 'error') : 'info', text: parts.join(' ') });
  };

  const runVisual = () =>
    act(async () => {
      if (!visual.size) return setMessage({ tone: 'warn', text: c.noneChecked });
      const r = await startLoop('circuit', VISUAL_OBJECTIVES.filter((o) => visual.has(o)));
      report(r.queued, r.refused);
    });

  const runAgents = (agents: readonly { key: string; agentId: string; objective: string; pipeline: string }[], checked: Set<string>, withCameras: boolean) =>
    act(async () => {
      if (!checked.size) return setMessage({ tone: 'warn', text: c.noneChecked });
      let queued = 0;
      const refused: string[] = [];
      if (withCameras && checked.has('cameras') && picked.length) {
        const r = await startLoop('broadcast', ['cameras']);
        queued += r.queued;
        refused.push(...r.refused);
      }
      for (const agent of agents) {
        if (!checked.has(agent.key)) continue;
        try {
          await enqueue(agent.agentId, agent.objective, undefined, { pipeline: agent.pipeline });
          queued++;
        } catch (e) {
          refused.push(`${c.agents[agent.key as keyof typeof c.agents]} (${e instanceof Error ? e.message : t.aiLab.common.failed})`);
        }
      }
      report(queued, refused);
    });

  const checkbox = (checked: boolean, onChange: () => void, label: string, disabled = false, note?: string) => (
    <label key={label} className={`flex items-center gap-2 text-sm ${disabled ? 'opacity-50' : ''}`}>
      <input type="checkbox" checked={checked && !disabled} disabled={disabled} onChange={onChange} />
      <span>{label}</span>
      {note && <span className="text-xs text-muted-foreground">({note})</span>}
    </label>
  );

  return (
    <div className="space-y-4">
      <Panel title={c.title} intro={c.intro}>
        <fieldset>
          <legend className="text-sm text-muted-foreground mb-2">{c.trackType}</legend>
          <div className="flex flex-wrap gap-4 text-sm">
            {(categories.length ? categories : [type]).map((category) => (
              <label key={category} className="flex items-center gap-2">
                <input type="radio" name="circuit-factory-type" checked={type === category} onChange={() => setType(category)} />
                {category}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="block text-sm">
          <span className="text-muted-foreground">{c.track}</span>
          <CircuitMultiSelect circuits={circuits} picked={picked} onChange={setPicked} />
        </div>

        {selected.map((circuit, index) => {
          if (index >= MAX_HISTORY) return null;
          const shownStats = stats[circuit.id];
          return (
            <details key={circuit.id} open={selected.length === 1} className="rounded-lg border border-border p-3 space-y-2 text-sm">
              <summary className="cursor-pointer font-semibold text-foreground">{c.historyTitle}: {circuit.name}</summary>
              {!shownStats ? (
                <p className="text-muted-foreground">{c.loading}</p>
              ) : shownStats.groups.circuit.loops + shownStats.groups.circuit.earlierRuns + shownStats.groups.broadcast.loops + shownStats.groups.broadcast.earlierRuns === 0 ? (
                <p className="text-muted-foreground">{c.neverRun}</p>
              ) : (
                <>
                  {(['circuit', 'broadcast'] as const).map((group) => {
                    const g = shownStats.groups[group];
                    return (
                      <div key={group} className="space-y-1">
                        <p>
                          <span className="text-muted-foreground">{group === 'circuit' ? c.loopsRun : c.cameraLoopsRun}: </span>
                          <span className="font-semibold text-foreground">{number(g.loops)}</span>
                          {g.earlierRuns > 0 && <span className="text-xs text-muted-foreground"> {c.earlierRuns.replace('{n}', number(g.earlierRuns))}</span>}
                          {g.lastRunAt && (
                            <span className="text-xs text-muted-foreground">
                              {' '}
                              · {c.lastRun}: {new Date(g.lastRunAt).toLocaleString()}
                            </span>
                          )}
                        </p>
                        {(g.loops > 0 || g.earlierRuns > 0) && (
                          <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                            <Metric label={c.applied} value={number(g.jobs.applied)} />
                            <Metric label={c.awaiting} value={number(g.jobs.awaiting)} />
                            <Metric label={c.inProgress} value={number(g.jobs.inProgress)} />
                            <Metric label={c.failed} value={number(g.jobs.failed)} />
                            <Metric label={c.rejected} value={number(g.jobs.rejected)} />
                            <Metric label={c.canceled} value={number(g.jobs.canceled)} />
                          </dl>
                        )}
                      </div>
                    );
                  })}
                  {shownStats.recent.length > 0 && (
                    <details>
                      <summary className="cursor-pointer text-muted-foreground">{c.recentLoops}</summary>
                      <ul className="mt-2 space-y-1 text-xs">
                        {shownStats.recent.map((loop) => (
                          <li key={loop.id}>
                            {new Date(loop.at).toLocaleString()} ·{' '}
                            {loop.objectives.map((o) => `${a.objectives[o as CircuitObjective] ?? o} (${loop.statuses[o] ?? '—'})`).join(', ')}
                            {loop.publish && (
                              <span className="block text-muted-foreground">
                                {c.publishStatus}: {c.publishStatuses[loop.publish.status] ?? loop.publish.status}
                                {loop.publish.note ? ` · ${loop.publish.note}` : ''}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </>
              )}
            </details>
          );
        })}
        {selected.length > MAX_HISTORY && <p className="text-xs text-muted-foreground">{c.moreHistory.replace('{n}', String(selected.length - MAX_HISTORY))}</p>}
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
      </Panel>

      <Panel title={c.visualGroup} intro={c.visualIntro}>
        <div className="grid sm:grid-cols-2 gap-2">
          {VISUAL_OBJECTIVES.map((key) => checkbox(visual.has(key), () => toggle(visual, key, setVisual), a.objectives[key]))}
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={autoReview} onChange={() => setAutoReview((v) => !v)} />
          <span>
            {c.autoReview}
            <span className="block text-xs text-muted-foreground">{c.autoReviewHint}</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={publish} onChange={() => setPublish((v) => !v)} />
          <span>
            {c.publish}
            <span className="block text-xs text-muted-foreground">{c.publishHint}</span>
          </span>
        </label>
        <button type="button" className={primaryClass} disabled={busy || !picked.length} onClick={runVisual}>
          {picked.length > 1 ? c.startLoops.replace('{n}', String(picked.length)) : c.startLoop}
        </button>
        <p className="text-xs text-muted-foreground">{publish ? c.publishNote : autoReview ? c.autoDraftNote : c.draftNote}</p>
        <a className="text-sm text-powder-500 underline" href="/admin/track-studio">
          {c.previewLive}
        </a>
      </Panel>

      <Panel title={c.broadcastGroup} intro={c.broadcastIntro}>
        <div className="grid sm:grid-cols-2 gap-2">
          {checkbox(broadcast.has('cameras'), () => toggle(broadcast, 'cameras', setBroadcast), a.objectives.cameras, !picked.length, selected.length ? selected.map((x) => x.name).join(', ') : undefined)}
          {BROADCAST_AGENTS.map((agent) => checkbox(broadcast.has(agent.key), () => toggle(broadcast, agent.key, setBroadcast), c.agents[agent.key]))}
        </div>
        <button type="button" className={primaryClass} disabled={busy} onClick={() => runAgents(BROADCAST_AGENTS, broadcast, true)}>
          {c.startBroadcast}
        </button>
      </Panel>

      <Panel title={c.coachingGroup} intro={c.coachingIntro}>
        <div className="grid sm:grid-cols-2 gap-2">
          {COACHING_AGENTS.map((agent) => checkbox(coaching.has(agent.key), () => toggle(coaching, agent.key, setCoaching), c.agents[agent.key]))}
        </div>
        <button type="button" className={primaryClass} disabled={busy} onClick={() => runAgents(COACHING_AGENTS, coaching, false)}>
          {c.startCoaching}
        </button>
      </Panel>
    </div>
  );
}

function JobList({ jobs, busy, onAct }: { jobs: Job[]; busy: boolean; onAct: (fn: () => Promise<void>) => Promise<void> }) {
  const { t } = useLanguage();
  const a = t.aiLab.agentManagement;
  const ask = useConfirm();
  if (!jobs.length) return <p className="text-sm text-muted-foreground">{a.jobs.empty}</p>;
  return (
    <ul className="space-y-3">
      {jobs.map((job) => (
        <li key={job.id} className="rounded-lg border border-border p-3 space-y-2 text-sm">
          <div className="flex flex-wrap gap-2 items-center">
            <span className="font-semibold text-foreground">{job.agentId}</span>
            <span className="text-muted-foreground">{job.status}</span>
            <span className="text-xs text-muted-foreground">{new Date(job.createdAt).toLocaleString()}</span>
          </div>
          <p>{job.objective}</p>
          {job.circuit && <p className="text-xs text-muted-foreground">{job.circuit}</p>}
          {typeof job.result?.note === 'string' && job.result.report != null && <p className="text-primary">
            {job.result.note} {typeof job.result.revision === 'number' && <a href="/admin/track-studio" className="underline">Review draft r{job.result.revision} in Track Studio</a>}
          </p>}
          {job.error && <Notice tone="error">{job.error}</Notice>}
          {(() => {
            const review = job.result?.review as { decision?: string; reason?: string } | undefined;
            if (!review || typeof review.reason !== 'string') return null;
            return (
              <Notice tone={review.decision === 'approve' ? 'info' : 'warn'}>
                {(review.decision === 'approve' ? a.jobs.autoApproved : a.jobs.autoRejected).replace('{reason}', review.reason)}
              </Notice>
            );
          })()}
          {job.result && <pre className="text-xs overflow-auto bg-card rounded-lg p-2 max-h-48">{JSON.stringify(job.result, null, 2)}</pre>}
          <div className="flex flex-wrap gap-2">
            {job.status === 'queued' && (
              <button type="button" className={buttonClass} disabled={busy} onClick={() => onAct(() => labApi(`/api/admin/agent-platform/jobs/${job.id}`, { body: { action: 'pause' } }).then(() => {}))}>
                {a.jobs.pause}
              </button>
            )}
            {job.status === 'paused' && (
              <button type="button" className={buttonClass} disabled={busy} onClick={() => onAct(() => labApi(`/api/admin/agent-platform/jobs/${job.id}`, { body: { action: 'resume' } }).then(() => {}))}>
                {a.jobs.resume}
              </button>
            )}
            {(job.status === 'queued' || job.status === 'running' || job.status === 'claimed') && (
              <button
                type="button"
                className={dangerClass}
                disabled={busy}
                onClick={() =>
                  onAct(async () => {
                    if (!(await ask.confirm({ message: a.jobs.confirmCancel }))) return;
                    await labApi(`/api/admin/agent-platform/jobs/${job.id}`, { body: { action: 'cancel' } });
                  })
                }
              >
                {a.jobs.cancel}
              </button>
            )}
            {job.status === 'awaiting_approval' && (
              <>
                <button
                  type="button"
                  className={primaryClass}
                  disabled={busy}
                  onClick={() =>
                    onAct(async () => {
                      if (!(await ask.confirm({ message: a.jobs.confirmApprove, tone: 'primary' }))) return;
                      await labApi(`/api/admin/agent-platform/jobs/${job.id}`, { body: { action: 'approve' } });
                    })
                  }
                >
                  {a.jobs.approve}
                </button>
                <button
                  type="button"
                  className={dangerClass}
                  disabled={busy}
                  onClick={() =>
                    onAct(async () => {
                      if (!(await ask.confirm({ message: a.jobs.confirmReject }))) return;
                      await labApi(`/api/admin/agent-platform/jobs/${job.id}`, { body: { action: 'reject' } });
                    })
                  }
                >
                  {a.jobs.reject}
                </button>
              </>
            )}
            {(job.status === 'failed' || job.status === 'canceled' || job.status === 'rejected') && (
              <button type="button" className={buttonClass} disabled={busy} onClick={() => onAct(() => labApi(`/api/admin/agent-platform/jobs/${job.id}`, { body: { action: 'retry' } }).then(() => {}))}>
                {a.jobs.retry}
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function StatusCard({ name, ok, detail, down }: { name: string; ok: boolean; detail: string; down: string }) {
  const { t } = useLanguage();
  return (
    <div className="rounded-lg border border-border p-3 space-y-1">
      <StatusDot color={ok ? 'green' : 'red'} label={name} />
      <p className="text-xs text-muted-foreground">{ok ? detail || t.aiLab.status.green : down}</p>
    </div>
  );
}

// The Circuit picker: a combobox whose rows each have a checkbox, so several circuits get improvement loops at once
function CircuitMultiSelect({ circuits, picked, onChange }: { circuits: FactoryCircuit[] | null; picked: string[]; onChange: (next: string[]) => void }) {
  const { t } = useLanguage();
  const c = t.aiLab.agentManagement.circuit;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const list = circuits ?? [];
  const shown = list.filter((x) => x.name.toLowerCase().includes(search.trim().toLowerCase()));
  const names = list.filter((x) => picked.includes(x.id)).map((x) => x.name);
  const label = circuits == null ? c.loading : !list.length ? c.noCircuits : !names.length ? c.selectCircuits : names.length <= 2 ? names.join(', ') : c.circuitsSelected.replace('{n}', String(names.length));
  const toggle = (id: string) => onChange(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  return (
    <div ref={box} className="relative mt-1">
      <button
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls="circuit-factory-circuits"
        aria-haspopup="listbox"
        disabled={!list.length}
        className="w-full bg-card border border-border rounded-lg px-3 py-2 text-left flex items-center justify-between gap-2 disabled:opacity-60"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="truncate">{label}</span>
        <span aria-hidden className="text-muted-foreground">▾</span>
      </button>
      {open && (
        <div className="absolute z-20 mt-1 w-full rounded-lg border border-border bg-card shadow-lg">
          <div className="p-2 border-b border-border space-y-2">
            <input
              autoFocus
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={c.searchCircuits}
              className="w-full bg-background border border-border rounded-md px-2 py-1"
            />
            <div className="flex gap-3 text-xs">
              <button type="button" className="underline" onClick={() => onChange([...new Set([...picked, ...shown.map((x) => x.id)])])}>
                {c.selectAll}
              </button>
              <button type="button" className="underline" onClick={() => onChange(picked.filter((id) => !shown.some((x) => x.id === id)))}>
                {c.clearAll}
              </button>
            </div>
          </div>
          <ul id="circuit-factory-circuits" role="listbox" aria-multiselectable="true" className="max-h-72 overflow-auto py-1">
            {shown.map((x) => (
              <li key={x.id} role="option" aria-selected={picked.includes(x.id)}>
                <label className="flex items-center gap-2 px-3 py-1.5 cursor-pointer hover:bg-secondary">
                  <input type="checkbox" checked={picked.includes(x.id)} onChange={() => toggle(x.id)} />
                  <span>{x.name}</span>
                </label>
              </li>
            ))}
            {!shown.length && <li className="px-3 py-1.5 text-muted-foreground">{c.noMatches}</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-semibold text-foreground">{value}</dd>
    </div>
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function list(value: unknown): string {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string').join(', ') : '';
}
