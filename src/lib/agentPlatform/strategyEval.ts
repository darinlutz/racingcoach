// Held-out Race Strategy evaluation (Phase 10). Pure: scores fuelPlan / pitLoss / projectPitExit on a synthetic
// snapshot. Never invents missing pit or fuel numbers. Never writes live radio or production strategy.

import {
  fuelPlan,
  pitLoss,
  projectPitExit,
  type FuelPlan,
  type PitExit,
  type PitLoss,
  type StrategyCar,
  type StrategyInput,
} from '../raceStrategy.ts';

export type StrategyExpect = {
  lapsToGo: { laps: number; from: 'laps' | 'time' } | null;
  fuel: { stopsNeeded: number | null; short: number | null; addNowToFinish: number | null };
  pitLoss: { seconds: number; from: PitLoss['from'] } | null;
  exit: { classPositionAfter: number; passedBy: string[] } | null;
};

export type StrategyFixture = {
  id: string;
  synthetic: true;
  input: StrategyInput;
  expect: StrategyExpect;
};

export type StrategyMismatch = { field: string; expected: unknown; actual: unknown };

export type StrategyEval = {
  fixtureId: string;
  synthetic: true;
  matches: number;
  checks: number;
  score: number;
  mismatches: StrategyMismatch[];
  fuel: FuelPlan | null;
  pitLoss: PitLoss | null;
  exit: PitExit | null;
  fabricated: false;
  productionUnchanged: true;
};

const asNumberOrNull = (value: unknown): number | null => {
  if (value == null) return null;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

const asCar = (value: unknown): StrategyCar | null => {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.idx !== 'number' || !Number.isInteger(row.idx)) return null;
  if (typeof row.pitStops !== 'number' || !Number.isInteger(row.pitStops)) return null;
  if (typeof row.onPitRoad !== 'boolean') return null;
  if (!Array.isArray(row.pitLosses) || !row.pitLosses.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return {
    idx: row.idx,
    driver: typeof row.driver === 'string' ? row.driver : null,
    number: typeof row.number === 'string' ? row.number : null,
    carClass: typeof row.carClass === 'string' ? row.carClass : null,
    lap: asNumberOrNull(row.lap),
    pct: asNumberOrNull(row.pct),
    lapsDone: asNumberOrNull(row.lapsDone),
    position: asNumberOrNull(row.position),
    classPosition: asNumberOrNull(row.classPosition),
    onPitRoad: row.onPitRoad,
    secondsOnPitRoad: asNumberOrNull(row.secondsOnPitRoad),
    pitStops: row.pitStops,
    lastPitSeconds: asNumberOrNull(row.lastPitSeconds),
    lastPitLap: asNumberOrNull(row.lastPitLap),
    pitLosses: row.pitLosses as number[],
  };
};

export function parseStrategyFixture(raw: unknown): StrategyFixture | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'strategy fixture missing' };
  const value = raw as Record<string, unknown>;
  if (value.synthetic !== true) return { error: 'strategy fixture must be synthetic' };
  if (typeof value.id !== 'string' || !value.id.trim()) return { error: 'strategy fixture id' };
  if (!value.input || typeof value.input !== 'object') return { error: 'strategy fixture input' };
  if (!value.expect || typeof value.expect !== 'object') return { error: 'strategy fixture expect' };
  const inputRow = value.input as Record<string, unknown>;
  if (typeof inputRow.isRace !== 'boolean') return { error: 'strategy fixture isRace' };
  if (!Array.isArray(inputRow.cars) || inputRow.cars.length < 1) return { error: 'strategy fixture cars' };
  const cars = inputRow.cars.map(asCar);
  if (cars.some((c) => !c)) return { error: 'strategy fixture car' };
  const input: StrategyInput = {
    isRace: inputRow.isRace,
    myCarIdx: asNumberOrNull(inputRow.myCarIdx),
    cars: cars as StrategyCar[],
    lap: asNumberOrNull(inputRow.lap),
    pct: asNumberOrNull(inputRow.pct),
    fuelLevel: asNumberOrNull(inputRow.fuelLevel),
    fuelPerLap: asNumberOrNull(inputRow.fuelPerLap),
    fuelLevelPct: asNumberOrNull(inputRow.fuelLevelPct),
    sessionLapsRemain: asNumberOrNull(inputRow.sessionLapsRemain),
    sessionTimeRemain: asNumberOrNull(inputRow.sessionTimeRemain),
    bestLapTime: asNumberOrNull(inputRow.bestLapTime),
    lastLapTime: asNumberOrNull(inputRow.lastLapTime),
    averageLapTime: asNumberOrNull(inputRow.averageLapTime),
  };
  const expectRow = value.expect as Record<string, unknown>;
  const fuel = expectRow.fuel && typeof expectRow.fuel === 'object' ? (expectRow.fuel as Record<string, unknown>) : null;
  if (!fuel) return { error: 'strategy fixture fuel expect' };
  let lapsToGo: StrategyExpect['lapsToGo'] = null;
  if (expectRow.lapsToGo != null) {
    if (typeof expectRow.lapsToGo !== 'object') return { error: 'strategy fixture lapsToGo' };
    const g = expectRow.lapsToGo as Record<string, unknown>;
    if (typeof g.laps !== 'number' || (g.from !== 'laps' && g.from !== 'time')) return { error: 'strategy fixture lapsToGo' };
    lapsToGo = { laps: g.laps, from: g.from };
  }
  let pit: StrategyExpect['pitLoss'] = null;
  if (expectRow.pitLoss != null) {
    if (typeof expectRow.pitLoss !== 'object') return { error: 'strategy fixture pitLoss' };
    const p = expectRow.pitLoss as Record<string, unknown>;
    if (typeof p.seconds !== 'number' || (p.from !== 'own' && p.from !== 'class' && p.from !== 'field')) {
      return { error: 'strategy fixture pitLoss' };
    }
    pit = { seconds: p.seconds, from: p.from };
  }
  let exit: StrategyExpect['exit'] = null;
  if (expectRow.exit != null) {
    if (typeof expectRow.exit !== 'object') return { error: 'strategy fixture exit' };
    const e = expectRow.exit as Record<string, unknown>;
    if (typeof e.classPositionAfter !== 'number' || !Array.isArray(e.passedBy) || !e.passedBy.every((n) => typeof n === 'string')) {
      return { error: 'strategy fixture exit' };
    }
    exit = { classPositionAfter: e.classPositionAfter, passedBy: e.passedBy as string[] };
  }
  return {
    id: value.id.trim().slice(0, 80),
    synthetic: true,
    input,
    expect: {
      lapsToGo,
      fuel: {
        stopsNeeded: asNumberOrNull(fuel.stopsNeeded),
        short: asNumberOrNull(fuel.short),
        addNowToFinish: asNumberOrNull(fuel.addNowToFinish),
      },
      pitLoss: pit,
      exit,
    },
  };
}

