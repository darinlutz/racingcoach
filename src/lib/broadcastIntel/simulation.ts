import { BroadcastTracker, type TrackerSnapshot } from '../broadcastTracker.ts';
import type { NumberedRaceEvent } from '../liveRacing.ts';
import { SCENARIOS, type Scenario } from './scenarios.ts';

// Simulated races for the Testing Lab and the race simulation tests (docs/broadcast-intelligence.md): cars at their
// own lap times, two updates a second like the collector, through the real BroadcastTracker, with scripted changes
// (pace, pit stops, an off, the weather) at given times. The scenarios are what the brief asked the Lab to offer.
// Pure: no I/O; the names are invented.

export type SimCar = {
  idx: number;
  name: string;
  carClass?: string;
  car?: string;
  lapTime: number;
  progress: number;
  onPitRoad?: boolean;
  offTrack?: boolean;
  stopped?: boolean;
  lastLapTime?: number | null;
  best?: number | null;
};

export const TICK_MS = 500;

export class RaceSim {
  cars: Required<Omit<SimCar, 'car'>>[] & { car?: string }[];
  at: number;
  tracker = new BroadcastTracker();
  seq = 0;
  events: NumberedRaceEvent[] = [];
  weather: { wet: boolean } | null = null;
  constructor(
    cars: SimCar[],
    public opts: { lapsTotal: number | null; myCarIdx: number; state: number; sessionType: string; timeRemain: number | null; start: number }
  ) {
    this.cars = cars.map((c) => ({ carClass: 'GT3', onPitRoad: false, offTrack: false, stopped: false, lastLapTime: null, best: null, ...c })) as RaceSim['cars'];
    this.at = opts.start;
  }
  car(idx: number) {
    return this.cars.find((c) => c.idx === idx)!;
  }
  snapshot(): TrackerSnapshot {
    const ranked = <T extends { progress: number }>(list: T[]) => [...list].sort((a, b) => b.progress - a.progress);
    const overall = ranked(this.cars);
    return {
      at: this.at,
      sessionType: this.opts.sessionType,
      sessionState: this.opts.state,
      lapsTotal: this.opts.lapsTotal,
      timeRemain: this.opts.timeRemain,
      myCarIdx: this.opts.myCarIdx,
      hasWeather: this.weather !== null,
      wet: this.weather?.wet ?? false,
      cars: this.cars.map((c) => ({
        idx: c.idx,
        name: c.name,
        number: String(c.idx + 1),
        car: (c as { car?: string }).car ?? 'Porsche 911 GT3 R (992)',
        carClass: c.carClass,
        pct: ((c.progress % 1) + 1) % 1,
        lap: Math.floor(c.progress),
        lapsDone: Math.floor(c.progress),
        rate: c.stopped ? 0.0005 : c.onPitRoad ? 1 / (c.lapTime * 4) : 1 / c.lapTime,
        position: overall.indexOf(c) + 1,
        classPosition: ranked(this.cars.filter((o) => o.carClass === c.carClass)).indexOf(c) + 1,
        onPitRoad: c.onPitRoad,
        offTrack: c.offTrack,
        lastLapTime: c.lastLapTime,
        bestLapTime: c.best,
      })),
    };
  }
  run(ms: number): NumberedRaceEvent[] {
    const found: NumberedRaceEvent[] = [];
    for (let t = 0; t < ms; t += TICK_MS) {
      this.at += TICK_MS;
      if (this.opts.timeRemain != null) this.opts.timeRemain = Math.max(0, this.opts.timeRemain - TICK_MS / 1000);
      for (const c of this.cars) {
        const before = Math.floor(c.progress);
        const speed = c.stopped ? 0.0005 : c.onPitRoad ? 1 / (c.lapTime * 4) : 1 / c.lapTime;
        c.progress += (speed * TICK_MS) / 1000;
        if (Math.floor(c.progress) > before) {
          c.lastLapTime = Math.round((c.lapTime + (c.idx % 3) * 0.05) * 1000) / 1000;
          c.best = c.best === null ? c.lastLapTime : Math.min(c.best, c.lastLapTime);
        }
      }
      for (const event of this.tracker.update(this.snapshot())) {
        const n = { seq: ++this.seq, at: this.at, event } as NumberedRaceEvent;
        this.events.push(n);
        found.push(n);
      }
    }
    return found;
  }
}

