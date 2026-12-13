// How cars move round the 3D Virtual Circuit (docs/virtual-circuit.md). Pure; tested by scripts/virtual-circuit.test.mjs.
//
// Live: the Live Racing page's cars (LapDistPct, speed or pace round the lap, when sampled), moved on between the
// page's once-a-second updates at their last pace and eased to where each update puts them: the same rules as the 2D
// and deck.gl maps (useLiveCarPositions), but stepped from a render loop into a Map, so the scene never re-renders
// React per frame. Live telemetry has only each car's place round the lap: every car is drawn on the track line
// (no lateral position, steering or attitude is invented), pointing along it and pitched with the road.
//
// Demo: no live session. A speed for every meter of the lap from the line's curvature (a cornering grip, braking and
// acceleration of a GT3-like car), and simulated cars round it, each a function of time alone, so seeking is free.
// Everything from it is labelled simulated.

import type { TrackLine } from './centerline.ts';

export type LiveCarInput = import('./visionDirector.ts').RaceContext & {
  id: string;
  pct: number | null;
  speed: number; // m/s
  rate?: number | null; // laps per second
  sampledAt: number; // ms, the same clock as `now`
  moving: boolean;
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
export function speedProfile(line: TrackLine, car = DEMO_CAR): SpeedProfile {
  const n = line.samples.length;
  const distances = line.samples.map((sample, index) => (line.samples[index + 1]?.s ?? line.length) - sample.s);
  const speeds = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    // Curvature over a little more than the line's own, so one noisy sample doesn't stop the car
    let c = 0;
    for (let j = -2; j <= 2; j++) c = Math.max(c, Math.abs(line.samples[(k + j + n) % n].curvature));
    speeds[k] = Math.min(car.topSpeed, c > 1e-6 ? Math.sqrt((car.lateralG * G) / c) : car.topSpeed);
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

export type DemoCar = { id: string; number: number; name: string; color: string; carKey: string | null; carName: string; pace: number; start: number };
export type DemoPosition = { id: string; pct: number; speed: number; lap: number; brake: number };

// Where every demo car is `seconds` into the demo: car j is `start` seconds of lap behind the leader at the start and
// laps at `pace` (1 the profile's lap time, 0.99 1% slower)
export function demoPositions(profile: SpeedProfile, cars: DemoCar[], seconds: number): DemoPosition[] {
  const n = profile.times.length;
  return cars.map((car) => {
    const elapsed = Math.max(0, seconds * car.pace - car.start + profile.lapTime);
    const lap = Math.floor(elapsed / profile.lapTime);
    const into = elapsed - lap * profile.lapTime;
    // The sample whose time is just before `into`
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (profile.times[mid] <= into) lo = mid;
      else hi = mid - 1;
    }
    const t0 = profile.times[lo];
    const t1 = lo + 1 < n ? profile.times[lo + 1] : profile.lapTime;
    const f = t1 > t0 ? Math.min(1, (into - t0) / (t1 - t0)) : 0;
    const s0 = profile.speeds[lo];
    const s1 = profile.speeds[(lo + 1) % n];
    const distanceFraction = f * (2 * s0 + (s1 - s0) * f) / (s0 + s1);
    const brake = Math.min(1, Math.max(0, (s0 - s1) / (t1 - t0) / 12));
    return { id: car.id, pct: (lo + distanceFraction) / n, speed: (s0 + (s1 - s0) * f) * car.pace, lap, brake };
  });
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
  }));
}
