// Whether a driver's Live Radio is connected right now (docs/live-radio.md, Unified Race Engineer), in this server's
// memory: the radio desk (radioDesk.ts) marks it on every poll from the Live Radio tab, the radio's end clears it. While
// it's on, the unified Race Engineer is the driver's one voice: the collector's In-Car AI Coach callouts, its weather
// alerts and the Driver Radio engineer's spoken replies are routed to the radio instead of speaking on their own.
// No imports, so liveRacing.ts and the collector routes can ask without a cycle. One server instance, like Live Racing.

// A tab that stopped polling this long ago is gone (it polls every 1.5 s)
export const RADIO_PRESENCE_MS = 10_000;

const g = globalThis as unknown as { liveRadioPresence?: Map<number, number> };
const presence = (g.liveRadioPresence ??= new Map());

export function markRadioActive(userId: number, now = Date.now()): void {
  presence.set(userId, now);
}

export function clearRadioActive(userId: number): void {
  presence.delete(userId);
}

export function radioActive(userId: number, now = Date.now()): boolean {
  const at = presence.get(userId);
  if (at === undefined) return false;
  if (now - at > RADIO_PRESENCE_MS) {
    presence.delete(userId);
    return false;
  }
  return true;
}
