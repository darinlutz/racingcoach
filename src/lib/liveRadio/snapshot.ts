import type { EngineerSnapshot, FieldCar } from '../liveRacing';
import { readEngineerSnapshot, trackPlace } from '../liveRacing';
import { sessionFlag } from '../raceFlags';
import { fuelPlan, pitLoss } from '../raceStrategy';
import { strategyInput } from '../raceStrategist';
import { readTracks, type FocusArea } from '../tracks';
import { speedFromMetersPerSecond, SPEED_UNIT, temperatureFromCelsius, TEMPERATURE_UNIT, type Units } from '../units';
import { radioProfile, type RadioProfile } from './rules';

// The Race Intelligence snapshot Live Radio works from (docs/live-radio.md): the driver's own live session as the
// collector last sent it, read from this server's memory (readEngineerSnapshot, src/lib/liveRacing.ts), never the
// database, so a tool answers in well under a millisecond after the first read of a track's focus areas. Every value is
// what the collector measured, or worked out from measurements and marked estimated; what the simulator doesn't send is
// null, never 0 or a guess. Amounts are in the driver's Preferred Units with the unit named.

// The live update counts as stale after this long (the collector sends twice a second in the car, every 5 s out of it)
export const STALE_AFTER_MS = 6_000;
const LITERS_PER_GALLON = 3.78541;
const TRACKS_CACHE_MS = 60_000;

const tracksCache = globalThis as unknown as { liveRadioTracks?: { at: number; areas: Map<string, FocusArea[]> } };

// The track's focus areas, kept a minute so a tool never waits on the database twice in a row
async function focusAreas(trackKey: string | null | undefined): Promise<FocusArea[]> {
  if (!trackKey) return [];
  const now = Date.now();
  let cache = tracksCache.liveRadioTracks;
  if (!cache || now - cache.at > TRACKS_CACHE_MS) {
    try {
      const tracks = await readTracks();
      cache = tracksCache.liveRadioTracks = { at: now, areas: new Map(tracks.map((t) => [t.key.toLowerCase(), t.areas])) };
    } catch (error) {
      console.error('Live Radio: could not read Track Data:', error);
      return cache?.areas.get(trackKey.trim().toLowerCase()) ?? [];
    }
  }
  return cache.areas.get(trackKey.trim().toLowerCase()) ?? [];
}

export type Neighbour = {
  driver: string | null;
  number: string | null;
  classPosition: number | null;
  // Seconds on the road from the live timing (races, same lap), else the difference of best laps (+ slower than you)
  gapSeconds: number | null;
  gapFrom: 'liveTiming' | 'bestLaps' | null;
  lastLap: number | null;
  bestLap: number | null;
  onPitRoad: boolean;
};

export type RadioSnapshot = {
  live: boolean;
  // When the collector's update arrived, and how old it is now
  receivedAt: string | null;
  ageMs: number | null;
  stale: boolean;
  units: Units;
  simulator: string | null;
  car: string | null;
  track: string | null;
  trackKey: string | null;
  sessionType: string | null;
  sessionName: string | null;
  profile: RadioProfile;
  onTrack: boolean;
  onPitRoad: boolean | null;
  pitLimiter: boolean | null;
  lap: number | null;
  lapsTotal: number | null;
  lapsRemaining: number | null;
  timeRemainingSeconds: number | null;
  position: number | null;
  classPosition: number | null;
  classCars: number | null;
  lastLap: number | null;
  bestLap: number | null;
  deltaToBest: number | null;
  speed: { value: number; unit: string } | null;
  gear: number | null;
  incidents: number | null;
  ahead: Neighbour | null;
  behind: Neighbour | null;
  // Fuel: the level is measured; the use per lap is the collector's average of recent green laps (measured); laps of
  // fuel, laps to go and what's needed are worked out from them (estimated)
  fuel: {
    unit: string;
    level: number;
    perLap: number | null;
    lapsOfFuel: number | null;
    lapsToGo: number | null;
    lapsToGoFrom: 'laps' | 'time' | null;
    neededToFinish: number | null;
    short: number | null;
    stopsNeeded: number | null;
    addNowToFinish: number | null;
    latestStopInLaps: number | null;
    earliestOneStopInLaps: number | null;
    estimated: string[];
  } | null;
  pitLoss: { seconds: number; from: 'own' | 'class' | 'field'; stops: number } | null;
  weather: {
    trackTemp: { value: number; unit: string } | null;
    airTemp: { value: number; unit: string } | null;
    rainPct: number | null;
    declaredWet: boolean | null;
    trackWetness: number | null;
    trend: { trackTempPerMinutes: number | null; minutes: number; rain: 'heavier' | 'easing' | null } | null;
  } | null;
  flag: { flag: string; waving: boolean; notes: string[]; driverFlags: string[] } | null;
  // The focus area the car is in (or between two), by Track Data's names; null without them
  corner: string | null;
  setup: { name: string | null; fixed: boolean | null; brakeBias: number | null } | null;
  recentEvents: { secondsAgo: number; type: string; text: string }[];
};