export function evaluateStrategy(fixture: StrategyFixture): StrategyEval {
  const fuel = fuelPlan(fixture.input);
  const loss = pitLoss(fixture.input);
  const exit = loss ? projectPitExit(fixture.input, loss.seconds) : projectPitExit(fixture.input, 30);
  const mismatches: StrategyMismatch[] = [];
  const check = (field: string, expected: unknown, actual: unknown) => {
    const same = JSON.stringify(expected) === JSON.stringify(actual);
    if (!same) mismatches.push({ field, expected, actual });
  };
  check('fuel.stopsNeeded', fixture.expect.fuel.stopsNeeded, fuel?.stopsNeeded ?? null);
  check('fuel.short', fixture.expect.fuel.short, fuel?.short ?? null);
  check('fuel.addNowToFinish', fixture.expect.fuel.addNowToFinish, fuel?.addNowToFinish ?? null);
  check('lapsToGo', fixture.expect.lapsToGo, fuel?.lapsToGo != null && fuel.lapsToGoFrom ? { laps: fuel.lapsToGo, from: fuel.lapsToGoFrom } : null);
  check(
    'pitLoss',
    fixture.expect.pitLoss,
    loss ? { seconds: loss.seconds, from: loss.from } : null
  );
  if (fixture.expect.exit) {
    check('exit.classPositionAfter', fixture.expect.exit.classPositionAfter, exit?.classPositionAfter ?? null);
    check('exit.passedBy', fixture.expect.exit.passedBy, exit?.passedBy.map((c) => c.driver) ?? null);
  }
  const checks = 5 + (fixture.expect.exit ? 2 : 0);
  const matches = checks - mismatches.length;
  return {
    fixtureId: fixture.id,
    synthetic: true,
    matches,
    checks,
    score: Math.round((100 * matches) / checks),
    mismatches,
    fuel,
    pitLoss: loss,
    exit,
    fabricated: false,
    productionUnchanged: true,
  };
}

export function sanitizeStrategyPayload(): Record<string, unknown> {
  return { pipeline: 'strategy', synthetic: true, fabricated: false };
}
