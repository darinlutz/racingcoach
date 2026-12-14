// How cars move round the 3D Virtual Circuit (docs/virtual-circuit.md). Pure; tested by scripts/virtual-circuit.test.mjs.
//
// Live: the Live Racing page's cars (LapDistPct, speed or pace round the lap, when sampled), moved on between the
// page's once-a-second updates at their last pace and eased to where each update puts them: the same rules as the 2D
// and deck.gl maps (useLiveCarPositions), but stepped from a render loop into a Map, so the scene never re-renders
// React per frame.
//
// Demo: no live session. A speed for every meter of the lap from the line's curvature (a cornering grip, braking and
// acceleration of a GT3-like car), and simulated cars round it, each a function of time alone, so seeking is free.
// Everything from it is labelled simulated.

import type { TrackLine } from './centerline.ts';
import { rangeSpan, withinRange, wrapPct } from './pitRoad.ts';
import type { PitRoadDef } from './types.ts';

export type LiveCarInput = import('./visionDirector.ts').RaceContext & {
  id: string;
  pct: number | null;
  speed: number; // m/s
  rate?: number | null; // laps per second
  sampledAt: number; // ms, the same clock as `now`
  moving: boolean;
  // iRacing's OnPitRoad (CarIdxOnPitRoad for the field): drawn on pit road rather than the track
  onPitRoad?: boolean;
};

const MAX_PREDICT_S = 2;
const EASE_RATE = 5;
const SNAP_DISTANCE = 0.05;
export const wrapDelta = (a: number, b: number) => ((((b - a) % 1) + 1.5) % 1) - 0.5;

// One frame: positions (by car id) moved on to `now`; cars no longer listed (left the session) are dropped
export function stepLivePositions(positions: Map<string, number>, cars: LiveCarInput[], now: number, dt: number, lapMeters: number, velocities = new Map<string, number>()) {
  const seen = new Set<string>();
  const decay = Math.exp(-EASE_RATE * dt);
  for (const car of cars) {
    if (car.pct == null || !Number.isFinite(car.pct)) continue;
    seen.add(car.id);
    const elapsed = Math.min(Math.max((now - car.sampledAt) / 1000, 0), MAX_PREDICT_S);
    const pace = car.rate ?? (lapMeters > 0 ? car.speed / lapMeters : 0);
    const rate = Number.isFinite(pace) ? pace : 0;
    const target = car.moving ? (((car.pct + rate * elapsed) % 1) + 1) % 1 : car.pct;
    const previous = positions.get(car.id);
    const delta = previous == null ? 0 : wrapDelta(previous, target);
    const velocity = car.moving && elapsed < MAX_PREDICT_S ? rate : 0;
    if (previous == null || Math.abs(delta) > SNAP_DISTANCE || dt >= 0.5) {
      positions.set(car.id, target);
      velocities.set(car.id, velocity);
      continue;
    }
    const error = velocity * dt - delta;
    const relative = (velocities.get(car.id) ?? velocity) - velocity;
    const slope = relative + EASE_RATE * error;
    const advance = delta + (error + slope * dt) * decay;
    if (velocity === 0 && (Math.abs(delta) < 1e-7 || Math.abs(advance) >= Math.abs(delta))) {
      positions.set(car.id, target);
      velocities.set(car.id, 0);
      continue;
    }
    const forward = velocity > 0 && advance < 0;
    positions.set(car.id, forward ? previous : (previous + advance + 1) % 1);
    velocities.set(car.id, forward ? 0 : velocity + (relative - EASE_RATE * slope * dt) * decay);
  }
  for (const id of positions.keys()) if (!seen.has(id)) {
    positions.delete(id);
    velocities.delete(id);
  }
}

export type SpeedProfile = {
  speeds: Float32Array; // m/s at each sample
  times: Float64Array; // s from the line to each sample
  lapTime: number; // s
};

const G = 9.81;
export const DEMO_CAR = { topSpeed: 74, lateralG: 2.0, brakingG: 1.8, accelerationG: 0.62, dragAt: 76 };

