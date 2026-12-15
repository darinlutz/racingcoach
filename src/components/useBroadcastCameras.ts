'use client';

import { useEffect, useState } from 'react';
import { sanitizeCameraSet } from '@/lib/broadcastCameras/cameraInput';
import type { CameraSet } from '@/lib/broadcastCameras/cameraRules';

// The Live Racing 3D map's four broadcast cameras for a track (docs/broadcast-cameras.md), from GET
// /api/live/cameras: loaded together when the map opens and asked for again every minute, so cameras an Admin saves
// in the 3D Camera Manager reach a broadcast that's already running (the 3D Virtual Circuit takes them at its next camera
// change). Never per frame, telemetry update or camera switch. Null until loaded, and whenever they can't be: the map
// then uses its built-in cameras, as before the manager.
const REFRESH_MS = 60_000;

export function useBroadcastCameras(trackKey: string | null | undefined, endpoint = '/api/live/cameras'): CameraSet | null {
  const [cameras, setCameras] = useState<{ key: string; set: CameraSet | null } | null>(null);
  useEffect(() => {
    if (!trackKey) return;
    let live = true;
    const load = () =>
      fetch(`${endpoint}?key=${encodeURIComponent(trackKey)}`)
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (!live || !data) return;
          const set = sanitizeCameraSet(data.cameras);
          // The same revision keeps the same object, so the map doesn't see a change
          setCameras((previous) => (previous?.key === trackKey && previous.set?.revision === set?.revision ? previous : { key: trackKey, set }));
        })
        .catch(() => {
          // kept as they were; asked again in a minute
        });
    void load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [trackKey, endpoint]);
  return cameras && cameras.key === trackKey ? cameras.set : null;
}
