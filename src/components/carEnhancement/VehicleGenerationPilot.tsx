'use client';

import { useCallback, useEffect, useState } from 'react';
import { STAGE_LABELS, type ProgressStage } from '@/lib/vehicleGeneration/cars';
import { button, field, heading, link, panel, primary } from './studioUi';

interface Car {
  carKey: string;
  carName: string;
  photo: string;
  carId: number | null;
  stage: ProgressStage;
  sharedFrom: string | null;
  ownModel: { id: number; version: number; active: boolean; status: string } | null;
  job: { state: string; modelId: number | null; credits: number | null; progress: number; message: string;
    prepareStatus: string | null; prepareError: string | null; preparedModelId: number | null } | null;
}
interface State {
  configuration: string;
  credits: { reserved: number; limit: number };
  cars: Car[];
}

const api = '/api/admin/vehicle-generation';
const stageColor: Record<ProgressStage, string> = {
  enhanced: 'bg-emerald-600', active: 'bg-sky-600', generated: 'bg-amber-500', generating: 'bg-violet-600',
  attention: 'bg-red-600', shared: 'bg-slate-500', none: 'bg-slate-500',
};

// Generate a 3D vehicle with Meshy for one of the listed cars, and see where each of them stands: generated, active,
// enhanced or not yet (docs/vehicle-asset-studio.md)
export default function VehicleGenerationPilot() {
  const [state, setState] = useState<State>();
  const [carKey, setCarKey] = useState('');
  const [taskId, setTaskId] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const refresh = useCallback(async () => {
    const response = await fetch(api, { cache: 'no-store' });
    if (!response.ok) throw new Error('Unable to load vehicle generation status');
    setState(await response.json());
  }, []);
  useEffect(() => {
    const update = () => refresh().catch(() => setMessage('Unable to load vehicle generation status'));
    void update();
    const timer = setInterval(update, 10000);
    return () => clearInterval(timer);
  }, [refresh]);

  const car = state?.cars.find(c => c.carKey === carKey) ?? state?.cars[0];
  const job = car?.job;

  async function command(action: 'generate' | 'test' | 'recover' | 'prepare', swap = false) {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(api, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, taskId, carKey: car?.carKey, swap }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (action !== 'test') setState(result);
      else setMessage('Connected to Meshy');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  const enhanced = state?.cars.filter(c => c.stage === 'enhanced').length ?? 0;
  const left = state ? state.credits.limit - state.credits.reserved : 0;
  return <section className={panel} data-testid="vehicle-generation-pilot">
    <h2 className={heading}>Generate a 3D vehicle</h2>
    {state && <p className="text-sm text-muted-foreground">
      {enhanced} of {state.cars.length} cars enhanced · {Math.max(0, left)} of {state.credits.limit} Meshy credits left
    </p>}
    <div className="flex flex-col gap-4 sm:flex-row">
      <div className="min-w-0 flex-1 space-y-3">
        <label className="block text-sm font-semibold">Car
          <select className={field} value={car?.carKey ?? ''} disabled={!state} data-testid="vehicle-generation-car"
            onChange={e => { setCarKey(e.target.value); setTaskId(''); setMessage(''); }}>
            {state?.cars.map(c => <option key={c.carKey} value={c.carKey}>{c.carName} · {STAGE_LABELS[c.stage]}</option>)}
          </select>
        </label>
        {car && <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className={'rounded-full px-2 py-0.5 text-xs font-semibold text-white ' + stageColor[car.stage]}>{STAGE_LABELS[car.stage]}</span>
          {car.ownModel && <span>Version {car.ownModel.version} · {car.ownModel.active ? 'active' : car.ownModel.status.replaceAll('_', ' ')}</span>}
          {!car.ownModel && car.sharedFrom && <span>Using the shared model {car.sharedFrom}</span>}
          <code className="text-xs text-muted-foreground">{car.carKey}</code>
        </p>}
        {state?.configuration && <p>{state.configuration}</p>}
        {car && !car.carId && <p>No Car Data record named {car.carName}</p>}
        <div className="flex flex-wrap gap-2">
          {car && !car.ownModel && (!job || job.state === 'Submission declined') && <button className={primary}
            disabled={busy || !state || !!state.configuration || !car.carId || left < 30}
            onClick={() => command('generate')}>Generate · 30 Meshy credits</button>}
          <button className={button} disabled={busy} onClick={() => command('test')}>Test Meshy connection</button>
          {(job?.modelId ?? car?.ownModel?.id) && <a className={link} href={'?modelId=' + (car?.ownModel?.id ?? job?.modelId)}>Inspect model</a>}
        </div>
        {(job?.state === 'Check submission' || job?.state === 'Submitting') && <div>
          <label>Meshy task ID <input className="rounded border p-1" value={taskId} onChange={e => setTaskId(e.target.value)} /></label>
          <button className={button} disabled={busy || !taskId.trim()} onClick={() => command('recover')}>Resume existing task</button>
        </div>}
        {job && <p role="status">{job.state}{job.state === 'Processing' && ' · ' + job.progress + '%'}
          {job.credits != null && ' · ' + job.credits + ' credits'} {job.message}</p>}
        {job?.modelId && <p role="status" data-testid="vehicle-generation-prepare">
          {job.prepareStatus === 'pending' && 'Waiting for the Mac to prepare it (scale, wheels, materials)'}
          {job.prepareStatus === 'processing' && 'Preparing on the Mac (scale, wheels, materials)…'}
          {job.prepareStatus === 'done' && 'Prepared on the Mac: ready for the agents'}
          {job.prepareStatus === 'failed' && 'Preparation failed: ' + (job.prepareError ?? 'unknown error')}
          {!job.prepareStatus && 'Not prepared automatically'}
          {(job.prepareStatus === 'failed' || !job.prepareStatus) && <button className={button + ' ml-2'} disabled={busy}
            onClick={() => command('prepare')}>Prepare on the Mac</button>}
          {job.prepareStatus === 'done' && <button className={button + ' ml-2'} disabled={busy} data-testid="vehicle-generation-swap"
            title="The headlights are at the back or the rear wheels steer: prepare it again turned round, as the next version"
            onClick={() => { if (confirm('Prepare ' + car?.carName + ' again with its front and back swapped? It becomes the next version; enhance that one.')) void command('prepare', true); }}>
            Swap front/back</button>}
        </p>}
        {message && <p role="status">{message}</p>}
      </div>
      {car && <a href={'/' + car.photo} className="block shrink-0 sm:w-72" title="Reference photograph sent to Meshy">
        {/* eslint-disable-next-line @next/next/no-img-element -- a catalog photograph, shown as it is */}
        <img key={car.photo} src={'/' + car.photo} alt={car.carName} className="aspect-video w-full rounded-lg border border-border object-cover" />
      </a>}
    </div>
  </section>;
}
