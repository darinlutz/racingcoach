'use client';

import { useEffect, useMemo, useState } from 'react';
import { useBroadcastCameras } from '@/components/useBroadcastCameras';
import { outlineGeometry, type LatLon } from '@/lib/liveMap3d';
import { broadcastFixedCameras, type FixedCamera } from '@/lib/virtualCircuit/cameras';
import { buildCircuit, type CircuitBuild } from '@/lib/virtualCircuit/generate';
import { decodeLandscape, landscapes, type Landscape } from '@/lib/virtualCircuit/landscape';
import { tvLayout } from '@/lib/virtualCircuit/tvLayout';
import type { GraphicsQuality, VirtualCircuitConfig } from '@/lib/virtualCircuit/types';
import type { TrackOutline } from '@/lib/trackOutlines';

// Everything a 3D Virtual Circuit needs before it can be drawn, for the Live Racing page's tab and TV Broadcast Mode
// alike (docs/virtual-circuit.md): the circuit's published layout (only Live Racing can fall back to the registered one), Track Data's outline, the
// baked landscape, the build at a graphics quality, and the 3D Camera Manager's broadcast cameras. The routes differ
// by who's asking (a signed-in browser or a paired TV), so they're passed in.

export type CircuitEndpoints = { published: string; outline: string; cameras: string; publishedOnly?: boolean };
export const LIVE_CIRCUIT_ENDPOINTS: CircuitEndpoints = { published: '/api/live/virtual-circuit', outline: '/api/live/outline', cameras: '/api/live/cameras' };
export const TV_CIRCUIT_ENDPOINTS: CircuitEndpoints = { published: '/api/tv/virtual-circuit', outline: '/api/tv/outline', cameras: '/api/tv/cameras', publishedOnly: true };

export type OutlineState =
  | { status: 'loading'; circuit: string }
  | { status: 'error'; circuit: string }
  | { status: 'none'; circuit: string }
  | { status: 'ready'; circuit: string; points: LatLon[]; alts: number[] | null; lengthFeet: number | null; landscape: Landscape | null };

export type CircuitBuildState = {
  config: VirtualCircuitConfig;
  outline: OutlineState;
  ready: Extract<OutlineState, { status: 'ready' }> | null;
  build: CircuitBuild | null;
  broadcastCameras: FixedCamera[];
  retry: () => void;
};

// Read only when the build runs, for how long it took
const now = () => performance.now();

export function useCircuitBuild({ base, preview, quality, endpoints }: {
  base: VirtualCircuitConfig | null;
  preview?: VirtualCircuitConfig;
  quality: GraphicsQuality;
  endpoints: CircuitEndpoints;
}): CircuitBuildState | null | undefined {
  const [published, setPublished] = useState<VirtualCircuitConfig | null>();
  const baseId = base?.id ?? null;
  useEffect(() => {
    if (preview || !baseId) return;
    const controller = new AbortController();
    fetch(`${endpoints.published}?id=${encodeURIComponent(baseId)}`, { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(value => { if (!controller.signal.aborted) setPublished(value); })
      .catch(() => { if (!controller.signal.aborted) setPublished(null); });
    return () => controller.abort();
  }, [baseId, preview, endpoints.published]);
  const config = endpoints.publishedOnly
    ? tvLayout(base, published)
    : preview ?? (base && published?.id === base.id ? published : base);
  const trackKey = config?.trackKeys[0] ?? null;
  const configId = config?.id ?? '';

  // Track Data's outline for the circuit, and its baked landscape when it has one
  const [outline, setOutline] = useState<OutlineState>({ status: 'loading', circuit: configId });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!trackKey) return;
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOutline({ status: 'loading', circuit: configId });
    const source = landscapes.get(configId);
    const controller = new AbortController();
    const ground = source ? fetch(`${source.base}/ground.bin`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) })
      .then(response => response.ok ? response.arrayBuffer() : null)
      .then(data => data && decodeLandscape(configId, data)).catch(() => null) : null;
    const outlineRequest = fetch(`${endpoints.outline}?key=${encodeURIComponent(trackKey)}`, { signal: controller.signal })
      .then((response): Promise<{ track: { outline: TrackOutline | null; approximate?: boolean; lengthFeet: number | null } | null }> => response.ok ? response.json() : Promise.reject(new Error(`outline ${response.status}`)));
    Promise.all([outlineRequest, ground])
      .then(([data, landscape]) => {
        if (!live) return;
        const o = data.track?.outline;
        if (!o || o.kind !== 'latlon' || data.track?.approximate) return setOutline({ status: 'none', circuit: configId });
        setOutline({ status: 'ready', circuit: configId, points: o.points as LatLon[], alts: o.alts?.length === o.points.length ? o.alts : null, lengthFeet: data.track?.lengthFeet ?? null, landscape });
      })
      .catch(() => live && setOutline({ status: 'error', circuit: configId }));
    return () => {
      live = false;
      controller.abort();
    };
  }, [configId, trackKey, attempt, endpoints.outline]);

  const ready = outline.status === 'ready' && outline.circuit === configId ? outline : null;
  const build = useMemo<CircuitBuild | null>(() => (config && ready ? buildCircuit(config, ready, quality, now) : null), [ready, config, quality]);
  const geometry = useMemo(() => (ready ? outlineGeometry(ready.points, ready.alts) : null), [ready]);
  const cameraSet = useBroadcastCameras(ready ? trackKey : null, endpoints.cameras);
  const broadcastCameras = useMemo(() => (geometry ? broadcastFixedCameras(geometry, cameraSet) : []), [geometry, cameraSet]);
  if (!config) return config;
  return { config, outline: outline.circuit === configId ? outline : { status: 'loading', circuit: configId }, ready, build, broadcastCameras, retry: () => setAttempt(n => n + 1) };
}
