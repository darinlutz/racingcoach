// The Trackside Reporter Testing Lab's sample scenarios (Admin > Broadcast Intelligence > Trackside Reporter): each a
// report the desk could make, with an invented field and the format it's said in, so an Admin can read and hear the
// reporter without a live race. Pure, no runtime imports, so Node's tests use it directly. The drivers are invented.

import type { ReportEvent } from './desk';

export type ReporterScenario = {
  id: string;
  format: 'reporter' | 'leadReporter' | 'reporterColor' | 'leadReporterColor';
  session: { track: string; type: string; lap: number; lapsTotal: number | null; minutesRemaining: number | null; cars: number };
  runningOrder: { position: number; driver: string; car: string }[];
  report: Omit<ReportEvent, 'type'>;
};

const ORDER = [
  { position: 1, driver: 'Marco Bellini', car: 'Porsche 911 GT3 R' },
  { position: 2, driver: 'Sofia Lindqvist', car: 'BMW M4 GT3' },
  { position: 3, driver: 'Daniel Okafor', car: 'Ferrari 296 GT3' },
  { position: 4, driver: 'Hana Takeda', car: 'McLaren 720S GT3 EVO' },
  { position: 5, driver: 'Lucas Moreau', car: 'Mercedes-AMG GT3' },
  { position: 6, driver: 'Ethan Brooks', car: 'Corvette Z06 GT3.R' },
];

const race = (lap: number, lapsTotal: number | null = 30, minutesRemaining: number | null = null) => ({
  track: 'Road Atlanta (Full Course)',
  type: 'Race',
  lap,
  lapsTotal,
  minutesRemaining,
  cars: 22,
});

const report = (r: Partial<Omit<ReportEvent, 'type'>> & Pick<ReportEvent, 'trigger' | 'category' | 'confidence' | 'drivers' | 'headline' | 'facts'>): Omit<ReportEvent, 'type'> => ({
  priority: 2,
  cars: r.drivers.map((_, i) => 10 + i),
  story: null,
  ...r,
});

