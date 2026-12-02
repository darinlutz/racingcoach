// Session Debrief's Fuel & Tires for one stint (no imports, so Node tests run it): each lap's fuel and its tires at the
// end of the lap, read from the lap's CSV (GET /api/collector/laps/stint), and the stint's fuel figures.
//
// Fuel is the CSV's FuelLevel, in liters. What a lap used is what FuelLevel fell by over it, counting only falls, so
// fuel added in a pit stop isn't subtracted. Tire temperatures are in °C: the surface temperatures (LFtempL...) when the
// lap has them (laps given the .ibt's after the stint), else the carcass ones (LFtempCL...), which live telemetry only
// updates in the pit stall.

export type Corner = 'lf' | 'rf' | 'lr' | 'rr';
export const CORNERS: readonly Corner[] = ['lf', 'rf', 'lr', 'rr'];

// Each tire's three temperatures, left to right as iRacing names them (L, M, R)
export type CornerTemps = Record<Corner, [number, number, number]>;

export type LapFuelTires = {
  // FuelLevel at the lap's first and last samples, and what the lap used; null when the lap has no FuelLevel
  startLiters: number | null;
  endLiters: number | null;
  usedLiters: number | null;
  // The tires at the lap's last sample, and which temperatures they are; null when the lap has neither
  endTempsC: CornerTemps | null;
  endTempsKind: 'surface' | 'carcass' | null;
};

const PREFIX: Record<Corner, string> = { lf: 'LF', rf: 'RF', lr: 'LR', rr: 'RR' };

export function lapFuelTires(csv: string): LapFuelTires {
  const lines = csv.split(/\r?\n/);
  const header = (lines[0] ?? '').split(',').map((name) => name.trim());
  const fuelColumn = header.indexOf('FuelLevel');
  const columns = (suffixes: string[]) =>
    Object.fromEntries(CORNERS.map((corner) => [corner, suffixes.map((s) => header.indexOf(`${PREFIX[corner]}${s}`))])) as Record<
      Corner,
      number[]
    >;
  const surface = columns(['tempL', 'tempM', 'tempR']);
  const carcass = columns(['tempCL', 'tempCM', 'tempCR']);

  let start: number | null = null;
  let previous: number | null = null;
  let used = 0;
  let lastCells: string[] | null = null;
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cells = lines[i].split(',');
    lastCells = cells;
    if (fuelColumn < 0) continue;
    const fuel = Number.parseFloat(cells[fuelColumn]);
    if (!Number.isFinite(fuel)) continue;
    if (start === null) start = fuel;
    if (previous !== null && fuel < previous) used += previous - fuel;
    previous = fuel;
  }

  const temps = (cols: Record<Corner, number[]>): CornerTemps | null => {
    if (!lastCells) return null;
    const out = {} as CornerTemps;
    for (const corner of CORNERS) {
      const values = cols[corner].map((c) => (c < 0 ? NaN : Number.parseFloat(lastCells![c])));
      if (!values.every(Number.isFinite)) return null;
      out[corner] = values as [number, number, number];
    }
    return out;
  };
  const surfaceTemps = temps(surface);
  const carcassTemps = surfaceTemps ? null : temps(carcass);

  return {
    startLiters: start,
    endLiters: previous,
    usedLiters: start === null ? null : used,
    endTempsC: surfaceTemps ?? carcassTemps,
    endTempsKind: surfaceTemps ? 'surface' : carcassTemps ? 'carcass' : null,
  };
}

export type StintLapFuel = { lapNumber: number; clean: boolean; usedLiters: number | null; endLiters: number | null };

export type FuelStats = {
  laps: number;
  total: number;
  average: number;
  min: { liters: number; lap: number };
  max: { liters: number; lap: number };
};

export type FuelSummary = {
  // Every lap's, and only the clean laps' (no pit road, off track or incidents)
  all: FuelStats | null;
  clean: FuelStats | null;
  // FuelLevel at the end of the stint's last lap with one
  remainingLiters: number | null;
};

function stats(laps: StintLapFuel[]): FuelStats | null {
  const used = laps.filter((lap): lap is StintLapFuel & { usedLiters: number } => lap.usedLiters !== null);
  if (used.length === 0) return null;
  const total = used.reduce((sum, lap) => sum + lap.usedLiters, 0);
  // The first lap of a tie, in the order driven
  const min = used.reduce((a, b) => (b.usedLiters < a.usedLiters ? b : a));
  const max = used.reduce((a, b) => (b.usedLiters > a.usedLiters ? b : a));
  return {
    laps: used.length,
    total,
    average: total / used.length,
    min: { liters: min.usedLiters, lap: min.lapNumber },
    max: { liters: max.usedLiters, lap: max.lapNumber },
  };
}

// laps: in the order driven
export function fuelSummary(laps: StintLapFuel[]): FuelSummary {
  return {
    all: stats(laps),
    clean: stats(laps.filter((lap) => lap.clean)),
    remainingLiters: laps.findLast((lap) => lap.endLiters !== null)?.endLiters ?? null,
  };
}

const LITERS_PER_US_GALLON = 3.785411784;

// Fuel in the user's Preferred Units: US gallons for standard, liters for metric
export const fuelInUnits = (liters: number, metric: boolean) => (metric ? liters : liters / LITERS_PER_US_GALLON);

// A temperature in the user's Preferred Units: °F for standard, °C for metric
export const tempInUnits = (celsius: number, metric: boolean) => (metric ? celsius : (celsius * 9) / 5 + 32);
