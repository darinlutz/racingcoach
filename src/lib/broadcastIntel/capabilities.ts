import type { Evidence } from './types.ts';

// What each simulator's live data can ever support in the broadcast (docs/broadcast-intelligence.md, Telemetry
// limitations). Retrieval only offers vocabulary whose evidence is here AND in the moment, and the prompt lists what
// isn't, so the announcers never describe what the data can't show. Pure.

export const BROADCAST_SIMULATORS = ['iracing', 'acc', 'ac'] as const;
export type BroadcastSimulator = (typeof BROADCAST_SIMULATORS)[number];

// Never in the live broadcast today, whatever the simulator: contact between cars, other cars' damage, tire wear and
// fuel (the field's), timing sectors (the tracker has none), any car's pedal inputs, championship standings
export const NEVER_AVAILABLE: Evidence[] = ['contact', 'damage', 'tireWear', 'fuel', 'sectors', 'driverInputs', 'championship'];

const FIELD: Evidence[] = [
  'none', 'position', 'positionChange', 'gap', 'gapTrend', 'lapTime', 'lapTrend', 'consistency', 'pit', 'pitTime',
  'offTrack', 'incident', 'flag', 'caution', 'restart', 'weather', 'wet', 'tireCompound', 'multiclass', 'start',
  'finalLap', 'finish', 'storyline', 'leader', 'fastestLap', 'battle', 'qualifying', 'practice', 'alongside',
];

export const SIMULATOR_CAPABILITIES: Record<BroadcastSimulator, { evidence: Evidence[]; notes: string[] }> = {
  iracing: {
    evidence: FIELD,
    notes: [
      'Every car: position, class position, laps, lap times, pit road, off track (CarIdx telemetry).',
      'Gaps are worked out from lap position and lap time; a gap under a tenth means within about a car length.',
      'Incidents of other cars are inferred from speed or surface, never confirmed contact.',
      'Only the listener\'s own car has fuel, damage and inputs; none of it is in the broadcast.',
    ],
  },
  // ACC's shared memory has no field: the driver alone
  acc: {
    evidence: ['none', 'position', 'lapTime', 'lapTrend', 'consistency', 'pit', 'offTrack', 'flag', 'weather', 'wet', 'tireCompound', 'practice', 'qualifying'],
    notes: ['No other cars: no battles, passes, gaps or field incidents.', 'Incidents are not reported.'],
  },
  // Assetto Corsa: laps only, no live features
  ac: { evidence: ['none'], notes: ['No live data is broadcast.'] },
};

export const isBroadcastSimulator = (v: unknown): v is BroadcastSimulator => typeof v === 'string' && (BROADCAST_SIMULATORS as readonly string[]).includes(v);

// The evidence a moment has that the simulator can support
export function supportedEvidence(simulator: BroadcastSimulator, moment: Iterable<Evidence>): Set<Evidence> {
  const can = new Set(SIMULATOR_CAPABILITIES[simulator].evidence);
  const out = new Set<Evidence>(['none']);
  for (const e of moment) if (can.has(e) && !NEVER_AVAILABLE.includes(e)) out.add(e);
  return out;
}

// What the announcers are told they have no data for, in words for the prompt
export function unavailableFacts(simulator: BroadcastSimulator): string[] {
  const can = new Set(SIMULATOR_CAPABILITIES[simulator].evidence);
  const words: Partial<Record<Evidence, string>> = {
    contact: 'contact between cars',
    damage: 'damage to any car',
    tireWear: 'tire wear or tire temperatures',
    fuel: 'fuel loads or fuel saving',
    sectors: 'sector times or speed traps',
    driverInputs: 'braking, throttle or steering inputs of any car',
    championship: 'championship standings or points',
    battle: 'battles between other cars',
    gap: 'time gaps between cars',
    incident: 'incidents',
  };
  return Object.entries(words)
    .filter(([e]) => NEVER_AVAILABLE.includes(e as Evidence) || !can.has(e as Evidence))
    .map(([, w]) => w!);
}
