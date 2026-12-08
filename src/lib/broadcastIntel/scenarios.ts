// The Broadcast Testing Lab's simulated scenarios (src/lib/broadcastIntel/simulation.ts builds them). No imports, so
// the Admin page's client component can list them.
export const SCENARIOS = [
  'raceStart',
  'leadBattle',
  'threeCarMidfield',
  'overtake',
  'failedOvertake',
  'recovery',
  'pitStrategy',
  'wetRace',
  'multiclass',
  'quiet',
  'finalLap',
  'raceFinish',
] as const;
export type Scenario = (typeof SCENARIOS)[number];
