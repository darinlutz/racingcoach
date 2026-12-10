'use client';

import { useState } from 'react';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import PtzCameraButtons from '@/components/PtzCameraButtons';
import { usePtzCamera } from '@/components/usePtzCamera';
import { MAX_TEST_PRESET, type CameraCommand } from '@/lib/ptz/cameraModel';

// Lighting Control's PTZ Camera tab (docs/lighting/PTZ_CAMERA.md): each paired agent's camera report, the Live Racing
// buttons themselves, and a test of the camera's presets 1-9 (go to, save) and home, sent through POST /api/admin/ptz.

const PRESETS = Array.from({ length: MAX_TEST_PRESET }, (_, i) => i + 1);

const COMMANDS = [
  'racingcoach-lighting ptz status',
  'racingcoach-lighting ptz sim|driver|wheel',
  `racingcoach-lighting ptz recall 1-${MAX_TEST_PRESET}`,
  `racingcoach-lighting ptz store 1-${MAX_TEST_PRESET}`,
  'racingcoach-lighting ptz home',
];

export default function PtzCameraTest() {
  const { t, fmt } = useLanguage();
  const p = t.ptzCamera;
  const ask = useConfirm();
  const { data, failed, command } = usePtzCamera(2000);
  const [message, setMessage] = useState('');

  const send = async (value: CameraCommand, what: string) => {
    setMessage('');
    if (await command(value)) setMessage(fmt(p.sent, { what }));
  };
  const store = async (n: number) => {
    if (!(await ask.confirm({ message: fmt(p.storeConfirm, { n }) }))) return;
    await send({ action: 'store', preset: n }, fmt(p.store, { n }));
  };

  const card = 'rounded-xl border border-border bg-card p-4';
  const button = 'rounded-md border border-border px-3 py-1.5 text-sm font-semibold text-foreground hover:border-primary disabled:opacity-50';
  const code$ = 'block whitespace-pre-wrap break-all rounded-md bg-secondary px-3 py-2 font-mono text-xs text-foreground';

  return (
    <div className="space-y-4">
      <div className={card}>
        <p className="text-sm text-muted-foreground">{p.intro}</p>
        <h2 className="mt-4 font-semibold text-foreground">{p.agentsTitle}</h2>
        {data && data.agents.length === 0 && <p className="mt-1 text-sm text-amber-400">{p.noAgents}</p>}
        <ul className="mt-2 space-y-2">
          {data?.agents.map((agent) => (
            <li key={agent.id} className="rounded-md border border-border px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-foreground">{agent.name}</span>
                <span className={agent.online ? 'text-green-400' : 'text-muted-foreground'}>{agent.online ? p.online : p.offline}</span>
                {agent.version && <span className="text-xs text-muted-foreground">v{agent.version}</span>}
              </div>
              {agent.online && !agent.camera && <p className="mt-1 text-amber-400">{p.agentTooOld}</p>}
              {agent.camera && (
                <div className="mt-1 space-y-0.5 text-muted-foreground">
                  <p className={agent.camera.configured ? '' : 'text-amber-400'}>
                    {agent.camera.configured ? fmt(p.configured, { protocol: agent.camera.protocol ?? '?' }) : p.notConfigured}
                  </p>
                  {agent.camera.reachable !== null && (
                    <p className={agent.camera.reachable ? 'text-green-400' : 'text-red-400'}>{agent.camera.reachable ? p.reachable : p.unreachable}</p>
                  )}
                  {agent.camera.lastError && <p className="text-red-400">{fmt(p.cameraError, { error: agent.camera.lastError })}</p>}
                  {agent.camera.shot && <p>{fmt(p.showing, { shot: p.shots[agent.camera.shot] })}</p>}
                  {agent.camera.preset !== null && <p>{fmt(p.lastPreset, { n: agent.camera.preset })}</p>}
                  {agent.camera.lastCommandAtUtc && (
                    <p>{fmt(p.lastCommand, { when: new Date(agent.camera.lastCommandAtUtc).toLocaleTimeString(), ms: agent.camera.latencyMs ?? '—' })}</p>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className={card}>
        <h2 className="font-semibold text-foreground">{p.shotsTitle}</h2>
        <PtzCameraButtons className="mt-2" />
      </div>

      <div className={card}>
        <h2 className="font-semibold text-foreground">{p.presetsTitle}</h2>
        <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-9">
          {PRESETS.map((n) => (
            <div key={n} className="flex flex-col gap-1">
              <button type="button" className={button} onClick={() => void send({ action: 'recall', preset: n }, fmt(p.recall, { n }))}>
                {fmt(p.recall, { n })}
              </button>
              <button type="button" className={`${button} text-xs font-medium text-muted-foreground`} onClick={() => void store(n)}>
                {fmt(p.store, { n })}
              </button>
            </div>
          ))}
        </div>
        <button type="button" className={`mt-3 ${button}`} onClick={() => void send({ action: 'home' }, p.home)}>
          {p.home}
        </button>
        <p className="mt-2 text-xs text-muted-foreground">{p.storeHint}</p>
        {message && !failed && <p className="mt-2 text-sm text-green-400">{message}</p>}
        {failed && <p className="mt-2 text-sm text-red-400">{p.failed}</p>}
      </div>

      <div className={card}>
        <h2 className="font-semibold text-foreground">{p.setupTitle}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{p.setupSteps}</p>
        <h2 className="mt-4 font-semibold text-foreground">{p.commandsTitle}</h2>
        <code className={`mt-2 ${code$}`}>{COMMANDS.join('\n')}</code>
      </div>
    </div>
  );
}
