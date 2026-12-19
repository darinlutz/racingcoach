'use client';

import { useEffect, useState } from 'react';
import { glbAllowedAtQuality } from '@/lib/agentPlatform/environment';
import type { GraphicsQuality } from '@/lib/virtualCircuit/types';

export type CircuitEnvironmentState = { url: string | null; draft: boolean };

export function useCircuitEnvironment(circuitId: string | null, quality: GraphicsQuality): CircuitEnvironmentState {
  const [state, setState] = useState<CircuitEnvironmentState>({ url: null, draft: false });
  const allowed = Boolean(circuitId && glbAllowedAtQuality(quality));
  useEffect(() => {
    if (!allowed || !circuitId) return;
    const controller = new AbortController();
    fetch(`/api/live/virtual-circuit-environment?id=${encodeURIComponent(circuitId)}&quality=${encodeURIComponent(quality)}`, {
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : { source: 'procedural' }))
      .then((data: { source?: string; url?: string }) => {
        if (controller.signal.aborted) return;
        if (data.source === 'glb' && typeof data.url === 'string' && data.url.startsWith('/api/')) {
          setState({ url: data.url, draft: true });
        } else setState({ url: null, draft: false });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ url: null, draft: false });
      });
    return () => controller.abort();
  }, [allowed, circuitId, quality]);
  if (!allowed) return { url: null, draft: false };
  return state;
}
