'use client';

import { useEffect, useRef, useState } from 'react';
import type { Blocked, GraphicsPreset } from '@/lib/track3d/mapAccess';
import { noTiles, type MapMode, type TileCounts } from './providers';

// 3D Map Services' usage from the page (docs/track-3d-analysis.md, phase 7): one map session per Open 3D view, started
// when the view first opens, a heartbeat a minute with the browser's tile counts, and its end when the section closes
// or the page goes (keepalive, so it's sent as the page unloads). The server may refuse to start one (a monthly
// limit); the view then isn't drawn and the page says why. Provider errors are reported once per provider and session.

const BEAT_MS = 60_000;

type Options = { active: boolean; mode: MapMode; trackKey: string; simulator: string; graphics: GraphicsPreset };

function post(body: Record<string, unknown>, keepalive = false) {
  return fetch('/api/track3d/usage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive });
}

export function useMapUsage({ active, mode, trackKey, simulator, graphics }: Options) {
  // One object for the hook's life, added to by the providers and reset in place for each session
  const [counts] = useState<TileCounts>(noTiles);
  const session = useRef<string | null>(null);
  const latest = useRef({ mode, graphics, photoreal: mode === 'photoreal', fallbackTo: null as MapMode | null });
  const reported = useRef(new Set<string>());
  // undefined while starting, null once allowed, a reason when refused
  const [blocked, setBlocked] = useState<Blocked | null | undefined>(undefined);
  useEffect(() => {
    latest.current = { ...latest.current, mode, graphics, photoreal: latest.current.photoreal || mode === 'photoreal' };
  }, [mode, graphics]);

  useEffect(() => {
    if (!active) return;
    const sessionId = crypto.randomUUID();
    session.current = sessionId;
    Object.assign(counts, noTiles());
    reported.current.clear();
    let stopped = false;
    const snapshot = (action: 'beat' | 'end') => ({
      action,
      sessionId,
      mode: latest.current.mode,
      graphics: latest.current.graphics,
      photoreal: latest.current.photoreal,
      fallbackTo: latest.current.fallbackTo,
      tiles: { ...counts },
    });
    void post({ action: 'start', sessionId, mode: latest.current.mode, trackKey, simulator, graphics: latest.current.graphics, photoreal: latest.current.mode === 'photoreal' })
      .then((res) => (res.ok ? res.json() : { ok: true, blocked: null }))
      .then((data: { ok?: boolean; blocked?: Blocked | null }) => !stopped && setBlocked(data.ok === false ? (data.blocked ?? 'userLimit') : null))
      // Reporting never stops the view
      .catch(() => !stopped && setBlocked(null));
    const timer = window.setInterval(() => void post(snapshot('beat')).catch(() => {}), BEAT_MS);
    const leave = () => void post(snapshot('end'), true).catch(() => {});
    window.addEventListener('pagehide', leave);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('pagehide', leave);
      leave();
      session.current = null;
    };
  }, [active, trackKey, simulator, counts]);

  // A provider failed in this session; fallbackTo is the mode the page switched to (photorealistic tiles only)
  const reportError = (provider: 'esri' | 'cesiumIon' | 'google', message: string, fallbackTo: MapMode | null) => {
    if (fallbackTo) latest.current.fallbackTo = fallbackTo;
    if (reported.current.has(provider)) return;
    reported.current.add(provider);
    void post({ action: 'error', sessionId: session.current, mode: latest.current.mode, provider, message: message.slice(0, 300), fallbackTo }).catch(() => {});
  };

  return { counts, blocked, reportError };
}
