'use client';

import { useCallback, useEffect, useState } from 'react';
import { button, heading, link, panel, primary } from './studioUi';

interface State {
  configuration: string;
  job: { state: string; modelId: number | null; credits: number | null; progress: number; message: string } | null;
}

const api = '/api/admin/vehicle-generation';

export default function VehicleGenerationPilot() {
  const [state, setState] = useState<State>();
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

  async function command(action: 'generate' | 'test' | 'recover') {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(api, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, taskId }),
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

  const job = state?.job;
  return <section className={panel} data-testid="vehicle-generation-pilot">
    <h2 className={heading}>Generate a 3D vehicle</h2>
    <p>Lamborghini Temerario GT3 · <a className={link} href="/assets/carPics/lamborghini-temerario-gt3.jpg">View reference photograph</a></p>
    {state?.configuration && <p>{state.configuration}</p>}
    <div className="flex flex-wrap gap-2">
      {(!job || job.state === 'Submission declined') && <button className={primary} disabled={busy || !state || !!state.configuration}
        onClick={() => command('generate')}>Generate · 30 Meshy credits</button>}
      <button className={button} disabled={busy} onClick={() => command('test')}>Test Meshy connection</button>
      {job?.modelId && <a className={link} href={'?modelId=' + job.modelId}>Inspect model</a>}
    </div>
    {(job?.state === 'Check submission' || job?.state === 'Submitting') && <div>
      <label>Meshy task ID <input className="rounded border p-1" value={taskId} onChange={e => setTaskId(e.target.value)} /></label>
      <button className={button} disabled={busy || !taskId.trim()} onClick={() => command('recover')}>Resume existing task</button>
    </div>}
    {job && <p role="status">{job.state}{job.state === 'Processing' && ' · ' + job.progress + '%'}
      {job.credits != null && ' · ' + job.credits + ' credits'} {job.message}</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}