const lapSeconds = (s: number | null | undefined) => (s != null && s > 0 ? Math.round(s * 1000) / 1000 : null);
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

function fuelIn(liters: number, units: Units) {
  return units === 'metric' ? round(liters, 1) : round(liters / LITERS_PER_GALLON, 2);
}

function neighbour(me: FieldCar, car: FieldCar | undefined, isRace: boolean): Neighbour | null {
  if (!car) return null;
  let gapSeconds: number | null = null;
  let gapFrom: Neighbour['gapFrom'] = null;
  if (isRace && me.f2Time != null && car.f2Time != null && (me.lapsDone ?? 0) === (car.lapsDone ?? 0)) {
    gapSeconds = round(Math.abs(me.f2Time - car.f2Time), 2);
    gapFrom = 'liveTiming';
  } else if (!isRace && me.bestLapTime && car.bestLapTime) {
    gapSeconds = round(car.bestLapTime - me.bestLapTime, 3);
    gapFrom = 'bestLaps';
  }
  return {
    driver: car.details?.name ?? null,
    number: car.details?.number ?? null,
    classPosition: car.classPosition ?? car.position ?? null,
    gapSeconds,
    gapFrom,
    lastLap: lapSeconds(car.lastLapTime),
    bestLap: lapSeconds(car.bestLapTime),
    onPitRoad: !!car.onPitRoad,
  };
}

function eventText(e: EngineerSnapshot['events'][number]['event']): string | null {
  switch (e.type) {
    case 'lapComplete':
      return `lap completed in ${e.lapTime.toFixed(3)} s${e.newBest ? ', a new best' : ''}`;
    case 'pitEntry':
      return 'entered pit road';
    case 'pitExit':
      return 'left pit road';
    case 'offTrack':
      return 'went off track';
    case 'incident':
      return `${e.added}x incident, ${e.total}x in all`;
    case 'positionGained':
      return `gained P${e.to} from P${e.from}${e.passed ? `, passing ${e.passed}` : ''}`;
    case 'positionLost':
      return `lost P${e.from}, now P${e.to}${e.passedBy ? `, passed by ${e.passedBy}` : ''}`;
    default:
      return null;
  }
}

