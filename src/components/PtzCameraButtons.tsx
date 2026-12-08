'use client';

import { useLanguage } from '@/components/LanguageProvider';
import { usePtzCamera } from '@/components/usePtzCamera';
import { CAMERA_SELECTIONS, nextSwitchAt, shotAt } from '@/lib/ptz/cameraModel';

// The PTZ camera's Sim / Driver / Wheel / Auto buttons (docs/lighting/PTZ_CAMERA.md), over the Live Racing page's OBS
// video and in the Admin page's camera test; Admins only. Sticky: the active one is filled, and only one is active
// (Sim until another is pressed). Sim, Driver and Wheel are camera presets 1, 2 and 3; Auto goes on to the next preset
// at once, then to the next every minute. The Mac's lighting agent moves the camera; a line under the buttons says
// when it can't, and on Auto which shot is up and for how long.
export default function PtzCameraButtons({ className = '' }: { className?: string }) {
  const { t, fmt } = useLanguage();
  const p = t.ptzCamera;
  const { data, failed, serverNow, select } = usePtzCamera();
  const state = data?.state ?? null;
  const active = state?.selection ?? 'sim';
  const agent = data ? (data.agents.find((a) => a.online) ?? null) : null;

  let note: { text: string; warn: boolean } | null = null;
  if (failed) note = { text: p.failed, warn: true };
  else if (data && !agent) note = { text: p.noAgent, warn: true };
  else if (agent?.camera && !agent.camera.configured) note = { text: p.noCamera, warn: true };
  else if (agent?.camera?.lastError) note = { text: fmt(p.cameraError, { error: agent.camera.lastError }), warn: true };
  else if (state?.selection === 'auto') {
    const next = nextSwitchAt(state, serverNow);
    note = { text: fmt(p.autoNow, { shot: p.shots[shotAt(state, serverNow)], s: next === null ? 0 : Math.max(0, Math.ceil((next - serverNow) / 1000)) }), warn: false };
  }

  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${className}`} data-testid="ptz-camera-buttons">
      <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">{p.label}</span>
      <div role="radiogroup" aria-label={p.label} className="inline-flex rounded-md border border-border overflow-hidden text-xs">
        {CAMERA_SELECTIONS.map((selection) => (
          <button
            key={selection}
            type="button"
            role="radio"
            aria-checked={active === selection}
            title={p.shotHints[selection]}
            onClick={() => void select(selection)}
            data-track={`ptzCamera.${selection}`}
            className={`px-3 py-1.5 font-semibold ${active === selection ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:bg-muted/40'}`}
          >
            {p.shots[selection]}
          </button>
        ))}
      </div>
      {note && <span className={`text-xs ${note.warn ? 'text-amber-400' : 'text-muted-foreground tabular-nums'}`}>{note.text}</span>}
    </div>
  );
}
