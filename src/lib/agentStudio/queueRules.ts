import type { Lane } from './types.ts';

// The task queue's pure rules (docs/agent-studio.md, Task queue): each lane has its own slots so live work never waits
// behind background work, live lanes are served first, and retries back off exponentially. No imports but types.

export const LANE_ORDER: readonly Lane[] = ['live', 'interactive', 'background'];
export const DEFAULT_LANE_SLOTS: Record<Lane, number> = { live: 4, interactive: 2, background: 1 };
// Backpressure: past this many waiting tasks a lane refuses new ones (429)
export const LANE_BACKLOG: Record<Lane, number> = { live: 50, interactive: 100, background: 500 };

export function laneSlots(slots: Record<Lane, number>, running: Record<Lane, number>): Lane[] {
  return LANE_ORDER.filter((lane) => running[lane] < slots[lane]);
}

export function pickLane(lanes: Lane[]): Lane | null {
  return LANE_ORDER.find((lane) => lanes.includes(lane)) ?? null;
}

// 5 s, 10 s, 20 s ... at most 10 minutes
export function retryDelayMs(attempt: number): number {
  return Math.min(10 * 60_000, 5_000 * 2 ** Math.max(0, attempt - 1));
}

export const LEASE_MS = 120_000;
