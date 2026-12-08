'use client';

import { useCallback, useEffect, useState } from 'react';
import { selectCamera, type CameraAgentStatus, type CameraCommand, type CameraSelection, type CameraState } from '@/lib/ptz/cameraModel';

// The PTZ camera's state for the Live Racing page's buttons (PtzCameraButtons) and the Admin page's camera test
// (PtzCameraTest): GET /api/admin/ptz every pollMs while the page is showing, and the presses (POST). Admins only; the
// route answers anyone else 404, and then this reports nothing.

export type PtzAgent = { id: number; name: string; online: boolean; version: string | null; camera: CameraAgentStatus | null };
export type PtzAnswer = { state: CameraState; serverNow: number; agents: PtzAgent[] };

export function usePtzCamera(pollMs = 3000) {
  // receivedAt: this browser's clock when the answer came, so serverNow - receivedAt is server time minus this
  // browser's, and Auto's shot and countdown match the agent's
  const [data, setData] = useState<(PtzAnswer & { receivedAt: number }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const take = useCallback((answer: PtzAnswer) => setData({ ...answer, receivedAt: Date.now() }), []);

  const load = useCallback(async () => {
    if (document.visibilityState === 'hidden') return;
    try {
      const res = await fetch('/api/admin/ptz', { cache: 'no-store' });
      if (res.ok) take((await res.json()) as PtzAnswer);
    } catch {
      // the next read tries again
    }
  }, [take]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first read, then every pollMs
    void load();
    const poll = setInterval(() => void load(), pollMs);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load, pollMs]);

  const post = useCallback(
    async (body: unknown): Promise<boolean> => {
      setFailed(false);
      try {
        const res = await fetch('/api/admin/ptz', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!res.ok) throw new Error(String(res.status));
        take((await res.json()) as PtzAnswer);
        return true;
      } catch {
        setFailed(true);
        void load();
        return false;
      }
    },
    [load, take]
  );

  // Shown at once, then the server's answer replaces it
  const select = useCallback(
    (selection: CameraSelection) => {
      setData((current) =>
        current ? { ...current, state: selectCamera(current.state, selection, Date.now() + current.serverNow - current.receivedAt) } : current
      );
      return post({ selection });
    },
    [post]
  );

  const command = useCallback((value: CameraCommand) => post({ command: value }), [post]);

  return { data, failed, serverNow: now + (data ? data.serverNow - data.receivedAt : 0), select, command };
}
