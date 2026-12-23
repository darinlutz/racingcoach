// The short name a simulator is known by, for headings beside a car name (the Session page's stints): iRacing, ACC,
// AC, LMU. Kept apart from simulators.ts so client components don't bundle the capability matrix. Laps stored before
// the simulator was recorded are iRacing's.
const SHORT_NAMES: Record<string, string> = {
  iracing: 'iRacing',
  acc: 'ACC',
  ac: 'AC',
  lmu: 'LMU',
  ams2: 'AMS2',
  rf2: 'rFactor 2',
  r3e: 'RaceRoom',
  acevo: 'AC EVO',
  f1: 'F1',
};

export function simulatorShortName(id: string | null | undefined): string {
  const key = (id ?? 'iracing').toLowerCase();
  return SHORT_NAMES[key] ?? key.toUpperCase();
}
