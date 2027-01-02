import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BroadcastTracker, type BroadcastEvent, type TrackerPitCar, type TrackerSnapshot } from './broadcastTracker';
import { flagCodeForFlair } from './countryFlags';
import { watchedDriverColors } from './driverColors';
import { DAMAGE_ZONES, fittedTire, isWetSession, type FittedTire } from './liveCarStatus';
import { query } from './db';
import { WEATHER_SAMPLE_MS, TREND_MS, weatherSample, weatherTrend, type WeatherSample, type WeatherTrend } from './liveWeather';
import { flagEvents, type FlagEvent } from './raceFlags';
import { canSeeAllLaps, ROLES } from './roles';
import { findTrackByKey, readTracks, type FocusArea } from './tracks';
import { OUTLINE_POINTS, type TrackOutline } from './trackOutlines';
import { ADJUSTMENT_NAMES, ADJUSTMENT_PROFILES, ADJUSTMENT_SOURCES } from './telemetryAdjustment';
import { ensureUserSchema, getUserById, type User } from './users';
import { nextWeatherAlert, type WeatherAlertKind, type WeatherAlertState } from './engineering/weatherAlerts';
import { weatherContextFromLive, type WeatherContext } from './engineering/weatherContext';
import type { ReportEvent } from './reporter/desk';
import { radioActive } from './liveRadio/presence';

// Live Racing: where each driver running the telemetry collector is right now, for the Live Racing page
// (src/app/live-racing/) and the collector's Live Racing tab. The collector posts the driver's live position and
// lap details twice a second while they're in the car (POST /api/collector/live), every few seconds otherwise.
//
// The positions are kept in this server's memory only, never in the database: they're out of date within seconds,
// and a restart only loses the last few. That assumes the site runs as one server instance; with more, each would
// see only the drivers whose collectors reach it, and this would have to move to shared storage (e.g. Postgres
// or Redis).
//
// Who can watch a driver (watchableDrivers): the driver themselves; Coaches and Admins, who can watch everyone (as
// they can open everyone's laps, canSeeAllLaps); everyone signed in can watch Coaches (as they can open Coaches'
// laps); and the accounts a driver added on the Live Racing page (racingcoach."LiveRacingWatchers"), e.g. friends.
//
// Each update also has the field: every car in the driver's session (iRacing's CarIdx telemetry covers all of them),
// so a watcher sees the whole race, not just RacingCoach.app drivers. Its drivers' names, cars and classes come only
// when they change, or when this server doesn't have them (needsField), and are kept with the driver's live state.
// Anyone who may watch the driver sees their field, other drivers' names included, as anyone spectating in iRacing
// would.
//
// Watchers can also message a driver (queueDriverMessage, the page's Message Driver box): the message waits here
// until the driver's collector's next live update, whose answer carries it, and the collector says it in the
// driver's In-Car AI Coach voice. Only collectors that say they take messages (acceptsMessages, from 1.53.0) get them.
//
// Each update is also compared with the one before for race events (detectRaceEvents: a lap completed, a pass, pit
// road, an incident, a flag, a new leader, the session's fastest lap), kept a couple of minutes with the driver's live
// state and numbered (eventSeq), for the Live Racing page's Race Announcers (POST /api/live/announcer,
// src/lib/raceAnnouncer.ts). The announcers and the In-Car AI Coach never talk at once for a driver watching
// themselves: the collector says when its coach is speaking (coachSpeaking), which the page waits out before each
// line, and the page says how long each line lasts (markAnnouncing), which the answer to the collector's next update
// carries (announcerSpeakingMs) so it holds its coach till then.
//
// The Race Broadcast's BroadcastTracker (src/lib/broadcastTracker.ts) also follows the whole field from each update,
// adding events from anywhere in the race (passes, battles, pit stops, incidents, the start and finish, storylines)
// to the same numbered list; the Commentary Director (src/lib/broadcastDirector.ts) decides what's said about them.
//
// Driver Radio (src/lib/driverRadio.ts): what the driver says over the radio, turned into text, and the Race
// Engineer's answers (src/lib/raceEngineer.ts, which reads the driver's session with readEngineerSnapshot), are kept a
// few minutes with their live state and numbered (radioSeq), so watchers' pages show them and play them
// (GET /api/live/radio-speech).
//
// A watcher's message can also be spoken (the page's Hold to Talk, POST /api/live/voice-message): the recording waits
// here with it, and collectors that take voice messages fetch it (readVoiceMessage) and play it in the car.

const lapSeconds = z.number().min(0).max(86_400).nullish();

// A car in the field as it is now; idx is iRacing's car index, rate its pace round the lap (laps per second)
const fieldCarSchema = z.object({
  idx: z.number().int().min(0).max(255),
  pct: z.number().min(0).max(1).nullish(),
  rate: z.number().min(0).max(0.1).nullish(),
  lap: z.number().int().min(0).max(100_000).nullish(),
  lapsDone: z.number().int().min(0).max(100_000).nullish(),
  position: z.number().int().min(1).max(1000).nullish(),
  classPosition: z.number().int().min(1).max(1000).nullish(),
  onPitRoad: z.boolean().nullish(),
  offTrack: z.boolean().nullish(),
  lastLapTime: lapSeconds,
  bestLapTime: lapSeconds,
  // In a race, the time behind the leader; otherwise iRacing's fastest lap time
  f2Time: lapSeconds,
  gear: z.number().int().min(-1).max(20).nullish(),
});