const NAMES = ['Lena Moretti', 'Owen Hale', 'Ada Okafor', 'Nils Lindqvist', 'Bence Varga', 'Riku Sato', 'Tomás Duarte', 'Jonas Brandt', 'Inés Reyes', 'Petr Novak', 'Marek Kowalski', 'Chloé Laurent'];
const CARS = ['Porsche 911 GT3 R (992)', 'Ferrari 296 GT3', 'BMW M4 GT3', 'McLaren 720S GT3 EVO', 'Mercedes-AMG GT3 2020', 'Audi R8 LMS EVO II GT3'];

export const field = (n: number, gapLaps = 0.012, lapTime = 100): SimCar[] =>
  Array.from({ length: n }, (_, i) => ({ idx: i, name: NAMES[i % NAMES.length], car: CARS[i % CARS.length], lapTime: lapTime + i * 0.05, progress: 1 - i * gapLaps }));

// A step: run this long, then change the race
export type Step = { ms: number; change?: (sim: RaceSim) => void };

export { SCENARIOS, type Scenario };

export type ScenarioRun = { sim: RaceSim; steps: Step[]; listenerIdx: number };

// Each scenario's race and its script; start is the simulated clock's epoch ms
export function buildScenario(s: Scenario, start = Date.UTC(2026, 11, 8, 18)): ScenarioRun {
  const sim = (cars: SimCar[], o: Partial<RaceSim['opts']> = {}) => new RaceSim(cars, { lapsTotal: 20, myCarIdx: 3, state: 4, sessionType: 'Race', timeRemain: null, start, ...o });
  switch (s) {
    case 'raceStart': {
      const r = sim(field(10, 0.004), { state: 3 });
      return {
        sim: r,
        listenerIdx: 3,
        steps: [
          { ms: 3000, change: (x) => (x.opts.state = 4) },
          { ms: 2000, change: (x) => (x.car(4).lapTime = 96) },
          { ms: 40_000 },
        ],
      };
    }
    case 'leadBattle': {
      const cars = field(8, 0.02);
      cars[1].progress = cars[0].progress - 0.012;
      cars[1].lapTime = 99.2;
      const r = sim(cars);
      r.run(1000);
      return { sim: r, listenerIdx: 3, steps: [{ ms: 120_000 }, { ms: 60_000, change: (x) => (x.car(1).lapTime = 98.6) }] };
    }
    case 'threeCarMidfield': {
      const cars = field(10, 0.02);
      cars[5].progress = cars[4].progress - 0.006;
      cars[6].progress = cars[5].progress - 0.006;
      cars[5].lapTime = cars[4].lapTime - 0.4;
      cars[6].lapTime = cars[4].lapTime - 0.5;
      return { sim: sim(cars), listenerIdx: 5, steps: [{ ms: 150_000 }] };
    }
    case 'overtake': {
      const cars = field(8, 0.02);
      cars[3].progress = cars[2].progress - 0.004;
      cars[3].lapTime = cars[2].lapTime - 2;
      return { sim: sim(cars), listenerIdx: 3, steps: [{ ms: 90_000 }] };
    }
    case 'failedOvertake': {
      const cars = field(8, 0.02);
      cars[3].progress = cars[2].progress - 0.004;
      cars[3].lapTime = cars[2].lapTime - 0.3;
      return { sim: sim(cars), listenerIdx: 3, steps: [{ ms: 40_000 }, { ms: 80_000, change: (x) => (x.car(3).lapTime = x.car(2).lapTime + 1.2) }] };
    }
    case 'recovery': {
      const cars = field(10, 0.01);
      return {
        sim: sim(cars),
        listenerIdx: 2,
        steps: [
          { ms: 10_000 },
          { ms: 8_000, change: (x) => ((x.car(2).stopped = true), (x.car(2).offTrack = true)) },
          { ms: 1000, change: (x) => ((x.car(2).stopped = false), (x.car(2).offTrack = false), (x.car(2).lapTime = 96)) },
          { ms: 200_000 },
        ],
      };
    }
    case 'pitStrategy': {
      const cars = field(8, 0.015);
      return {
        sim: sim(cars),
        listenerIdx: 2,
        steps: [{ ms: 30_000, change: (x) => (x.car(2).onPitRoad = true) }, { ms: 25_000, change: (x) => (x.car(2).onPitRoad = false) }, { ms: 40_000, change: (x) => (x.car(1).onPitRoad = true) }, { ms: 25_000, change: (x) => (x.car(1).onPitRoad = false) }, { ms: 30_000 }],
      };
    }
    case 'wetRace': {
      const r = sim(field(8, 0.02));
      return {
        sim: r,
        listenerIdx: 3,
        steps: [{ ms: 40_000, change: (x) => (x.weather = { wet: false }) }, { ms: 60_000, change: (x) => ((x.weather = { wet: true }), (x.car(4).offTrack = true)) }, { ms: 2000, change: (x) => (x.car(4).offTrack = false) }, { ms: 60_000 }],
      };
    }
    case 'multiclass': {
      const cars = field(10, 0.02).map((c, i) => ({ ...c, carClass: i < 4 ? 'GTP' : 'GT3', lapTime: i < 4 ? 92 + i * 0.1 : 100 + i * 0.05 }));
      cars[0].progress = cars[6].progress - 0.01;
      return { sim: sim(cars), listenerIdx: 6, steps: [{ ms: 120_000 }] };
    }
    case 'quiet': {
      const cars = field(8, 0.05);
      cars.forEach((c) => (c.lapTime = 100));
      return { sim: sim(cars), listenerIdx: 3, steps: [{ ms: 120_000 }] };
    }
    case 'finalLap': {
      const cars = field(8, 0.02).map((c) => ({ ...c, progress: c.progress + 17.6 }));
      cars[1].progress = cars[0].progress - 0.006;
      cars[1].lapTime = cars[0].lapTime - 0.6;
      return { sim: sim(cars, { lapsTotal: 19 }), listenerIdx: 1, steps: [{ ms: 150_000 }] };
    }
    case 'raceFinish': {
      const cars = field(8, 0.01).map((c) => ({ ...c, progress: c.progress + 18.9 }));
      return { sim: sim(cars, { lapsTotal: 19 }), listenerIdx: 3, steps: [{ ms: 30_000 }, { ms: 20_000, change: (x) => (x.opts.state = 5) }, { ms: 10_000 }] };
    }
  }
}

// Runs a scenario through, calling back every chunk of simulated time with the events of that chunk (the cadence a
// Live Racing page asks for commentary)
export function playScenario(run: ScenarioRun, chunkMs: number, onChunk: (events: NumberedRaceEvent[], now: number) => void): void {
  run.sim.opts.myCarIdx = run.listenerIdx;
  for (const step of run.steps) {
    for (let t = 0; t < step.ms; t += chunkMs) onChunk(run.sim.run(Math.min(chunkMs, step.ms - t)), run.sim.at);
    step.change?.(run.sim);
  }
}

// The same, waiting for each chunk's callback (the Testing Lab writes commentary as the race runs, so the tracker
// holds the race as it stood at each moment)
export async function playScenarioAsync(run: ScenarioRun, chunkMs: number, onChunk: (events: NumberedRaceEvent[], now: number) => Promise<void>): Promise<void> {
  run.sim.opts.myCarIdx = run.listenerIdx;
  for (const step of run.steps) {
    for (let t = 0; t < step.ms; t += chunkMs) await onChunk(run.sim.run(Math.min(chunkMs, step.ms - t)), run.sim.at);
    step.change?.(run.sim);
  }
}
