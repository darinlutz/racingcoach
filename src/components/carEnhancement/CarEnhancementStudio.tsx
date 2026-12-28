'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { carBrand } from '@/lib/carBrands';
import { carPathForName } from '@/lib/carModels/carPathByName';
import { AGENTS, DEFAULT_SETTINGS, type Agent, type Settings, type StudioState } from '@/lib/carEnhancement/contracts';
import AgentPanel from './AgentPanel';
import PresetEditor from './PresetEditor';
import RevisionReview from './RevisionReview';
import { button, code, field, panel, primary, signedOut, statusText, type Command, type Model } from './studioUi';

const Comparison = dynamic(() => import('./Comparison'), { ssr: false });
const api = '/api/admin/car-enhancement';
const maker = (m: Model) => carBrand(m.carName)?.name ?? m.carName.split(' ')[0];
const choices = (values: string[]) => [...new Set(values)].sort().map(value => <option key={value}>{value}</option>);

export default function CarEnhancementStudio({ initialId, simulators }: {
  initialId: number | null; simulators: Record<number, string[]>;
}) {
  const { t: { carEnhancement: t, common } } = useLanguage();
  const [data, setData] = useState<StudioState>();
  const [id, setId] = useState(initialId);
  const [revisionId, setRevisionId] = useState<number>();
  const [baselineId, setBaselineId] = useState<number>();
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [preset, setPreset] = useState('Broadcast Quality');
  const [search, setSearch] = useState('');
  const [brand, setBrand] = useState('');
  const [sim, setSim] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [syncError, setSyncError] = useState('');
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await fetch(api + (id ? '?modelId=' + id : ''), { cache: 'no-store', signal: controller.signal });
      if (signedOut(response.status)) throw new Error(t.signedOut);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || common.unknownError);
      if (controller.signal.aborted) return;
      const next: StudioState = result;
      setSyncError('');
      // Avoid remounting expensive WebGL resources when only job progress has changed.
      setData(previous => {
        if (!previous || previous.modelId !== next.modelId) return next;
        const old = new Map(previous.revisions.map(r => [r.id, r.asset]));
        for (const r of next.revisions) {
          const asset = old.get(r.id);
          if (asset && JSON.stringify(asset) === JSON.stringify(r.asset)) r.asset = asset;
        }
        if (JSON.stringify(previous.models) === JSON.stringify(next.models)) next.models = previous.models;
        return next;
      });
      if (next.modelId && next.modelId !== id) setId(next.modelId);
    } catch (cause) {
      if (!controller.signal.aborted) setSyncError(cause instanceof Error ? cause.message : common.unknownError);
    }
  }, [id, common.unknownError, t.signedOut]);

  const active = data?.revisions.some(r => r.status === 'queued' || r.status === 'processing');
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh();
      if (!stopped) timer = setTimeout(poll, active ? 3000 : 15000);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); request.current?.abort(); };
  }, [refresh, active]);

  const send: Command = async command => {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(api, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
      });
      if (signedOut(response.status)) throw new Error(t.signedOut);
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || common.unknownError);
      if (result.revisionId) setRevisionId(result.revisionId);
      await refresh();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : common.unknownError);
      await refresh();
      return false;
    } finally { setBusy(false); }
  };

  if (!data) return syncError ? <p role="alert">{syncError} <button className={button} onClick={refresh}>{t.retryOne}</button></p>
    : <p role="status">{common.loading}</p>;
  const model = data.models.find(m => m.id === data.modelId);
  const sims = (m: Model) => [
    ...(m.carKeys.length || carPathForName(m.carName) ? ['iRacing'] : []),
    ...[m.carId, ...m.sharedCars.map(car => car.id)].flatMap(carId => simulators[carId] ?? []),
  ];
  const matches = data.models.filter(m => (!sim || sims(m).includes(sim)) && (!brand || maker(m) === brand)
    && [m.carName, m.fileName, ...m.sharedCars.map(car => car.name)].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const revision = data.revisions.find(r => r.id === revisionId) ?? data.revisions[0];
  const baselines = data.revisions.filter(r => r.asset && r !== revision);
  const baseline = baselines.find(r => r.id === baselineId);
  const run = (agents: Agent[], config = settings, action: 'run' | 'draft' = 'run') =>
    model && send({ action, modelId: model.id, settings: config, agents });
  const enabled = AGENTS.filter(a => !(a in settings) || settings[a as keyof Settings] === true);
  const status = (r: typeof revision) => '#' + r.id + ' · ' + statusText(t, r.status)
    + (r.published ? ' · ' + t.published : r.approval !== 'pending' ? ' · ' + t[r.approval] : '') + (r.best ? ' · ★ ' + t.best : '');

  return <div className="space-y-4 text-sm">
    {(error || syncError) && <div role="alert" className="sticky top-16 z-30 rounded-lg border border-red-500 bg-card p-3">
      {error || syncError} <button className={button} onClick={() => { setError(''); void refresh(); }}>{common.close}</button>
    </div>}
    <fieldset disabled={busy} className={panel}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        <label>{t.search}<input type="search" className={field} value={search} onChange={e => setSearch(e.target.value)} /></label>
        <label>{t.simulator}<select className={field} value={sim} onChange={e => setSim(e.target.value)}>
          <option value="">{t.all}</option>{choices(data.models.flatMap(sims))}
        </select></label>
        <label>{t.maker}<select className={field} value={brand} onChange={e => setBrand(e.target.value)}>
          <option value="">{t.all}</option>{choices(data.models.map(maker))}
        </select></label>
        <label className="xl:col-span-3">{t.model}<select data-testid="studio-model" className={field}
          value={matches.some(m => m.id === model?.id) ? model?.id : ''} onChange={e => {
            setId(Number(e.target.value)); setRevisionId(undefined); setBaselineId(undefined);
            setPreset('Broadcast Quality'); setSettings(DEFAULT_SETTINGS); setError('');
          }}>
          <option value="" disabled>{matches.length ? t.model : t.empty}</option>
          {matches.map(m => <option key={m.id} value={m.id}>{m.carName} · v{m.version} · {m.fileName}</option>)}
        </select></label>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {model && <strong>{model.carName} · {t.original} v{model.version} · {t.published} {data.publishedId ? '#' + data.publishedId : '—'}</strong>}
        <details className="min-w-0">
          <summary className="cursor-pointer">{data.workers.some(w => w.online) ? '● ' + t.online : '○ ' + t.offline}</summary>
          {data.workers.map(w => <pre key={w.id} className={code}>{JSON.stringify(w, null, 2)}</pre>)}
        </details>
        <button className={button} onClick={() => send({ action: 'pause', paused: !data.paused })}>{data.paused ? t.resume : t.pause}</button>
      </div>
    </fieldset>
    {model && model.id === id && <>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-3">
          <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
            <label>{t.revision}<select className={field} data-testid="studio-revision" value={revision?.id ?? ''} onChange={e => setRevisionId(Number(e.target.value))}>
              {!revision && <option value="">—</option>}
              {data.revisions.map(r => <option key={r.id} value={r.id}>{status(r)}</option>)}
            </select></label>
            <label>{t.compare}<select className={field} value={baseline?.id ?? ''} onChange={e => setBaselineId(Number(e.target.value))}>
              <option value="">{t.original}</option>
              {baselines.map(r => <option key={r.id} value={r.id}>{status(r)}</option>)}
            </select></label>
          </fieldset>
          <Comparison originalUrl={model.originalUrl} matrix={model.matrix} enhanced={revision?.asset ?? null} baseline={baseline?.asset ?? null} />
        </div>
        <fieldset className={panel} disabled={busy || !!syncError}>
          <PresetEditor key={model.id} model={model} revision={revision} presets={data.presets} workers={data.workers} send={send} settings={settings} preset={preset}
            change={(value, name = 'Custom') => { setSettings(value); setPreset(name); }} />
          <div className="flex flex-wrap gap-2">
            <button className={primary} data-testid="studio-enhance" onClick={() => run(enabled)}>{t.enhance}</button>
            <button className={button} onClick={() => run(enabled, settings, 'draft')}>{t.saveDraft}</button>
          </div>
        </fieldset>
      </div>
      <fieldset disabled={busy || !!syncError} className="min-w-0 space-y-4">
        {revision && <RevisionReview data={data} model={model} revision={revision} select={setRevisionId}
          send={send} load={() => { setSettings(revision.settings); setPreset('Custom'); }} />}
        <AgentPanel revision={revision} settings={settings} run={run} send={send} />
      </fieldset>
    </>}
  </div>;
}