export const REPORTER_SCENARIOS: ReporterScenario[] = [
  {
    id: 'undercut',
    format: 'leadReporter',
    session: race(14),
    runningOrder: ORDER,
    report: report({
      trigger: 'undercut',
      category: 'pitStrategy',
      confidence: 'calculated',
      drivers: ['Daniel Okafor', 'Sofia Lindqvist'],
      headline: '{0} pitted one lap before {1}, who was 1.4 seconds ahead, and came out ahead of them',
      facts: { gapBeforeStops: 1.4, lapsEarlier: 1, outLapGainSeconds: 1.9, positionAfter: 2 },
    }),
  },
  {
    id: 'longPitStop',
    format: 'reporterColor',
    session: race(16),
    runningOrder: ORDER,
    report: report({
      trigger: 'longPitStop',
      category: 'pitStrategy',
      priority: 1,
      confidence: 'calculated',
      drivers: ['Hana Takeda'],
      headline: "{0}'s stop took much longer than the class's usual stop",
      facts: { pitRoadSeconds: 52.6, classMedianSeconds: 41.2, extraSeconds: 11.4, placesLost: 3 },
    }),
  },
  {
    id: 'fuelShortage',
    format: 'leadReporterColor',
    session: race(22),
    runningOrder: ORDER,
    report: report({
      trigger: 'fuelShortage',
      category: 'fuel',
      priority: 1,
      confidence: 'estimated',
      drivers: ['Lucas Moreau'],
      headline: '{0} looks short of fuel to reach the end without saving',
      facts: { fuelLapsLeft: 6.8, lapsToGo: 8, shortByLaps: 1.2, litresPerLap: 3.1 },
    }),
  },
  {
    id: 'paceDegradation',
    format: 'reporter',
    session: race(19),
    runningOrder: ORDER,
    report: report({
      trigger: 'paceDegradation',
      category: 'tirePerformance',
      confidence: 'estimated',
      drivers: ['Marco Bellini'],
      headline: "The leader's lap times have been dropping off over the last few laps",
      facts: { lastThreeAverage: '1:24.912', previousThreeAverage: '1:24.301', lossPerLap: 0.6, lapsOnStint: 12 },
    }),
  },
  {
    id: 'freshTirePace',
    format: 'reporterColor',
    session: race(18),
    runningOrder: ORDER,
    report: report({
      trigger: 'freshTirePace',
      category: 'tirePerformance',
      confidence: 'inferred',
      drivers: ['Ethan Brooks'],
      headline: '{0} has been much quicker since the stop',
      facts: { beforeStopAverage: '1:25.204', afterStopAverage: '1:24.388', gainPerLap: 0.8 },
    }),
  },
  {
    id: 'trackTemperature',
    format: 'reporter',
    session: race(10),
    runningOrder: ORDER,
    report: report({
      trigger: 'trackTemperature',
      category: 'weather',
      confidence: 'confirmed',
      drivers: [],
      headline: 'The track has warmed up since the start',
      facts: { trackTempNow: '41 °C', trackTempAtStart: '35 °C', change: '6 °C', minutes: 20 },
    }),
  },
  {
    id: 'rainChange',
    format: 'leadReporter',
    session: race(12),
    runningOrder: ORDER,
    report: report({
      trigger: 'rainChange',
      category: 'weather',
      priority: 1,
      confidence: 'confirmed',
      drivers: [],
      headline: 'Rain has started to fall',
      facts: { precipitation: '18%', trackWetness: 'damp', cars: 22 },
    }),
  },
  {
    id: 'suspectedDamage',
    format: 'leadReporterColor',
    session: race(9),
    runningOrder: ORDER,
    report: report({
      trigger: 'suspectedDamage',
      category: 'mechanical',
      priority: 1,
      confidence: 'estimated',
      drivers: ['Sofia Lindqvist'],
      headline: '{0} has been slower since the contact',
      facts: { lapsSince: 2, slowerPerLap: 1.3, damageEstimate: 'front right, moderate' },
    }),
  },
  {
    id: 'closingGapInitial',
    format: 'reporterColor',
    session: race(15),
    runningOrder: ORDER,
    report: report({
      trigger: 'closingGap',
      category: 'battles',
      confidence: 'calculated',
      drivers: ['Daniel Okafor', 'Sofia Lindqvist'],
      headline: '{0} is closing on {1}',
      facts: { gapSeconds: 2.8, closingPerLap: 0.4, lapsToCatch: 7 },
      story: { id: 'closingGap:12-11', stage: 'initial', reports: 0, previously: [] },
    }),
  },
  {
    id: 'closingGapConclusion',
    format: 'leadReporterColor',
    session: race(21),
    runningOrder: ORDER,
    report: report({
      trigger: 'closingGap',
      category: 'battles',
      confidence: 'confirmed',
      drivers: ['Daniel Okafor', 'Sofia Lindqvist'],
      headline: '{0} has caught and passed {1}',
      facts: { lapsChasing: 6, gapAtStart: 2.8 },
      story: {
        id: 'closingGap:12-11',
        stage: 'conclusion',
        reports: 2,
        previously: ['Daniel Okafor closing at four tenths a lap', 'the gap down to one second'],
      },
    }),
  },
  {
    id: 'multiCarBattle',
    format: 'leadReporter',
    session: race(17),
    runningOrder: ORDER,
    report: report({
      trigger: 'multiCarBattle',
      category: 'battles',
      confidence: 'confirmed',
      drivers: ['Hana Takeda', 'Lucas Moreau', 'Ethan Brooks'],
      headline: '{0}, {1} and {2} are covered by under two seconds',
      facts: { cars: 3, spreadSeconds: 1.7, forPosition: 4 },
    }),
  },
  {
    id: 'restart',
    format: 'leadReporterColor',
    session: race(11),
    runningOrder: ORDER,
    report: report({
      trigger: 'restart',
      category: 'incidents',
      priority: 1,
      confidence: 'confirmed',
      drivers: ['Marco Bellini', 'Sofia Lindqvist'],
      headline: 'The race goes green again after the caution, with {0} leading {1}',
      facts: { cautionLaps: 3, carsPittedUnderCaution: 5 },
    }),
  },
  {
    id: 'finalLaps',
    format: 'reporterColor',
    session: race(27),
    runningOrder: ORDER,
    report: report({
      trigger: 'finalLaps',
      category: 'finalLaps',
      confidence: 'calculated',
      drivers: ['Marco Bellini', 'Sofia Lindqvist'],
      headline: '{0} leads {1} with three laps to go',
      facts: { lapsToGo: 3, gapSeconds: 1.1, closingPerLap: 0.2 },
    }),
  },
  {
    id: 'alternativeStrategy',
    format: 'reporter',
    session: race(24),
    runningOrder: ORDER,
    report: report({
      trigger: 'alternativeStrategy',
      category: 'pitStrategy',
      confidence: 'calculated',
      drivers: ['Ethan Brooks'],
      headline: "{0}'s long first stint has paid off",
      facts: { lapsLaterThanClass: 8, placesGainedThroughStops: 3, positionNow: 6 },
      story: { id: 'strategy:15', stage: 'conclusion', reports: 1, previously: ['Ethan Brooks running long on the first stint'] },
    }),
  },
];

export const scenarioById = (id: string) => REPORTER_SCENARIOS.find((s) => s.id === id);