// A car's details from session info: driver, car number, car, class and class color ("#ffda59"), iRating, license,
// and the flair the driver picked in iRacing, normally their country (from collectors from 1.54.0)
const fieldDriverSchema = z.object({
  idx: z.number().int().min(0).max(255),
  name: z.string().trim().min(1).max(100),
  number: z.string().trim().max(10).nullish(),
  car: z.string().trim().max(200).nullish(),
  carClass: z.string().trim().max(100).nullish(),
  classColor: z.string().regex(/^#[0-9a-f]{6}$/i).nullish(),
  iRating: z.number().int().min(0).max(20_000).nullish(),
  license: z.string().trim().max(20).nullish(),
  flair: z.string().trim().max(100).nullish(),
  // iRacing's folder for the car (e.g. ferrari296gt3), which the Live Racing 3D map finds its 3D model by (collectors
  // from 1.116.0)
  carPath: z.string().trim().max(100).nullish(),
  // iRacing's numeric car ID (DriverInfo.Drivers[].CarID), which expert laps from VRS name their car by
  // (expertReferences/iracingIds.ts; collectors from 1.125.0)
  carId: z.number().int().min(1).max(1_000_000).nullish(),
});

// The weather now (src/lib/liveWeather.ts says what each value is), from collectors from 1.54.0
const weatherSchema = z.object({
  type: z.string().trim().max(50).nullish(),
  airTemp: z.number().min(-200).max(300).nullish(),
  trackTemp: z.number().min(-200).max(300).nullish(),
  humidity: z.number().min(0).max(1).nullish(),
  windSpeed: z.number().min(0).max(200).nullish(),
  windDir: z.number().min(-1000).max(1000).nullish(),
  skies: z.number().int().min(0).max(3).nullish(),
  precipitation: z.number().min(0).max(1).nullish(),
  wetness: z.number().int().min(0).max(20).nullish(),
  declaredWet: z.boolean().nullish(),
  solarAltitude: z.number().min(-1000).max(1000).nullish(),
});

// The fitted tires (from collectors from 1.94.0): iRacing's PlayerTireCompound and PitSvTireCompound (the compound
// picked for the next stop), indexes into the car's compounds from session info (DriverInfo.DriverTires: TireIndex,
// TireCompoundType), or a simulator's own name for the compound. src/lib/engineering/weatherContext.ts reads it.
const tiresSchema = z.object({
  compound: z.number().int().min(-1).max(50).nullish(),
  pitCompound: z.number().int().min(-1).max(50).nullish(),
  available: z
    .array(z.object({ index: z.number().int().min(0).max(50), type: z.string().trim().min(1).max(50) }))
    .max(20)
    .nullish(),
  compoundName: z.string().trim().max(50).nullish(),
});

// The event's rules from iRacing's session info (WeekendInfo and WeekendOptions), from collectors from 1.143.0, for the
// Race Engineer's answers about the event (src/lib/eventFacts.ts). Texts are iRacing's own words; a limit is a number
// or "unlimited"
const eventText = z.string().trim().max(100).nullish();
const eventCount = z.number().int().min(0).max(1000).nullish();
const eventSchema = z.object({
  official: z.boolean().nullish(),
  league: z.boolean().nullish(),
  eventType: eventText,
  category: eventText,
  teamRacing: z.boolean().nullish(),
  heatRacing: z.boolean().nullish(),
  carClasses: eventCount,
  minDrivers: eventCount,
  maxDrivers: eventCount,
  turns: eventCount,
  trackType: eventText,
  pitSpeedLimit: eventText,
  standingStart: z.boolean().nullish(),
  startingGrid: eventText,
  qualifyScoring: eventText,
  courseCautions: eventText,
  restarts: eventText,
  fixedSetup: z.boolean().nullish(),
  incidentLimit: eventText,
  incidentWarning: eventText,
  fastRepairs: eventText,
  greenWhiteCheckered: eventText,
  jokerLaps: eventCount,
  timeOfDay: eventText,
});
export type LiveEvent = z.infer<typeof eventSchema>;

// The driver's inputs 20 times a second: [SessionTime, throttle 0-1, brake 0-1, steering (radians, + left), gear,
// speed (m/s), delta to best (s)]
const inputSampleSchema = z.tuple([
  z.number().min(0).max(1e7),
  z.number().min(0).max(1).nullable(),
  z.number().min(0).max(1).nullable(),
  z.number().min(-20).max(20).nullable(),
  z.number().int().min(-1).max(20).nullable(),
  z.number().min(0).max(200).nullable(),
  z.number().min(-3600).max(3600).nullable(),
]);

export type InputSample = z.infer<typeof inputSampleSchema>;
// How much of the driver's inputs the server keeps, in seconds of SessionTime
const INPUTS_KEPT_S = 12;

export type FieldCarUpdate = z.infer<typeof fieldCarSchema>;
// countryCode: the flag-icons code of the driver's flair (src/lib/countryFlags.ts), or null
export type FieldDriverDetails = z.infer<typeof fieldDriverSchema> & { countryCode: string | null };

const adjustmentProfile = z.enum(ADJUSTMENT_NAMES);
const telemetryAdjustmentSchema = z.object({
  event: z.literal('telemetryAdjustmentChanged'),
  previousProfile: adjustmentProfile.nullish(),
  currentProfile: adjustmentProfile,
  profileIndex: z.number().int().min(0).max(ADJUSTMENT_PROFILES.length - 1),
  source: z.enum(ADJUSTMENT_SOURCES),
  direction: z.enum(['increase', 'decrease']).nullish(),
  // One up with each change of a run of the collector
  sequence: z.number().int().min(0),
  timestamp: z.iso.datetime(),
});

// The collector's live update. Speeds in m/s, pedals 0-1, times in seconds, pct is LapDistPct (0-1)
export const liveUpdateSchema = z.object({
  track: z.string().trim().min(1).max(200),
  trackKey: z.string().trim().min(1).max(200).nullish(),
  // iRacing's numeric track ID for the layout (WeekendInfo.TrackID), which expert laps from VRS name their track by
  // (expertReferences/iracingIds.ts; collectors from 1.125.0)
  trackId: z.number().int().min(1).max(1_000_000).nullish(),
  // Extra, so an odd value never costs the driver their live update
  event: eventSchema.nullish().catch(null),
  car: z.string().trim().min(1).max(200),
  sessionType: z.string().trim().min(1).max(100).nullish(),
  // The session's name (e.g. "RACE", "HEAT 1"), iRacing's SessionFlags bits (src/lib/raceFlags.ts), its
  // SessionState and the weather now (from collectors from 1.54.0)
  sessionName: z.string().trim().min(1).max(100).nullish(),
  sessionFlags: z.number().int().min(0).max(0xffffffff).nullish(),
  sessionState: z.number().int().min(0).max(20).nullish(),
  weather: weatherSchema.nullish(),
  tires: tiresSchema.nullish(),
  onTrack: z.boolean(),
  onPitRoad: z.boolean().nullish(),
  // The pit speed limiter as the simulator reports it (iRacing's EngineWarnings pit limiter bit, from collectors from
  // 1.104.0): null when the simulator doesn't say. Not pit road: the limiter can be on anywhere. Live Racing's
  // indicator and the lighting agent's events (src/lib/lighting/) read it
  pitLimiterActive: z.boolean().nullish(),
  // Which of Cold, Warm, Target, Push and Push Plus the driver's Target Lap is at, and its last change (from collectors
  // from 1.154.0), only shown (src/lib/telemetryAdjustment.ts). Extra, so an odd value never costs the live update
  telemetryAdjustment: telemetryAdjustmentSchema.nullish().catch(null),
  // The simulator read, iracing, acc or ac (from collectors from 1.104.0); none is iRacing
  simulator: z.enum(['iracing', 'acc', 'ac']).nullish(),
  lap: z.number().int().min(-1).max(100_000).nullish(),
  pct: z.number().min(0).max(1).nullish(),
  speed: z.number().min(0).max(200).nullish(),
  gear: z.number().int().min(-1).max(20).nullish(),
  rpm: z.number().min(0).max(30_000).nullish(),
  throttle: z.number().min(0).max(1).nullish(),
  brake: z.number().min(0).max(1).nullish(),
  currentLapTime: z.number().min(-1).max(86_400).nullish(),
  lastLapTime: z.number().min(-1).max(86_400).nullish(),
  bestLapTime: z.number().min(-1).max(86_400).nullish(),
  deltaToBest: z.number().min(-3600).max(3600).nullish(),
  position: z.number().int().min(0).max(1000).nullish(),
  incidents: z.number().int().min(0).max(10_000).nullish(),
  // Steering wheel angle in radians, + left
  steering: z.number().min(-20).max(20).nullish(),
  // The session's time and laps left, and its laps in all; null when unlimited (from collectors from 1.53.0)
  sessionTimeRemain: z.number().min(0).max(604_800).nullish(),
  sessionLapsRemain: z.number().int().min(0).max(100_000).nullish(),
  sessionLapsTotal: z.number().int().min(1).max(100_000).nullish(),
  // The collector says watchers' messages to the driver (from 1.53.0), and plays watchers' voice messages in their own
  // voice (from 1.58.0; GET /api/collector/voice-message/[id])
  acceptsMessages: z.boolean().nullish(),
  acceptsVoiceMessages: z.boolean().nullish(),
  // Fuel left and the average used per green lap over the last few, in liters (from 1.58.0), for the Race Engineer
  fuelLevel: z.number().min(0).max(1000).nullish(),
  fuelPerLap: z.number().min(0).max(100).nullish(),
  // The share of the tank left, 0-1 (from 1.95.0), for the fuel gauges (src/lib/liveCarStatus.ts)
  fuelLevelPct: z.number().min(0).max(1).nullish(),
  // The car's damage as the simulator reports it (from 1.114.0; CarDamage in the collector's Core), for the damage
  // diagrams (src/lib/liveCarStatus.ts): iRacing's repair times in seconds (PitRepairLeft, PitOptRepairLeft), as it
  // doesn't say where a car is damaged, or ACC's damaged areas (carDamage); null when the simulator doesn't say
  damage: z
    .object({
      repairSeconds: z.number().min(0).max(36_000).nullish(),
      optionalRepairSeconds: z.number().min(0).max(36_000).nullish(),
      areas: z
        .object({ front: z.boolean(), rear: z.boolean(), left: z.boolean(), right: z.boolean(), centre: z.boolean() })
        .nullish(),
      // Whether iRacing says the car is damaged (from 1.153.0; DamageCheck in the collector's Core: EngineWarnings'
      // repair bits, the repair flag and its damage variables); the areas and impacts are then only what it agrees with.
      // null when it can't be asked (ACC)
      reported: z.boolean().nullish(),
      // The collector's own estimate from the lateral and longitudinal accelerations (from 1.117.0;
      // ImpactDamageEstimator in its Core): each zone hit with its severity, 1-10, kept until the car is reset to the
      // pits; the worst zone's severity; and the latest hit with its jolt in g
      impacts: z
        .object({
          severity: z.number().int().min(0).max(10),
          zones: z.partialRecord(z.enum(DAMAGE_ZONES), z.number().int().min(1).max(10)),
          lastHit: z
            .object({ zone: z.enum(DAMAGE_ZONES), severity: z.number().int().min(1).max(10), peakG: z.number().min(0).max(1000) })
            .nullish(),
        })
        .nullish(),
    })
    .nullish(),
  // The car's setup from session info (DriverInfo.DriverSetupName, DriverSetupLoadTypeName, DriverSetupIsModified)
  // and the in-car brake bias adjustment (dcBrakeBias; a front percentage in most cars, an offset in some; null in
  // cars without one), from collectors from 1.67.0, for the Setup Engineer (src/lib/setupEngineer.ts)
  setup: z
    .object({
      name: z.string().max(200).nullish(),
      loadType: z.string().max(50).nullish(),
      modified: z.boolean().nullish(),
      brakeBias: z.number().min(-100).max(100).nullish(),
      // The session is a fixed setup session (WeekendInfo.WeekendOptions.IsFixedSetup) and iRacing's inspection result
      // (DriverSetupPassedTech, 1 passed, 0 failed), from collectors from 1.97.0
      fixedSession: z.boolean().nullish(),
      passedTech: z.number().int().min(-1).max(10).nullish(),
    })
    .nullish(),
  // The In-Car AI Coach is speaking, or has something waiting to be said (from 1.55.0); the driver's own Race
  // Announcers wait for it
  coachSpeaking: z.boolean().nullish(),
  // The inputs since the last update (from collectors from 1.52.0)
  inputs: z.array(inputSampleSchema).max(200).nullish(),
  // The collector's approximate outline (meters east and north), sent while the track has no saved one
  outline: z
    .object({
      kind: z.literal('meters'),
      points: z.array(z.tuple([z.number().min(-1e6).max(1e6), z.number().min(-1e6).max(1e6)])).length(OUTLINE_POINTS),
    })
    .nullish(),
  // Every car in the session (from collectors from 1.52.0); subSessionId 0 offline, myCarIdx the driver's own car
  field: z
    .object({
      subSessionId: z.number().int().min(0),
      myCarIdx: z.number().int().min(0).max(255).nullish(),
      // as many cars as a car index can name: iRacing's telemetry logs more than 64 cars from the 2027 Season 1 build
      cars: z.array(fieldCarSchema).max(256),
      drivers: z.array(fieldDriverSchema).max(256).nullish(),
    })
    .nullish(),
});

export type LiveUpdate = z.infer<typeof liveUpdateSchema>;

// A car in a driver's field: its live state with its details (null until the collector has sent them)
export type FieldCar = FieldCarUpdate & { details: FieldDriverDetails | null };

export type LiveField = { subSessionId: number; myCarIdx: number | null; cars: FieldCar[] };

// A watcher's message to the driver, waiting for their collector's next update; audioId names the watcher's own
// recording of it, when they spoke it (readVoiceMessage)
type DriverMessage = { from: string; text: string; at: number; audioId: string | null };
export const MAX_MESSAGE_CHARS = 200;
// At most this many messages wait for a driver, a watcher sends one every MESSAGE_INTERVAL_MS, and an undelivered one
// is dropped after MESSAGE_EXPIRE_MS (the collector stopped sending updates)
const MAX_QUEUED_MESSAGES = 5;
const MESSAGE_INTERVAL_MS = 2000;
const MESSAGE_EXPIRE_MS = 60_000;

// Something that happened in the driver's session, for the Race Announcers. Lap times in seconds.
export type RaceEvent =
  | { type: 'lapComplete'; lap: number | null; lapTime: number; bestLapTime: number | null; newBest: boolean }
  // The driver came into pit road: the lap, the place they were running (races), and how much of the session is left
  // (laps, else minutes); each null when the simulator doesn't say
  | { type: 'pitEntry'; lap?: number | null; position?: number | null; lapsRemaining?: number | null; minutesRemaining?: number | null }
  // The driver left pit road: how long they were on it (seconds, measured from the entry by this server), the place
  // before the stop and the place now (races), and the cars just ahead and behind now with the gap to each (seconds,
  // from the field's gaps to the leader, in a race)
  | {
      type: 'pitExit';
      seconds?: number | null
      positionBefore?: number | null
      position?: number | null
      ahead?: string | null
      behind?: string | null
      gapAhead?: number | null
      gapBehind?: number | null
    }
  | { type: 'offTrack' }
  | { type: 'incident'; added: number; total: number }
  | { type: 'positionGained'; from: number; to: number; passed: string | null }
  | { type: 'positionLost'; from: number; to: number; passedBy: string | null }
  | FlagEvent
  | { type: 'leaderChange'; leader: string; previous: string | null }
  // Another car near the driver went off track, or slowed suddenly on track (a spin or crash, by its pace round the
  // lap); idx is its car index, pct where it happened, and place the focus area there (trackPlace), filled in by
  // readRaceEvents, null when the track has no Track Data
  | { type: 'nearbyIncident'; idx: number; driver: string; kind: 'offTrack' | 'slowed'; ahead: boolean; pct: number; place?: string | null }
  // From anywhere in the field (src/lib/broadcastTracker.ts)
  | BroadcastEvent
  // The Trackside & Pit Lane Reporter's report (src/lib/reporter/desk.ts): never stored with the driver's events, only
  // offered to the Commentary Director by the broadcast that made it
  | ReportEvent;

export type NumberedRaceEvent = { seq: number; at: number; event: RaceEvent };

// Events are kept this long, at most MAX_EVENTS of them, and an off track counts once in OFF_TRACK_INTERVAL_MS
const EVENTS_KEPT_MS = 2 * 60_000;
const MAX_EVENTS = 40;
const OFF_TRACK_INTERVAL_MS = 15_000;
// A car this close on the lap (either way) is near the driver; a car whose pace round the lap drops below this share of
// what it was, from at least MIN_SLOWED_RATE (a lap in 250 s), slowed suddenly
const NEARBY_PCT = 0.03;
const SLOWED_SHARE = 0.35;
const MIN_SLOWED_RATE = 0.004;

// A driver's radio message, as text, or the Race Engineer's answer to one (src/lib/raceEngineer.ts); at is ms since
// the epoch
export type RadioSpeaker = 'driver' | 'engineer';
// voice: which engineer's voice an engineer's answer is said in, the Setup Engineer's or Race Strategist's
// (getEngineerVoices in src/lib/coachVoice.ts); none for the Race Engineer's own, in the coach voice
export type RadioMessage = { seq: number; at: number; text: string; from: RadioSpeaker; voice?: 'setupEngineer' | 'raceStrategist' };
// Radio messages are kept this long, at most MAX_RADIO of them
const RADIO_KEPT_MS = 5 * 60_000;
const MAX_RADIO = 10;

type LiveEntry = {
  userId: number;
  driver: string;
  update: Omit<LiveUpdate, 'outline' | 'field' | 'inputs'>;
  field: LiveField | null;
  // The driver's inputs over the last INPUTS_KEPT_S seconds, oldest first
  inputs: InputSample[];
  // The field's car details, by car index, and the subsession they're for
  fieldDrivers: Map<number, FieldDriverDetails>;
  fieldSubSession: number | null;
  receivedAt: number;
  // The collector's approximate outline, and the track key it's for
  outline: TrackOutline | null;
  outlineTrackKey: string | null;
  // Watchers' messages for the collector's next update
  messages: DriverMessage[];
  // The weather every WEATHER_SAMPLE_MS over the last TREND_MS or so, oldest first, for the outlook; and the track
  // it's for
  weatherHistory: WeatherSample[];
  weatherTrack: string | null;
  // Race events in the driver's session, oldest first, and the number of the newest
  events: NumberedRaceEvent[];
  // The whole field as the Race Broadcast follows it, and the session it's for
  broadcast: BroadcastTracker;
  broadcastSession: string;
  eventSeq: number;
  lastOffTrackAt: number;
  // When the driver came into pit road (ms since the epoch) and the place they were running, while they're on it
  // (the pit exit's duration and place before the stop)
  pitEnteredAt: number | null;
  pitPositionBefore: number | null;
  // Until when (ms since the epoch) the driver's own Race Announcers are speaking on their Live Racing page, so their
  // collector holds the In-Car AI Coach's speech till then
  announcingUntil: number;
  // The driver's radio messages, oldest first, and the number of the newest
  radio: RadioMessage[];
  radioSeq: number;
  // What the In-Car AI Coach's weather alerts have said and seen (src/lib/engineering/weatherAlerts.ts)
  weatherAlerts: WeatherAlertState | null;
};

// After this long without an update a driver is shown as offline, and after EXPIRE_MS left out
export const STALE_MS = 15_000;
const EXPIRE_MS = 5 * 60_000;
// A page that asked for a driver within this long counts as watching them
const WATCHING_MS = 10_000;

// Kept on globalThis so the dev server's reloads don't lose it
const store = globalThis as unknown as {
  liveRacing?: {
    entries: Map<number, LiveEntry>;
    viewers: Map<number, Map<number, number>>;
    // When each watcher last sent a driver a message
    messagedAt?: Map<number, number>;
    // Watchers' voice messages (WAVs) waiting for the driver's collector to fetch, by audioId
    voiceMessages?: Map<string, { driverId: number; wav: Buffer; at: number }>;
  };
};
const live = (store.liveRacing ??= { entries: new Map<number, LiveEntry>(), viewers: new Map<number, Map<number, number>>() });
const messagedAt = (live.messagedAt ??= new Map<number, number>());
const voiceMessages = (live.voiceMessages ??= new Map<string, { driverId: number; wav: Buffer; at: number }>());

function expire(now: number) {
  for (const [userId, entry] of live.entries) if (now - entry.receivedAt > EXPIRE_MS) live.entries.delete(userId);
  // What was kept for drivers who have gone goes with them, or it would stay for as long as the server runs: who
  // was watching them, and voice messages (recordings) nobody fetched
  for (const driverId of live.viewers.keys()) if (!live.entries.has(driverId)) live.viewers.delete(driverId);
  for (const [id, voice] of voiceMessages) if (now - voice.at > MESSAGE_EXPIRE_MS) voiceMessages.delete(id);
}

// Records a driver's live update; returns how many others are watching them right now and whether the collector
// should send its approximate outline (the track has none saved, and this driver hasn't sent one for it)
export function recordLiveUpdate(
  user: Pick<User, 'id' | 'userName' | 'role'>,
  update: LiveUpdate,
  savedOutline: boolean,
  // The In-Car AI Coach's weather alerts, when the driver may have them: each kind's words in their language
  // (coachSpeech.weather in the dictionaries); null for none
  weatherAlertTexts: Record<WeatherAlertKind, string> | null = null
): {
  watchers: number;
  needsOutline: boolean;
  needsField: boolean;
  messages: { from: string; text: string; audioId?: string }[];
  announcerSpeakingMs: number;
  // The driver's Live Radio is connected: the collector holds its own voices (the In-Car AI Coach's rules and
  // callouts, the in-session debrief) so the driver hears one engineer (collectors from 1.134.0)
  liveRadio: boolean;
} {
  const now = Date.now();
  const radioOn = radioActive(user.id, now);
  expire(now);
  const previous = live.entries.get(user.id);
  const { outline, field, inputs: newInputs, ...rest } = update;
  const trackKey = update.trackKey?.toLowerCase() ?? null;
  let kept = previous && previous.outlineTrackKey === trackKey ? previous.outline : null;
  if (outline) kept = outline;
  let fieldDrivers = previous?.fieldDrivers ?? new Map<number, FieldDriverDetails>();
  let fieldSubSession = previous?.fieldSubSession ?? null;
  if (field?.drivers) {
    fieldDrivers = new Map(field.drivers.map((d) => [d.idx, { ...d, countryCode: flagCodeForFlair(d.flair) }]));
    fieldSubSession = field.subSessionId;
  } else if (field && field.subSessionId !== fieldSubSession) {
    fieldDrivers = new Map();
    fieldSubSession = null;
  }
  let inputs: InputSample[] = previous?.inputs ?? [];
  if (newInputs?.length) {
    const latest = newInputs[newInputs.length - 1][0];
    // SessionTime starts again in a new session
    inputs = [...inputs.filter((s) => s[0] < newInputs[0][0]), ...newInputs].filter((s) => s[0] > latest - INPUTS_KEPT_S);
  } else if (!update.onTrack) {
    inputs = [];
  }
  const weatherTrack = trackKey ?? update.track;
  let weatherHistory = previous && previous.weatherTrack === weatherTrack ? previous.weatherHistory : [];
  if (update.weather) {
    const last = weatherHistory[weatherHistory.length - 1];
    if (!last || now - last.at >= WEATHER_SAMPLE_MS) {
      weatherHistory = [...weatherHistory, weatherSample(update.weather, now)].filter((s) => now - s.at <= TREND_MS + 2 * WEATHER_SAMPLE_MS);
    }
  }
  const liveField: LiveField | null = field
    ? {
        subSessionId: field.subSessionId,
        myCarIdx: field.myCarIdx ?? null,
        cars: field.cars.map((car) => ({ ...car, details: fieldDrivers.get(car.idx) ?? null })),
      }
    : null;
  let eventSeq = previous?.eventSeq ?? 0;
  let lastOffTrackAt = previous?.lastOffTrackAt ?? 0;
  const found = previous ? detectRaceEvents(previous.update, previous.field, rest, liveField) : [];
  let pitEnteredAt = previous?.pitEnteredAt ?? null;
  let pitPositionBefore = previous?.pitPositionBefore ?? null;
  const events = (previous?.events ?? []).filter((e) => now - e.at <= EVENTS_KEPT_MS);
  for (let event of found) {
    if (event.type === 'pitEntry') {
      pitEnteredAt = now;
      pitPositionBefore = event.position ?? null;
    } else if (event.type === 'pitExit') {
      // measured from the entry this server saw; none when the driver was already on pit road at the start
      if (pitEnteredAt !== null) {
        event = { ...event, seconds: Math.round((now - pitEnteredAt) / 100) / 10, positionBefore: pitPositionBefore };
      }
      pitEnteredAt = null;
      pitPositionBefore = null;
    }
    if (event.type === 'offTrack') {
      if (now - lastOffTrackAt < OFF_TRACK_INTERVAL_MS) continue;
      lastOffTrackAt = now;
    }
    // each other car counts once in OFF_TRACK_INTERVAL_MS too
    if (
      event.type === 'nearbyIncident' &&
      events.some((e) => e.event.type === 'nearbyIncident' && e.event.idx === event.idx && now - e.at < OFF_TRACK_INTERVAL_MS)
    ) {
      continue;
    }
    events.push({ seq: ++eventSeq, at: now, event });
  }
  // The field-wide events; a failure there never stops the live position being kept
  const broadcastSession = [field?.subSessionId ?? fieldSubSession ?? `u${user.id}`, rest.sessionType, rest.sessionName, trackKey ?? rest.track].join('|');
  const broadcast = previous && previous.broadcastSession === broadcastSession ? previous.broadcast : new BroadcastTracker();
  try {
    for (const event of broadcast.update(trackerSnapshot(rest, liveField, now))) events.push({ seq: ++eventSeq, at: now, event });
  } catch (error) {
    console.error('Race Broadcast tracker error:', error);
  }
  live.entries.set(user.id, {
    userId: user.id,
    driver: user.userName,
    update: rest,
    inputs,
    field: liveField,
    fieldDrivers,
    fieldSubSession,
    receivedAt: now,
    outline: kept,
    outlineTrackKey: kept ? trackKey : null,
    // delivered with this answer
    messages: [],
    weatherHistory,
    weatherTrack,
    events: events.slice(-MAX_EVENTS),
    eventSeq,
    broadcast,
    broadcastSession,
    lastOffTrackAt,
    pitEnteredAt,
    pitPositionBefore,
    announcingUntil: previous?.announcingUntil ?? 0,
    radio: (previous?.radio ?? []).filter((r) => now - r.at <= RADIO_KEPT_MS),
    radioSeq: previous?.radioSeq ?? 0,
    weatherAlerts: previous?.weatherAlerts ?? null,
  });
  const messages: { from: string; text: string; audioId?: string }[] = update.acceptsMessages
    ? (previous?.messages ?? [])
        .filter((m) => now - m.at <= MESSAGE_EXPIRE_MS)
        .map(({ from, text, audioId }) => (audioId && update.acceptsVoiceMessages ? { from, text, audioId } : { from, text }))
    : [];
  // The weather alerts run on fixed rules over this update's readings (no AI call), and a failure never stops the
  // live position being kept
  if (weatherAlertTexts && update.acceptsMessages) {
    try {
      const entry = live.entries.get(user.id)!;
      const weatherNow = weatherContextFromLive({ update: rest, field: liveField, weatherTrend: entryTrend(entry), receivedAt: now }, now);
      const { alert, state } = nextWeatherAlert(entry.weatherAlerts, weatherNow, now, update.onTrack);
      entry.weatherAlerts = state;
      // Live Radio's decision engine says weather changes through the engineer instead (src/lib/liveRadio/insights.ts)
      if (alert && !radioOn) {
        messages.push({ from: WEATHER_ALERT_SENDER, text: weatherAlertTexts[alert] });
        console.log(`Weather alert for user ${user.id}: ${alert}`);
      }
    } catch (error) {
      console.error('Weather alert error:', error);
    }
  }
  return {
    watchers: watcherCount(user.id, now),
    needsOutline: !!trackKey && !savedOutline && !kept,
    needsField: !!field && fieldSubSession === null,
    messages,
    announcerSpeakingMs: Math.max(0, (previous?.announcingUntil ?? 0) - now),
    liveRadio: radioOn,
  };
}

// Who weather alerts are from, among a collector's messages
export const WEATHER_ALERT_SENDER = 'RacingCoach';

function entryTrend(entry: LiveEntry): WeatherTrend | null {
  return entry.update.weather ? weatherTrend(entry.weatherHistory, weatherSample(entry.update.weather, entry.receivedAt)) : null;
}

// Every live driver's weather context, for the Admin page's Race Engineering Knowledge section
export function readLiveWeatherContexts(): { userId: number; driver: string; track: string; ageMs: number; weather: WeatherContext }[] {
  const now = Date.now();
  expire(now);
  return [...live.entries.values()].map((entry) => ({
    userId: entry.userId,
    driver: entry.driver,
    track: entry.update.track,
    ageMs: now - entry.receivedAt,
    weather: weatherContextFromLive(
      { update: entry.update, field: entry.field, weatherTrend: entryTrend(entry), receivedAt: entry.receivedAt },
      now
    ),
  }));
}

// What the BroadcastTracker reads from a live update
function trackerSnapshot(update: UpdateState, field: LiveField | null, at: number): TrackerSnapshot {
  return {
    at,
    sessionType: update.sessionType ?? null,
    sessionState: update.sessionState ?? null,
    lapsTotal: update.sessionLapsTotal ?? null,
    timeRemain: update.sessionTimeRemain ?? null,
    myCarIdx: field?.myCarIdx ?? null,
    hasWeather: !!update.weather,
    wet: isWetSession(update.weather, fittedTire(update.tires)),
    cars: (field?.cars ?? []).map((c) => ({
      ...c,
      name: c.details?.name ?? null,
      number: c.details?.number ?? null,
      car: c.details?.car ?? null,
      carClass: c.details?.carClass ?? null,
    })),
  };
}

// The longest one announcer line can hold the In-Car AI Coach
const MAX_ANNOUNCING_MS = 30_000;

// The driver's own Live Racing page is about to play a Race Announcer line ms long: their collector's next live
// update is told to hold the In-Car AI Coach till it ends, so the two never talk at once. Only the driver's own page
// counts, as only the driver hears both. False when the driver isn't live.
export function markAnnouncing(viewer: Pick<User, 'id'>, ms: number): boolean {
  const entry = live.entries.get(viewer.id);
  if (!entry || Date.now() - entry.receivedAt > STALE_MS) return false;
  entry.announcingUntil = Date.now() + Math.min(Math.max(ms, 0), MAX_ANNOUNCING_MS);
  return true;
}

type UpdateState = Omit<LiveUpdate, 'outline' | 'field' | 'inputs'>;

const isRace = (update: UpdateState) => update.sessionType?.toLowerCase() === 'race';
const carName = (field: LiveField, idx: number) => field.cars.find((c) => c.idx === idx)?.details?.name ?? null;
const carAt = (field: LiveField | null, position: number) => field?.cars.find((c) => c.position === position);

// Other cars within NEARBY_PCT of the driver's (at myPct) that went off track or slowed suddenly since the update before
function nearbyIncidents(beforeField: LiveField, field: LiveField, myCarIdx: number, myPct: number): RaceEvent[] {
  const events: RaceEvent[] = [];
  for (const car of field.cars) {
    const before = beforeField.cars.find((c) => c.idx === car.idx);
    const name = car.details?.name;
    if (car.idx === myCarIdx || !before || !name || car.pct == null || car.onPitRoad || before.onPitRoad) continue;
    // the short way round the lap from the driver's car, + ahead
    const gap = ((car.pct - myPct) % 1 + 1.5) % 1 - 0.5;
    if (Math.abs(gap) > NEARBY_PCT) continue;
    const wentOff = !!car.offTrack && !before.offTrack;
    const slowed =
      !car.offTrack && before.rate != null && car.rate != null && before.rate >= MIN_SLOWED_RATE && car.rate < before.rate * SLOWED_SHARE;
    if (wentOff || slowed) {
      events.push({ type: 'nearbyIncident', idx: car.idx, driver: name, kind: wentOff ? 'offTrack' : 'slowed', ahead: gap > 0, pct: car.pct });
    }
  }
  return events;
}

// Where on the track pct is, by the track's focus areas: "in T 7", "between T 7 and T 8"; null without any
export function trackPlace(areas: Pick<FocusArea, 'name' | 'startPoint' | 'endPoint'>[], pct: number): string | null {
  if (areas.length === 0) return null;
  const sorted = [...areas].sort((a, b) => a.startPoint - b.startPoint);
  const inside = sorted.find((a) => (a.startPoint <= a.endPoint ? pct >= a.startPoint && pct <= a.endPoint : pct >= a.startPoint || pct <= a.endPoint));
  if (inside) return `in ${inside.name}`;
  const next = sorted.find((a) => a.startPoint > pct) ?? sorted[0];
  const previous = [...sorted].reverse().find((a) => a.endPoint < pct) ?? sorted[sorted.length - 1];
  return previous === next ? `near ${next.name}` : `between ${previous.name} and ${next.name}`;
}

// A pit exit's facts that the field gives (the duration and the place before the stop are added by the update that
// saw the entry): in a race, the place now and the cars just ahead and behind with their gaps
function pitExitFacts(now: UpdateState, field: LiveField | null): RaceEvent {
  if (!isRace(now) || !now.position) return { type: 'pitExit', seconds: null, positionBefore: null, position: null, ahead: null, behind: null, gapAhead: null, gapBehind: null };
  const mine = field?.myCarIdx != null ? field.cars.find((c) => c.idx === field.myCarIdx) : undefined;
  const near = (position: number) => {
    const car = carAt(field, position);
    if (!car || car.idx === mine?.idx) return { name: null, gap: null };
    const gap = mine?.f2Time != null && car.f2Time != null ? Math.abs(mine.f2Time - car.f2Time) : null;
    return { name: car.details?.name ?? null, gap: gap !== null && gap > 0 ? Math.round(gap * 10) / 10 : null };
  };
  const ahead = near(now.position - 1);
  const behind = near(now.position + 1);
  return {
    type: 'pitExit',
    seconds: null,
    positionBefore: null,
    position: now.position,
    ahead: ahead.name,
    behind: behind.name,
    gapAhead: ahead.name ? ahead.gap : null,
    gapBehind: behind.name ? behind.gap : null,
  };
}

// What happened between two updates from the same driver; nothing across a change of track or session
export function detectRaceEvents(
  before: UpdateState,
  beforeField: LiveField | null,
  now: UpdateState,
  field: LiveField | null
): RaceEvent[] {
  if (
    before.track !== now.track ||
    before.sessionType !== now.sessionType ||
    before.sessionName !== now.sessionName ||
    (beforeField && field && beforeField.subSessionId !== field.subSessionId)
  ) {
    return [];
  }
  const events: RaceEvent[] = flagEvents(before, now);

  if (now.onTrack && before.onTrack) {
    const lapTime = now.lastLapTime;
    if (lapTime != null && lapTime > 0 && lapTime !== before.lastLapTime) {
      const best = now.bestLapTime != null && now.bestLapTime > 0 ? now.bestLapTime : null;
      const hadBest = before.bestLapTime != null && before.bestLapTime > 0;
      events.push({
        type: 'lapComplete',
        lap: now.lap != null && now.lap > 1 ? now.lap - 1 : null,
        lapTime,
        bestLapTime: best,
        newBest: hadBest && best === lapTime,
      });
    }
    if (!before.onPitRoad && now.onPitRoad) {
      const race = isRace(now);
      events.push({
        type: 'pitEntry',
        lap: now.lap != null && now.lap > 0 ? now.lap : null,
        position: race && now.position ? now.position : null,
        lapsRemaining: race && now.sessionLapsRemain != null ? now.sessionLapsRemain : null,
        minutesRemaining: race && now.sessionLapsRemain == null && now.sessionTimeRemain != null ? Math.round(now.sessionTimeRemain / 60) : null,
      });
    }
    if (before.onPitRoad && !now.onPitRoad) events.push(pitExitFacts(now, field));
  }

  if (before.incidents != null && now.incidents != null && now.incidents > before.incidents) {
    events.push({ type: 'incident', added: now.incidents - before.incidents, total: now.incidents });
  }

  if (field?.myCarIdx != null) {
    const mine = field.cars.find((c) => c.idx === field.myCarIdx);
    const mineBefore = beforeField?.cars.find((c) => c.idx === field.myCarIdx);
    if (mine?.offTrack && mineBefore && !mineBefore.offTrack && !mine.onPitRoad) events.push({ type: 'offTrack' });
    const myPct = mine?.pct ?? now.pct;
    if (now.onTrack && !now.onPitRoad && myPct != null && beforeField) {
      events.push(...nearbyIncidents(beforeField, field, field.myCarIdx, myPct));
    }
  }

  if (isRace(now)) {
    const from = before.position ?? 0;
    const to = now.position ?? 0;
    if (from > 0 && to > 0 && from !== to) {
      events.push(
        to < from
          ? { type: 'positionGained', from, to, passed: carAt(field, to + 1)?.details?.name ?? null }
          : { type: 'positionLost', from, to, passedBy: carAt(field, to - 1)?.details?.name ?? null }
      );
    }
    const leader = carAt(field, 1);
    const leaderBefore = carAt(beforeField, 1);
    if (field && beforeField && leader && leaderBefore && leader.idx !== leaderBefore.idx) {
      const name = carName(field, leader.idx);
      if (name) events.push({ type: 'leaderChange', leader: name, previous: carName(beforeField, leaderBefore.idx) });
    }
  }

  return events;
}

// What the driver just said over the radio (or the Race Engineer answered), for their watchers; null when they aren't
// live (nobody can watch them)
export function recordDriverRadio(
  driverId: number,
  text: string,
  from: RadioSpeaker = 'driver',
  voice?: RadioMessage['voice']
): RadioMessage | null {
  const now = Date.now();
  const entry = live.entries.get(driverId);
  if (!entry || now - entry.receivedAt > STALE_MS) return null;
  const message: RadioMessage = { seq: ++entry.radioSeq, at: now, text, from, ...(voice ? { voice } : {}) };
  entry.radio = [...entry.radio.filter((r) => now - r.at <= RADIO_KEPT_MS), message].slice(-MAX_RADIO);
  return message;
}

// One of a live driver's radio messages, if this viewer may watch them
export async function readDriverRadio(viewer: Pick<User, 'id' | 'role'>, driverId: number, seq: number): Promise<RadioMessage | null> {
  const entry = live.entries.get(driverId);
  const message = entry?.radio.find((r) => r.seq === seq);
  if (!message) return null;
  const allowed = await watchableDrivers(viewer);
  return allowed === 'all' || allowed.has(driverId) ? message : null;
}

// What the Race Engineer (src/lib/raceEngineer.ts) knows of a driver's session right now: their latest live update,
// field, recent race events and radio; null when they aren't live
export type EngineerSnapshot = {
  update: UpdateState;
  field: LiveField | null;
  events: NumberedRaceEvent[];
  radio: RadioMessage[];
  weatherTrend: WeatherTrend | null;
  // When the update arrived (ms since epoch), for how fresh its weather is
  receivedAt: number;
  // Every car's pit stops as the Race Broadcast's tracker saw them, and the driver's average clean lap there, for the
  // Race Strategist (src/lib/raceStrategist.ts); left out when the tracker can't say
  pits?: TrackerPitCar[];
  averageLapTime?: number | null;
};

// The tracker's pit report and the driver's average lap; a failure there never stops the engineers answering
function strategyOf(entry: LiveEntry): Pick<EngineerSnapshot, 'pits' | 'averageLapTime'> {
  try {
    const myCarIdx = entry.field?.myCarIdx ?? null;
    return {
      pits: entry.broadcast.pitReport(),
      averageLapTime: myCarIdx != null ? entry.broadcast.carStats(myCarIdx)?.average ?? null : null,
    };
  } catch (error) {
    console.error('Race Strategist: failed to read the pit report:', error);
    return {};
  }
}

export function readEngineerSnapshot(driverId: number): EngineerSnapshot | null {
  const now = Date.now();
  const entry = live.entries.get(driverId);
  if (!entry || now - entry.receivedAt > STALE_MS) return null;
  return {
    update: entry.update,
    field: entry.field,
    events: entry.events.filter((e) => now - e.at <= EVENTS_KEPT_MS),
    radio: entry.radio.filter((r) => now - r.at <= RADIO_KEPT_MS),
    weatherTrend: entry.update.weather ? weatherTrend(entry.weatherHistory, weatherSample(entry.update.weather, entry.receivedAt)) : null,
    receivedAt: entry.receivedAt,
    ...strategyOf(entry),
  };
}

// The driver's last few seconds of inputs (oldest first) and how long ago they arrived, for Live Radio's workload
// awareness (src/lib/liveRadio/workload.ts); null when the driver isn't live
export function readDriverInputs(driverId: number): { samples: InputSample[]; ageMs: number } | null {
  const entry = live.entries.get(driverId);
  if (!entry) return null;
  return { samples: entry.inputs, ageMs: Math.max(0, Date.now() - entry.receivedAt) };
}

// The collector stopped (closed, or iRacing closed)
export function clearLiveUpdate(userId: number): void {
  live.entries.delete(userId);
}

function watcherCount(driverId: number, now: number): number {
  const viewers = live.viewers.get(driverId);
  if (!viewers) return 0;
  let count = 0;
  for (const [viewerId, at] of viewers) {
    if (now - at > WATCHING_MS) viewers.delete(viewerId);
    else if (viewerId !== driverId) count++;
  }
  return count;
}

// Who this viewer may watch: everyone, or these driver IDs
export async function watchableDrivers(viewer: Pick<User, 'id' | 'role'>): Promise<'all' | Set<number>> {
  if (canSeeAllLaps(viewer.role)) return 'all';
  await ensureUserSchema();
  const rows = await query<{ id: number }>(
    `SELECT user_id AS id FROM racingcoach."LiveRacingWatchers" WHERE watcher_id = $1
     UNION SELECT id FROM racingcoach."Users" WHERE role = $2`,
    [viewer.id, ROLES.coach]
  );
  return new Set([viewer.id, ...rows.map((r) => r.id)]);
}

export type LiveDriver = Omit<LiveUpdate, 'outline' | 'field' | 'inputs'> & {
  userId: number;
  driver: string;
  isMe: boolean;
  // Milliseconds since the collector's last update; offline once past STALE_MS
  ageMs: number;
  offline: boolean;
  // The collector sent an approximate outline of this driver's track (GET /api/live/outline?driver= gives it)
  hasApproximateOutline: boolean;
  // Every car in the driver's session, with the driver's own as myCarIdx; null from collectors that don't send it
  field: LiveField | null;
  // The driver's inputs over the last few seconds, oldest first, the newest sampled ageMs ago; only for the driver
  // asked for (inputsFor), else null
  inputs: InputSample[] | null;
  // How the weather changed over the last few minutes (src/lib/liveWeather.ts), or null without enough of it
  weatherTrend: WeatherTrend | null;
  // The number of the driver's newest race event (readRaceEvents gives them), 0 for none yet
  eventSeq: number;
  // The driver's radio messages of the last few minutes, oldest first, each agoMs old, and the newest's number
  radio: { seq: number; agoMs: number; text: string; from: RadioSpeaker }[];
  radioSeq: number;
};

// The live drivers this viewer may watch, each counted as watched by them, with the inputs of the driver inputsFor
// Who each collector's driver may watch, kept a minute, as live updates come twice a second
const watchableCache = new Map<number, { allowed: 'all' | Set<number>; until: number }>();

// The other RacingCoach.app drivers in the driver's own session, by car index, in the colors the driver's own Live
// Racing page gives them (watchedDriverColors over the drivers they may watch), for the collector's Live Racing tab
// (DriverColors.cs). Unlike readLiveDrivers, it doesn't count the driver as watching anyone.
export async function racingCoachCars(user: Pick<User, 'id' | 'role'>): Promise<{ idx: number; color: string }[]> {
  const now = Date.now();
  expire(now);
  const mine = live.entries.get(user.id)?.field;
  if (!mine || mine.subSessionId <= 0) return [];
  let cached = watchableCache.get(user.id);
  if (!cached || cached.until < now) {
    cached = { allowed: await watchableDrivers(user), until: now + 60_000 };
    watchableCache.set(user.id, cached);
    for (const [id, c] of watchableCache) if (c.until < now) watchableCache.delete(id);
  }
  const allowed = cached.allowed;
  const visible = [...live.entries.values()].filter((e) => e.userId === user.id || allowed === 'all' || allowed.has(e.userId));
  const colors = watchedDriverColors(visible.map((e) => ({ userId: e.userId, isMe: e.userId === user.id })));
  return visible
    .filter((e) => e.userId !== user.id && e.field?.subSessionId === mine.subSessionId && e.field.myCarIdx != null && e.field.myCarIdx !== mine.myCarIdx)
    .map((e) => ({ idx: e.field!.myCarIdx!, color: colors.get(e.userId)! }));
}

export async function readLiveDrivers(viewer: Pick<User, 'id' | 'role'>, inputsFor?: number | null): Promise<LiveDriver[]> {
  const now = Date.now();
  expire(now);
  if (live.entries.size === 0) return [];
  const allowed = await watchableDrivers(viewer);
  const drivers: LiveDriver[] = [];
  for (const entry of live.entries.values()) {
    if (allowed !== 'all' && !allowed.has(entry.userId)) continue;
    let viewers = live.viewers.get(entry.userId);
    if (!viewers) live.viewers.set(entry.userId, (viewers = new Map()));
    viewers.set(viewer.id, now);
    const ageMs = now - entry.receivedAt;
    drivers.push({
      ...entry.update,
      userId: entry.userId,
      driver: entry.driver,
      isMe: entry.userId === viewer.id,
      ageMs,
      offline: ageMs > STALE_MS,
      hasApproximateOutline: !!entry.outline,
      field: entry.field,
      inputs: entry.userId === inputsFor ? entry.inputs : null,
      weatherTrend: entry.update.weather ? weatherTrend(entry.weatherHistory, weatherSample(entry.update.weather, entry.receivedAt)) : null,
      eventSeq: entry.eventSeq,
      radio: entry.radio
        .filter((r) => now - r.at <= RADIO_KEPT_MS)
        .map((r) => ({ seq: r.seq, agoMs: now - r.at, text: r.text, from: r.from })),
      radioSeq: entry.radioSeq,
    });
  }
  return drivers.sort((a, b) => Number(b.isMe) - Number(a.isMe) || a.driver.localeCompare(b.driver));
}

export type DriverMessageStatus = 'queued' | 'notLive' | 'notAllowed' | 'collectorTooOld' | 'tooMany';

// Whether this viewer may message the driver now ('queued' when they may), checked before a voice message is turned
// into text so a refused one costs nothing
export async function checkDriverMessage(viewer: Pick<User, 'id' | 'role'>, driverId: number): Promise<DriverMessageStatus> {
  const now = Date.now();
  expire(now);
  const allowed = await watchableDrivers(viewer);
  if (allowed !== 'all' && !allowed.has(driverId)) return 'notAllowed';
  const entry = live.entries.get(driverId);
  if (!entry || now - entry.receivedAt > STALE_MS) return 'notLive';
  if (!entry.update.acceptsMessages) return 'collectorTooOld';
  entry.messages = entry.messages.filter((m) => now - m.at <= MESSAGE_EXPIRE_MS);
  if (now - (messagedAt.get(viewer.id) ?? 0) < MESSAGE_INTERVAL_MS || entry.messages.length >= MAX_QUEUED_MESSAGES) {
    return 'tooMany';
  }
  return 'queued';
}

// A watcher's message to a live driver, said by their collector in the driver's In-Car AI Coach voice once its next
// update arrives (within a second in the car, a few seconds otherwise). With wav (the watcher spoke it, from the
// Live Racing page's Hold to Talk), collectors that take voice messages play the recording instead, and older ones
// say the text.
export async function queueDriverMessage(
  viewer: Pick<User, 'id' | 'role' | 'userName'>,
  driverId: number,
  text: string,
  wav?: Buffer
): Promise<DriverMessageStatus> {
  const status = await checkDriverMessage(viewer, driverId);
  if (status !== 'queued') return status;
  const now = Date.now();
  const entry = live.entries.get(driverId)!;
  messagedAt.set(viewer.id, now);
  let audioId: string | null = null;
  if (wav) {
    for (const [id, voice] of voiceMessages) if (now - voice.at > MESSAGE_EXPIRE_MS) voiceMessages.delete(id);
    audioId = randomUUID();
    voiceMessages.set(audioId, { driverId, wav, at: now });
  }
  entry.messages.push({ from: viewer.userName, text: text.slice(0, MAX_MESSAGE_CHARS), at: now, audioId });
  return 'queued';
}

// A watcher's voice message for this driver's collector to play, or null once it's gone (or isn't theirs)
export function readVoiceMessage(driverId: number, audioId: string): Buffer | null {
  const voice = voiceMessages.get(audioId);
  if (!voice || voice.driverId !== driverId || Date.now() - voice.at > MESSAGE_EXPIRE_MS) return null;
  return voice.wav;
}

// What the Race Announcers know about a driver's session when an event happens
export type RaceEventContext = {
  driver: string;
  track: string;
  car: string;
  sessionType: string | null;
  sessionName: string | null;
  lap: number | null;
  lapsTotal: number | null;
  lapsRemain: number | null;
  timeRemain: number | null;
  position: number | null;
  carsInSession: number | null;
  lastLapTime: number | null;
  bestLapTime: number | null;
  incidents: number | null;
  // The first few cars in the running order
  leaders: { position: number; name: string; car: string | null }[];
  // The car each driver in the session is in, by their name, for the cars of the drivers in its events
  carsByDriver: Record<string, string>;
  // The weather now and how it changed over the last few minutes (for the outlook), and the driver's tires: null
  // when the collector didn't send them
  weather: z.infer<typeof weatherSchema> | null;
  weatherTrend: WeatherTrend | null;
  tire: FittedTire | null;
  // The simulator the collector read (none means iRacing), for what the broadcast's data can support
  simulator?: 'iracing' | 'acc' | 'ac';
  // The followed car's fuel (liters, and per green lap) and damage as the collector sent them, for the Trackside &
  // Pit Lane Reporter's estimates (src/lib/reporter/desk.ts); absent when not sent
  fuel?: { level: number | null; perLap: number | null; pct: number | null };
  damage?: z.infer<typeof liveUpdateSchema>['damage'] | null;
};

type SlowCar = { driver: string; place: string | null };

async function slowCarsForCommentary(u: UpdateState, field: LiveField | null, driver: string): Promise<SlowCar[]> {
  const track = u.trackKey ? findTrackByKey(await readTracks(), u.trackKey) : undefined;
  const areas = track?.areas ?? [];
  const slow: SlowCar[] = [];
  // Ten mph in m/s. Use measured speed for the collector car, and lap fractions per second for the field.
  const limit = 4.4704;
  if (u.onTrack && u.onPitRoad === false && u.speed != null && u.speed < limit && u.pct != null) {
    const mine = field?.cars.find((car) => car.idx === field.myCarIdx);
    slow.push({ driver: mine?.details?.name ?? driver, place: trackPlace(areas, u.pct) });
  }
  for (const car of field?.cars ?? []) {
    if (car.idx === field?.myCarIdx || car.onPitRoad !== false || car.pct == null || car.rate == null || !car.details?.name) continue;
    if (car.rate === 0 || (track?.lengthFeet && car.rate * track.lengthFeet * 0.3048 < limit)) {
      slow.push({ driver: car.details.name, place: trackPlace(areas, car.pct) });
    }
  }
  return slow;
}

// A live driver's race events newer than after (their numbers), and their session as it is now, if this viewer may
// watch them; null when they're not live or can't be watched
export async function readRaceEvents(
  viewer: Pick<User, 'id' | 'role'>,
  driverId: number,
  after: number
): Promise<{ events: NumberedRaceEvent[]; seq: number; context: RaceEventContext; broadcast: BroadcastTracker; sessionKey: string; slowCars: () => Promise<SlowCar[]> } | null> {
  const now = Date.now();
  expire(now);
  const entry = live.entries.get(driverId);
  if (!entry || now - entry.receivedAt > STALE_MS) return null;
  const allowed = await watchableDrivers(viewer);
  if (allowed !== 'all' && !allowed.has(driverId)) return null;
  const u = entry.update;
  const positive = (n: number | null | undefined) => (n != null && n > 0 ? n : null);
  const leaders = (entry.field?.cars ?? [])
    .filter((c) => c.position != null && c.details)
    .sort((a, b) => a.position! - b.position!)
    .slice(0, 5)
    .map((c) => ({ position: c.position!, name: c.details!.name, car: c.details!.car ?? null }));
  const carsByDriver: Record<string, string> = {};
  for (const c of entry.field?.cars ?? []) {
    if (c.details?.car) carsByDriver[c.details.name] = c.details.car;
  }
  const events = entry.events.filter((e) => e.seq > after &&
    (e.event.type !== 'sessionFastestLap' || e.event.lapTime === entry.broadcast.sessionBestTime));
  const areas = events.some((e) => e.event.type === 'nearbyIncident')
    ? (findTrackByKey(await readTracks(), u.trackKey)?.areas ?? [])
    : [];
  return {
    events: events.map((e) =>
      e.event.type === 'nearbyIncident' ? { ...e, event: { ...e.event, place: trackPlace(areas, e.event.pct) } } : e
    ),
    seq: entry.eventSeq,
    slowCars: () => slowCarsForCommentary(u, entry.field, entry.driver),
    broadcast: entry.broadcast,
    sessionKey: entry.broadcastSession,
    context: {
      driver: entry.driver,
      track: u.track,
      car: u.car,
      sessionType: u.sessionType ?? null,
      sessionName: u.sessionName ?? null,
      lap: positive(u.lap),
      lapsTotal: u.sessionLapsTotal ?? null,
      lapsRemain: u.sessionLapsRemain ?? null,
      timeRemain: u.sessionTimeRemain ?? null,
      position: positive(u.position),
      carsInSession: entry.field?.cars.length ?? null,
      lastLapTime: positive(u.lastLapTime),
      bestLapTime: positive(u.bestLapTime),
      incidents: u.incidents ?? null,
      leaders,
      carsByDriver,
      weather: u.weather ?? null,
      weatherTrend: entryTrend(entry),
      tire: fittedTire(u.tires),
      simulator: u.simulator ?? 'iracing',
      fuel: { level: u.fuelLevel ?? null, perLap: u.fuelPerLap ?? null, pct: u.fuelLevelPct ?? null },
      damage: u.damage ?? null,
    },
  };
}

// The iRacing subsession and car a live driver is in (null offline or unknown), for live video: whose OBS stream shows
// the session a TV follows (src/lib/liveVideo/broadcastSourceRuntime.ts)
export function liveSessionOf(driverId: number): { subSessionId: number | null; carIdx: number | null } | null {
  const entry = live.entries.get(driverId);
  if (!entry || Date.now() - entry.receivedAt > STALE_MS) return null;
  const sub = entry.field?.subSessionId;
  return { subSessionId: sub && sub > 0 ? sub : null, carIdx: entry.field?.myCarIdx ?? null };
}

// A driver's approximate outline of the track with this key, if this viewer may watch them
export async function readApproximateOutline(
  viewer: Pick<User, 'id' | 'role'>,
  driverId: number,
  trackKey: string
): Promise<TrackOutline | null> {
  const entry = live.entries.get(driverId);
  if (!entry?.outline || entry.outlineTrackKey !== trackKey.toLowerCase()) return null;
  const allowed = await watchableDrivers(viewer);
  return allowed === 'all' || allowed.has(driverId) ? entry.outline : null;
}

export type LiveWatcher = { id: number; userName: string; emailAddress: string };

// The accounts this driver lets watch them
export async function readWatchers(driverId: number): Promise<LiveWatcher[]> {
  await ensureUserSchema();
  const rows = await query<{ id: number; user_name: string; email_address: string }>(
    `SELECT u.id, u.user_name, u.email_address FROM racingcoach."LiveRacingWatchers" w
     JOIN racingcoach."Users" u ON u.id = w.watcher_id
     WHERE w.user_id = $1 ORDER BY lower(u.user_name)`,
    [driverId]
  );
  return rows.map((r) => ({ id: r.id, userName: r.user_name, emailAddress: r.email_address }));
}

// The drivers who let this account watch them
export async function readSharedWithMe(viewerId: number): Promise<{ id: number; userName: string }[]> {
  await ensureUserSchema();
  const rows = await query<{ id: number; user_name: string }>(
    `SELECT u.id, u.user_name FROM racingcoach."LiveRacingWatchers" w
     JOIN racingcoach."Users" u ON u.id = w.user_id
     WHERE w.watcher_id = $1 ORDER BY lower(u.user_name)`,
    [viewerId]
  );
  return rows.map((r) => ({ id: r.id, userName: r.user_name }));
}

// Lets the account with this email address watch the driver
export async function addWatcher(
  driverId: number,
  emailAddress: string
): Promise<{ status: 'added' | 'already' | 'self' | 'notFound'; watcher?: LiveWatcher }> {
  await ensureUserSchema();
  const [target] = await query<{ id: number; user_name: string; email_address: string }>(
    'SELECT id, user_name, email_address FROM racingcoach."Users" WHERE lower(email_address) = lower($1) LIMIT 1',
    [emailAddress.trim()]
  );
  if (!target) return { status: 'notFound' };
  if (target.id === driverId) return { status: 'self' };
  const watcher = { id: target.id, userName: target.user_name, emailAddress: target.email_address };
  const inserted = await query(
    `INSERT INTO racingcoach."LiveRacingWatchers" (user_id, watcher_id) VALUES ($1, $2)
     ON CONFLICT DO NOTHING RETURNING watcher_id`,
    [driverId, target.id]
  );
  return { status: inserted.length > 0 ? 'added' : 'already', watcher };
}

export async function removeWatcher(driverId: number, watcherId: number): Promise<void> {
  await ensureUserSchema();
  await query('DELETE FROM racingcoach."LiveRacingWatchers" WHERE user_id = $1 AND watcher_id = $2', [driverId, watcherId]);
}

// The account behind a collector's live update, cached a minute (the name and role shown with its position)
type LiveUser = Pick<User, 'id' | 'userName' | 'role' | 'membershipLevel' | 'preferredLanguage'>;
const recentUsers = new Map<number, { user: LiveUser; until: number }>();
export async function liveUser(
  userId: number
): Promise<LiveUser | null> {
  const cached = recentUsers.get(userId);
  if (cached && cached.until > Date.now()) return cached.user;
  const user = await getUserById(userId);
  if (!user) {
    recentUsers.delete(userId);
    return null;
  }
  const entry = { id: user.id, userName: user.userName, role: user.role, membershipLevel: user.membershipLevel, preferredLanguage: user.preferredLanguage };
  recentUsers.set(userId, { user: entry, until: Date.now() + 60_000 });
  return entry;
}