// A car's speed round the line: limited by grip in corners, then braking into them (backwards pass) and accelerating
// out of them (forwards pass), twice round so the start/finish line joins up
export function speedProfile(line: TrackLine, car = DEMO_CAR, limit?: (index: number) => number): SpeedProfile {
  const n = line.samples.length;
  const distances = line.samples.map((sample, index) => (line.samples[index + 1]?.s ?? line.length) - sample.s);
  const speeds = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    // Curvature over a little more than the line's own, so one noisy sample doesn't stop the car
    let c = 0;
    for (let j = -2; j <= 2; j++) c = Math.max(c, Math.abs(line.samples[(k + j + n) % n].curvature));
    speeds[k] = Math.min(car.topSpeed, c > 1e-6 ? Math.sqrt((car.lateralG * G) / c) : car.topSpeed, limit?.(k) ?? Infinity);
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 2 * n - 1; k >= 0; k--) {
      const i = k % n;
      const next = speeds[(i + 1) % n];
      speeds[i] = Math.min(speeds[i], Math.sqrt(next * next + 2 * car.brakingG * G * distances[i]));
    }
    for (let k = 0; k < 2 * n; k++) {
      const i = k % n;
      const prev = speeds[(i - 1 + n) % n];
      // Less acceleration as the car nears its top speed (drag)
      const a = car.accelerationG * G * Math.max(0.15, 1 - (prev / car.dragAt) ** 2);
      speeds[i] = Math.min(speeds[i], Math.sqrt(prev * prev + 2 * a * distances[(i - 1 + n) % n]));
    }
  }
  const times = new Float64Array(n);
  for (let k = 1; k < n; k++) times[k] = times[k - 1] + (2 * distances[k - 1]) / (speeds[k - 1] + speeds[k]);
  const lapTime = times[n - 1] + (2 * distances[n - 1]) / (speeds[n - 1] + speeds[0]);
  return { speeds, times, lapTime };
}

export type DemoCar = {
  id: string; number: number; name: string; color: string; carKey: string | null; carName: string; pace: number; start: number;
  // Into the pits every this many laps (the pit lap counted), first after `pitPhase` laps; never when unset
  pitEvery?: number;
  pitPhase?: number;
};
export type DemoPosition = { id: string; pct: number; speed: number; lap: number; brake: number; onPitRoad?: boolean };

// A simulated pit stop: a lap through pit road at the pit lane's speed limit, stopping in the middle of the pit lane.
// Its laps (and the ordinary laps of a car that pits) are timed from `origin`, a place well away from pit road, so the
// two kinds of lap join where both go at the same speed
export type DemoPitStops = { pit: PitRoadDef; origin: number; originTime: number; lap: Timeline; pitLap: Timeline };
type Timeline = { speeds: Float32Array; times: Float64Array; lapTime: number; stopIndex: number; stopSeconds: number };

export const PIT_LIMIT = 22.2; // m/s, 80 km/h
const PIT_ROAD_LIMIT = 30; // m/s, entering and leaving
const STOP_SECONDS = 22;

export function demoPitStops(line: TrackLine, pit: PitRoadDef, profile: SpeedProfile, car = DEMO_CAR): DemoPitStops {
  const n = line.samples.length;
  const origin = Math.floor(wrapPct(pit.from + rangeSpan(pit) / 2 + 0.5) * n) % n;
  const laneMiddle = wrapPct(pit.lane.from + rangeSpan(pit.lane) / 2);
  const stop = Math.floor(laneMiddle * n) % n;
  const limited = speedProfile(line, car, (k) => {
    const pct = k / n;
    if (k === stop) return 0;
    return withinRange(pct, pit.lane) ? PIT_LIMIT : withinRange(pct, pit) ? PIT_ROAD_LIMIT : Infinity;
  });
  const meters = line.length / n;
  return {
    pit, origin: origin / n, originTime: profile.times[origin],
    lap: timeline(profile.speeds, origin, -1, 0, meters),
    pitLap: timeline(limited.speeds, origin, (stop - origin + n) % n, STOP_SECONDS, meters),
  };
}

// A lap's speeds and times from `origin` round to it again (samples evenly spaced, `meters` apart), with the stop
function timeline(speeds: Float32Array, origin: number, stopIndex: number, stopSeconds: number, meters: number): Timeline {
  const n = speeds.length;
  const rotated = new Float32Array(n);
  for (let k = 0; k < n; k++) rotated[k] = speeds[(origin + k) % n];
  const times = new Float64Array(n);
  const step = (a: number, b: number) => (2 * meters) / Math.max(0.5, a + b);
  for (let k = 1; k < n; k++) times[k] = times[k - 1] + step(rotated[k - 1], rotated[k]) + (k - 1 === stopIndex ? stopSeconds : 0);
  return { speeds: rotated, times, lapTime: times[n - 1] + step(rotated[n - 1], rotated[0]), stopIndex, stopSeconds };
}

// Where along a lap (samples, fraction of a sample) a car is `into` seconds after starting it, and its speed
function along(profile: { times: Float64Array; speeds: Float32Array; lapTime: number }, into: number, stop?: { index: number; seconds: number }) {
  const n = profile.times.length;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (profile.times[mid] <= into) lo = mid;
    else hi = mid - 1;
  }
  let t0 = profile.times[lo];
  if (stop && lo === stop.index) {
    if (into - t0 <= stop.seconds) return { index: lo, speed: 0, brake: 1 };
    t0 += stop.seconds;
  }
  const t1 = lo + 1 < n ? profile.times[lo + 1] : profile.lapTime;
  const f = t1 > t0 ? Math.min(1, (into - t0) / (t1 - t0)) : 0;
  const s0 = profile.speeds[lo];
  const s1 = profile.speeds[(lo + 1) % n];
  const distanceFraction = s0 + s1 > 0 ? f * (2 * s0 + (s1 - s0) * f) / (s0 + s1) : f;
  // Braking as the deceleration over about 1.2 g
  const brake = t1 > t0 ? Math.min(1, Math.max(0, (s0 - s1) / (t1 - t0) / 12)) : 0;
  return { index: lo + distanceFraction, speed: s0 + (s1 - s0) * f, brake };
}

