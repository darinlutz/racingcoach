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
  // One of iRacing's other flags the lights follow (FLAG_BITS: green, white, debris, and the driver's black and blue)
  // came out or was taken in: data is { flag, active }, flag one of FLAG_EVENTS
  | 'flag.changed'
  // The driver set the session's fastest lap, a moment rather than a state: data is { lapTime }
  | 'fastestLap.set'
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
  // FLAG_EVENTS' flags that are out (absent from states made before them: none)
  flags?: Partial<Record<FlagEvent, boolean>>;
  // The session's fastest lap among the field's best laps (seconds), and whether it's the driver's
  sessionBestLap?: number | null;
  sessionBestMine?: boolean;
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
  field?: { subSessionId: number; myCarIdx?: number | null; cars?: { idx: number; bestLapTime?: number | null }[] } | null;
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
// The other flags the lights follow, by iRacing's SessionFlags bits (src/lib/raceFlags.ts): the session's green (shown
// at the start and restarts), white (the last lap) and debris, and the driver's own black and blue
// The yellow flag is any of iRacing's yellow (0x0008), yellow waving (0x0100), caution (0x4000) and caution waving
// (0x8000) bits
export const FLAG_BITS = { greenFlag: 0x0004, yellowFlag: 0xc108, whiteFlag: 0x0002, debrisFlag: 0x0040, blackFlag: 0x010000, blueFlag: 0x0020 } as const;
export type FlagEvent = keyof typeof FLAG_BITS;
export const FLAG_EVENTS = Object.keys(FLAG_BITS) as FlagEvent[];

// The field's fastest best lap, and whether the driver's car holds it (null without lap times)
function sessionBest(field: LightingUpdate['field']): { time: number | null; mine: boolean } {
  let best: { time: number; idx: number } | null = null;
  for (const car of field?.cars ?? []) {
    const t = car.bestLapTime;
    if (typeof t === 'number' && t > 0 && (!best || t < best.time)) best = { time: t, idx: car.idx };
  }
  return { time: best?.time ?? null, mine: !!best && field?.myCarIdx != null && best.idx === field.myCarIdx };
}

export function lightingStateOf(update: LightingUpdate): LightingState {
  const flags = update.sessionFlags;
  const known = typeof flags === 'number' && flags >= 0;
  const best = sessionBest(update.field);
  return {
    simulator: update.simulator ?? 'iracing',
    sessionId: lightingSessionId(update),
    pitLimiterActive: update.pitLimiterActive ?? null,
    meatballFlag: typeof flags === 'number' && flags >= 0 && (flags & REPAIR_FLAG) !== 0,
    checkeredFlag: typeof flags === 'number' && flags >= 0 && (flags & CHECKERED_FLAG) !== 0,
    flags: Object.fromEntries(FLAG_EVENTS.map((f) => [f, known && ((flags as number) & FLAG_BITS[f]) !== 0])),
    sessionBestLap: best.time,
    sessionBestMine: best.mine,
    onTrack: update.onTrack,
  };
}

export type EventDraft = { eventType: LightingEventType; data: Record<string, unknown> };

// The events a change of state makes, in order. A new session first says so; the pit limiter's change is told
// whenever its value differs, null included (unknown is a state the lights must leave the blue for)
export function lightingChanges(before: LightingState | null, after: LightingState | null): EventDraft[] {
  if (!after) return before ? [{ eventType: 'session.ended', data: { reason: 'collectorClosed' } }] : [];
  const drafts: EventDraft[] = [];
  const sameSession = !!before && before.sessionId === after.sessionId && before.simulator === after.simulator;
  if (!sameSession) drafts.push({ eventType: 'session.changed', data: { onTrack: after.onTrack } });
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
  for (const flag of FLAG_EVENTS) {
    const active = after.flags?.[flag] ?? false;
    if ((before?.flags?.[flag] ?? false) !== active) drafts.push({ eventType: 'flag.changed', data: { flag, active } });
  }
  // The driver's lap became the session's fastest: only within a session already seen (the first update of one is
  // where things stand, not a new lap), by more than a rounding
  const lap = after.sessionBestLap ?? null;
  const was = before?.sessionBestLap ?? null;
  if (sameSession && after.sessionBestMine && lap !== null && (was === null || lap < was - 0.0005)) {
    drafts.push({ eventType: 'fastestLap.set', data: { lapTime: lap } });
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
