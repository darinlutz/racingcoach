// The lighting event contract (docs/lighting/README.md): what the RacingCoach Lighting Agent on the owner's Mac
// receives about the driver's live session. Pure: no I/O, timers or imports, so Node's test runner and the agent
// (lighting-agent/, which copies the types) read it as it is.
//
// Events are made from the collector's live updates (src/lib/liveRacing.ts), never stored: each driver's newest state
// and a short history are kept in server memory by hub.ts. Every event carries the server's epoch (a new one each
// time the server starts) and a sequence number counting up within it, so an agent can drop duplicates, ignore
// out-of-order arrivals and tell when it must take a new snapshot instead of resuming.

export const LIGHTING_SCHEMA_VERSION = 1;

export type LightingSimulator = 'iracing' | 'acc' | 'ac';

// live: from the collector; test: from the Admin page's Test Lab, which never touches the live race data; control: a
// person's choice on the site (the PTZ camera's buttons), which says nothing about the telemetry
export type LightingEventSource = 'live' | 'test' | 'control';

export type LightingEventType =
  | 'pitLimiter.changed'
  // iRacing's repair flag, the meatball (the driver's black flag with the orange disc), came out or was taken in:
  // data is { active }
  | 'meatballFlag.changed'
  // iRacing's checkered flag came out for the session or was taken in: data is { active }
  | 'checkeredFlag.changed'
  // The driver's session started or changed (a new subsession, session or track)
  | 'session.changed'
  // The collector closed, iRacing closed, or the driver's live updates stopped: overrides end
  | 'session.ended'
  // The PTZ camera's shot was picked (Live Racing's Sim / Driver / Wheel / Auto): data is the CameraState
  // (src/lib/ptz/cameraModel.ts)
  | 'camera.changed'
  // A one-off camera command from the Admin page's camera test: data is { command, expiresAtMs }. Never replayed
  // after expiresAtMs, so a reconnecting agent doesn't move the camera for a press long gone
  | 'camera.command';

// The driver's state as the lighting needs it: never the telemetry samples themselves
export type LightingState = {
  simulator: LightingSimulator;
  sessionId: string;
  // true on, false off, null when the simulator doesn't say
  pitLimiterActive: boolean | null;
  // The meatball is out for the driver (false when the simulator doesn't say)
  meatballFlag: boolean;
  // The session's checkered flag is out (false when the simulator doesn't say)
  checkeredFlag: boolean;
  onTrack: boolean;
};

export type LightingEvent = {
  schemaVersion: typeof LIGHTING_SCHEMA_VERSION;
  eventId: string;
  eventType: LightingEventType;
  source: LightingEventSource;
  simulator: LightingSimulator | null;
  sessionId: string | null;
  epoch: string;
  sequence: number;
  timestampUtc: string;
  data: Record<string, unknown>;
};

// What lighting needs from a live update (LiveUpdate's fields, kept loose so this file imports nothing)
export type LightingUpdate = {
  simulator?: LightingSimulator | null;
  pitLimiterActive?: boolean | null;
  // iRacing's SessionFlags bits (unsigned), from collectors from 1.54.0
  sessionFlags?: number | null;
  onTrack: boolean;
  track: string;
  trackKey?: string | null;
  sessionType?: string | null;
  sessionName?: string | null;
  field?: { subSessionId: number } | null;
};

// One session: the subsession online (0 offline), the session's type and name, and the track
export function lightingSessionId(update: LightingUpdate): string {
  return [
    update.field?.subSessionId ?? 'offline',
    update.sessionType ?? '',
    update.sessionName ?? '',
    update.trackKey ?? update.track,
  ].join('|');
}

// iRacing's irsdk_repair flag (src/lib/raceFlags.ts): the meatball
export const REPAIR_FLAG = 0x100000;
// iRacing's irsdk_checkered flag
export const CHECKERED_FLAG = 0x0001;

export function lightingStateOf(update: LightingUpdate): LightingState {
  const flags = update.sessionFlags;
  return {
    simulator: update.simulator ?? 'iracing',
    sessionId: lightingSessionId(update),
    pitLimiterActive: update.pitLimiterActive ?? null,
    meatballFlag: typeof flags === 'number' && flags >= 0 && (flags & REPAIR_FLAG) !== 0,
    checkeredFlag: typeof flags === 'number' && flags >= 0 && (flags & CHECKERED_FLAG) !== 0,
    onTrack: update.onTrack,
  };
}

export type EventDraft = { eventType: LightingEventType; data: Record<string, unknown> };

// The events a change of state makes, in order. A new session first says so; the pit limiter's change is told
// whenever its value differs, null included (unknown is a state the lights must leave the blue for)
export function lightingChanges(before: LightingState | null, after: LightingState | null): EventDraft[] {
  if (!after) return before ? [{ eventType: 'session.ended', data: { reason: 'collectorClosed' } }] : [];
  const drafts: EventDraft[] = [];
  if (!before || before.sessionId !== after.sessionId || before.simulator !== after.simulator) {
    drafts.push({ eventType: 'session.changed', data: { onTrack: after.onTrack } });
  }
  if (!before || before.pitLimiterActive !== after.pitLimiterActive) {
    drafts.push({ eventType: 'pitLimiter.changed', data: { active: after.pitLimiterActive } });
  }
  // Told when it differs from before (no flag before a first state), so a session without one sends nothing new
  if ((before?.meatballFlag ?? false) !== after.meatballFlag) {
    drafts.push({ eventType: 'meatballFlag.changed', data: { active: after.meatballFlag } });
  }
  if ((before?.checkeredFlag ?? false) !== after.checkeredFlag) {
    drafts.push({ eventType: 'checkeredFlag.changed', data: { active: after.checkeredFlag } });
  }
  return drafts;
}

// Telemetry is fresh while the collector's last update is this recent. The collector sends twice a second in the car
// (and at once when the pit limiter changes), every 5 s in the garage, so 5 s means it stopped while driving
export const FRESH_TELEMETRY_MS = 5_000;

export function telemetryFresh(ageMs: number | null, freshMs = FRESH_TELEMETRY_MS): boolean {
  return ageMs !== null && ageMs >= 0 && ageMs <= freshMs;
}

// An agent's position in the stream: Last-Event-ID is "<epoch>:<sequence>"
export function parseStreamPosition(value: string | null): { epoch: string; sequence: number } | null {
  const match = value?.match(/^([A-Za-z0-9-]{1,64}):(\d{1,12})$/);
  return match ? { epoch: match[1], sequence: Number(match[2]) } : null;
}

export const streamPosition = (event: Pick<LightingEvent, 'epoch' | 'sequence'>) => `${event.epoch}:${event.sequence}`;