// Where every demo car is `seconds` into the demo: car j is `start` seconds of lap behind the leader at the start and
// laps at `pace` (1 the profile's lap time, 0.99 1% slower); a car with `pitEvery` stops in the pit lane every so many laps
export function demoPositions(profile: SpeedProfile, cars: DemoCar[], seconds: number, pits?: DemoPitStops | null): DemoPosition[] {
  const n = profile.times.length;
  return cars.map((car) => {
    const elapsed = Math.max(0, seconds * car.pace - car.start + profile.lapTime);
    if (pits && car.pitEvery && car.pitEvery > 1) return pittingPosition(car, elapsed, pits, n);
    const lap = Math.floor(elapsed / profile.lapTime);
    const at = along(profile, elapsed - lap * profile.lapTime);
    return { id: car.id, pct: at.index / n, speed: at.speed * car.pace, lap, brake: at.brake };
  });
}

function pittingPosition(car: DemoCar, elapsed: number, pits: DemoPitStops, n: number): DemoPosition {
  const every = car.pitEvery!;
  const phase = (car.pitPhase ?? 0) % every;
  const cycle = (every - 1) * pits.lap.lapTime + pits.pitLap.lapTime;
  // Seconds since the car last passed the origin (a lap is added so it's never negative, taken off below), its laps
  // counted from there; the pit lap is the last of each cycle, `phase` laps later for this car
  const fromOrigin = elapsed + pits.lap.lapTime - pits.originTime + phase * pits.lap.lapTime;
  const cycles = Math.floor(fromOrigin / cycle);
  let into = fromOrigin - cycles * cycle;
  const ordinary = Math.min(every - 1, Math.floor(into / pits.lap.lapTime));
  into -= ordinary * pits.lap.lapTime;
  const pitLap = ordinary === every - 1;
  const timing = pitLap ? pits.pitLap : pits.lap;
  const at = along(timing, into, pitLap ? { index: timing.stopIndex, seconds: timing.stopSeconds } : undefined);
  // Laps counted from the start/finish line, like every other car
  const absolute = cycles * every + ordinary + pits.origin + at.index / n - 1 - phase;
  const lap = Math.floor(absolute);
  const pct = wrapPct(absolute - lap);
  return { id: car.id, pct, speed: at.speed * car.pace, lap, brake: at.brake, onPitRoad: pitLap && withinRange(pct, pits.pit) };
}

// The demo field: GT3 cars by iRacing car folder, so an approved 3D model is shown where there is one (the generic
// car otherwise). Names are placeholders, never real drivers
const DEMO_FIELD: [string, string, string][] = [
  ['ferrari296gt3', 'Ferrari 296 GT3', '#e11d48'],
  ['porsche992rgt3', 'Porsche 911 GT3 R (992)', '#f8fafc'],
  ['bmwm4gt3', 'BMW M4 GT3', '#2563eb'],
  ['mercedesamgevogt3', 'Mercedes-AMG GT3 2020', '#94a3b8'],
  ['mclaren720sgt3', 'McLaren 720S GT3 EVO', '#f97316'],
  ['lamborghinievogt3', 'Lamborghini Huracán GT3 EVO', '#84cc16'],
  ['amvantageevogt3', 'Aston Martin Vantage GT3 EVO', '#059669'],
  ['audir8lmsevo2gt3', 'Audi R8 LMS EVO II GT3', '#dc2626'],
  ['fordmustanggt3', 'Ford Mustang GT3', '#1d4ed8'],
  ['acuransxevo22gt3', 'Acura NSX GT3 EVO 22', '#facc15'],
  ['chevyvettez06rgt3', 'Chevrolet Corvette Z06 GT3.R', '#eab308'],
  ['ferrarievogt3', 'Ferrari 488 GT3 Evo 2020', '#a855f7'],
];

export function demoField(count = 12, seed = 3): DemoCar[] {
  let s = seed;
  const rand = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  return DEMO_FIELD.slice(0, Math.max(1, Math.min(count, DEMO_FIELD.length))).map(([carKey, carName, color], j) => ({
    id: `demo:${j + 1}`,
    number: [7, 911, 31, 4, 59, 63, 23, 6, 64, 93, 3, 14][j],
    name: `Sim ${String(j + 1).padStart(2, '0')}`,
    color,
    carKey,
    carName,
    // Within about half a percent of each other, so the field stays together and passes now and then
    pace: 0.995 + rand() * 0.006,
    start: j * (1.4 + rand() * 0.9),
    // A third of the field stops in the pits every 4 laps, at different times
    ...(j % 3 === 1 ? { pitEvery: 4, pitPhase: j % 4 } : {}),
  }));
}
