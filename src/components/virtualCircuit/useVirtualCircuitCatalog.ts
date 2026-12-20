'use client';

import { useEffect, useState } from 'react';
import { registerLandscape, type LandscapeSource } from '@/lib/virtualCircuit/landscape';
import { installCatalog } from '@/lib/virtualCircuit/registry';
import type { VirtualCircuitConfig } from '@/lib/virtualCircuit/types';

export function useVirtualCircuitCatalog(url: string) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(response => response.ok ? response.json() as Promise<{
        circuits?: VirtualCircuitConfig[];
        landscapes?: Record<string, LandscapeSource>;
      }> : { circuits: [], landscapes: {} })
      .then(data => {
        installCatalog(data.circuits ?? [], true);
        for (const [id, source] of Object.entries(data.landscapes ?? {})) registerLandscape(id, source);
        setReady(true);
      })
      .catch(() => { if (!controller.signal.aborted) setReady(true); });
    return () => controller.abort();
  }, [url]);
  return ready;
}
