import type { VirtualCircuitConfig } from './types.ts';

// Registration identifies the Studio project, never a layout to render on TV.
// Undefined means the paired TV is still waiting for the published revision.
export function tvLayout(
  base: VirtualCircuitConfig | null,
  published: VirtualCircuitConfig | null | undefined,
): VirtualCircuitConfig | null | undefined {
  if (!base) return null;
  if (published === undefined) return undefined;
  if (published?.id !== base.id || published.status !== 'published' || !published.trackKeys?.[0]) return null;
  return published;
}