export function snapshotFrom(engineer: EngineerSnapshot | null, units: Units, areas: FocusArea[], now = Date.now()): RadioSnapshot {
  if (!engineer) {
    return {
      live: false, receivedAt: null, ageMs: null, stale: true, units, simulator: null, car: null, track: null, trackKey: null,
      sessionType: null, sessionName: null, profile: 'none', onTrack: false, onPitRoad: null, pitLimiter: null, lap: null,
      lapsTotal: null, lapsRemaining: null, timeRemainingSeconds: null, position: null, classPosition: null, classCars: null,
      lastLap: null, bestLap: null, deltaToBest: null, speed: null, gear: null, incidents: null, ahead: null, behind: null,
      fuel: null, pitLoss: null, weather: null, flag: null, corner: null, setup: null, recentEvents: [],
    };
  }
  const u = engineer.update;
  const isRace = u.sessionType?.toLowerCase() === 'race';
  const ageMs = Math.max(0, now - engineer.receivedAt);
  const field = engineer.field;
  const me = field?.cars.find((c) => c.idx === field.myCarIdx);
  let ahead: Neighbour | null = null;
  let behind: Neighbour | null = null;
  let classCars: number | null = null;
  if (field && me) {
    const myClass = me.details?.carClass ?? null;
    const sameClass = field.cars.filter((c) => (c.details?.carClass ?? null) === myClass && c.idx !== me.idx);
    classCars = sameClass.length + 1;
    const myPos = me.classPosition ?? me.position;
    if (myPos != null) {
      const at = (pos: number) => sameClass.find((c) => (c.classPosition ?? c.position) === pos);
      ahead = neighbour(me, at(myPos - 1), isRace);
      behind = neighbour(me, at(myPos + 1), isRace);
    }
  }
  const input = strategyInput(engineer);
  const plan = u.fuelLevel != null ? fuelPlan(input) : null;
  const loss = pitLoss(input);
  const flag = sessionFlag(u.sessionFlags, u.sessionState);
  const w = u.weather;
  const temp = (c: number | null | undefined) => (c != null ? { value: round(temperatureFromCelsius(c, units)), unit: TEMPERATURE_UNIT[units] } : null);
  const trend = engineer.weatherTrend;
  return {
    live: true,
    receivedAt: new Date(engineer.receivedAt).toISOString(),
    ageMs,
    stale: ageMs > STALE_AFTER_MS,
    units,
    simulator: u.simulator ?? 'iracing',
    car: u.car,
    track: u.track,
    trackKey: u.trackKey ?? null,
    sessionType: u.sessionType ?? null,
    sessionName: u.sessionName ?? null,
    profile: radioProfile({ sessionType: u.sessionType, onTrack: u.onTrack }),
    onTrack: u.onTrack,
    onPitRoad: u.onPitRoad ?? null,
    pitLimiter: u.pitLimiterActive ?? null,
    lap: u.lap != null && u.lap >= 0 ? u.lap : null,
    lapsTotal: u.sessionLapsTotal ?? null,
    lapsRemaining: u.sessionLapsRemain ?? null,
    timeRemainingSeconds: u.sessionTimeRemain != null ? Math.round(u.sessionTimeRemain) : null,
    position: u.position || null,
    classPosition: me?.classPosition ?? null,
    classCars,
    lastLap: lapSeconds(u.lastLapTime),
    bestLap: lapSeconds(u.bestLapTime),
    deltaToBest: u.deltaToBest != null && u.onTrack ? round(u.deltaToBest, 2) : null,
    speed: u.speed != null ? { value: Math.round(speedFromMetersPerSecond(u.speed, units)), unit: SPEED_UNIT[units] } : null,
    gear: u.gear ?? null,
    incidents: u.incidents ?? null,
    ahead,
    behind,
    fuel:
      plan && u.fuelLevel != null
        ? {
            unit: units === 'metric' ? 'L' : 'gal',
            level: fuelIn(plan.level, units),
            perLap: plan.perLap != null ? fuelIn(plan.perLap, units) : null,
            lapsOfFuel: plan.lapsOfFuel != null ? round(plan.lapsOfFuel) : null,
            lapsToGo: plan.lapsToGo,
            lapsToGoFrom: plan.lapsToGoFrom,
            neededToFinish: plan.neededToFinish != null ? fuelIn(plan.neededToFinish, units) : null,
            short: plan.short != null ? fuelIn(plan.short, units) : null,
            stopsNeeded: plan.stopsNeeded,
            addNowToFinish: plan.addNowToFinish != null ? fuelIn(plan.addNowToFinish, units) : null,
            latestStopInLaps: plan.latestStopInLaps,
            earliestOneStopInLaps: plan.earliestOneStopInLaps,
            estimated: ['lapsOfFuel', 'lapsToGo', 'neededToFinish', 'short', 'stopsNeeded', 'addNowToFinish', 'latestStopInLaps', 'earliestOneStopInLaps'],
          }
        : null,
    pitLoss: loss ? { seconds: round(loss.seconds), from: loss.from, stops: loss.stops } : null,
    weather: w
      ? {
          trackTemp: temp(w.trackTemp),
          airTemp: temp(w.airTemp),
          rainPct: w.precipitation != null ? Math.round(w.precipitation * 100) : null,
          declaredWet: w.declaredWet ?? null,
          trackWetness: w.wetness ?? null,
          trend: trend
            ? {
                trackTempPerMinutes: trend.trackTemp != null ? round(trend.trackTemp) : null,
                minutes: Math.round(trend.minutes),
                rain: trend.precipitation == null || Math.abs(trend.precipitation) < 0.05 ? null : trend.precipitation > 0 ? 'heavier' : 'easing',
              }
            : null,
        }
      : null,
    flag: flag ? { flag: flag.flag, waving: flag.waving, notes: flag.notes, driverFlags: flag.driverFlags } : null,
    corner: u.onTrack && u.pct != null && areas.length ? trackPlace(areas, u.pct) : null,
    setup: u.setup
      ? { name: u.setup.name ?? null, fixed: u.setup.fixedSession ?? (u.setup.loadType ? u.setup.loadType.toLowerCase() === 'fixed' : null), brakeBias: u.setup.brakeBias ?? null }
      : null,
    recentEvents: engineer.events
      .slice(-8)
      .flatMap(({ at, event }) => {
        const text = eventText(event);
        return text ? [{ secondsAgo: Math.round((now - at) / 1000), type: event.type, text }] : [];
      }),
  };
}

// The driver's own snapshot: only ever the signed-in account's live session
export async function readRadioSnapshot(userId: number, units: Units): Promise<{ snapshot: RadioSnapshot; engineer: EngineerSnapshot | null }> {
  const engineer = readEngineerSnapshot(userId);
  const areas = engineer ? await focusAreas(engineer.update.trackKey) : [];
  return { snapshot: snapshotFrom(engineer, units, areas), engineer };
}
