// The Race Engineer's view of an Expert Reference (docs/expert-references.md): the driver's laps this session against
// the reference, focus area by focus area, as plain lines for the get_expert_reference tool. Both sides are measured
// the same way (measureDebriefSession: the reference's 60 Hz lap CSV through the same focus areas), so every number
// is like for like. Only differences relative to the expert are given, never a place on the track (feet from the
// start/finish line), as the coaches never say one. The reference was driven by someone else, perhaps in other
// conditions: these lines say what differs, never why. Pure.

import type { DebriefSession } from '../debriefCoach.ts';
import { describeAreaTurns, findFocusArea } from '../focusAreaTurns.ts';
import { DISTANCE_UNIT, distanceFromFeet, roundBrakeChange, SPEED_UNIT, speedFromMph, type Units } from '../units.ts';
import type { Comparability } from './conditions.ts';
import type { SelectionReason } from './selection.ts';

type Area = DebriefSession['areas'][number];
type Run = Area['runs'][number];

export type ExpertAreaComparison = {
  area: string;
  driverRuns: number;
  // Driver's best run through the area, and the average of their runs, less the expert's time (+ is slower)
  bestDeltaS: number;
  averageDeltaS: number;
  // The driver's best run's brakepoint less the expert's, in feet along the lap (+ is later); null when either
  // didn't brake in the area
  brakepointDeltaFt: number | null;
  driverMaxBrakePct: number;
  expertMaxBrakePct: number;
  // Driver's best run less the expert's (+ is faster)
  minSpeedDeltaMph: number;
  exitSpeedDeltaMph: number;
  // Where the throttle came back after braking, driver less expert, in feet (+ is later)
  throttlePickupDeltaFt: number | null;
  driverTrailS: number | null;
  expertTrailS: number | null;
  driverMaxSteeringDeg: number | null;
  expertMaxSteeringDeg: number | null;
  driverApexGear: number | null;
  expertApexGear: number | null;
};

// A distance along the lap between two points, the short way round (an area crossing the start/finish line has
// points either side of it)
function alongLap(a: number, b: number, lengthFeet: number | null): number {
  const d = a - b;
  if (!lengthFeet || lengthFeet <= 0) return d;
  if (d > lengthFeet / 2) return d - lengthFeet;
  if (d < -lengthFeet / 2) return d + lengthFeet;
  return d;
}

const num = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Each focus area the driver and the expert both drove, the driver's biggest loss on their best run first
export function compareWithExpert(
  driver: DebriefSession,
  expert: DebriefSession,
  lengthFeet: number | null
): ExpertAreaComparison[] {
  const out: ExpertAreaComparison[] = [];
  for (const area of driver.areas) {
    const expertRun = expert.areas.find((a) => a.name === area.name)?.runs[0];
    if (!expertRun || area.runs.length === 0) continue;
    const best = area.runs.reduce<Run>((fast, run) => (run.seconds < fast.seconds ? run : fast), area.runs[0]);
    const average = area.runs.reduce((sum, run) => sum + run.seconds, 0) / area.runs.length;
    const bestBrake = num(best.brakeFeet);
    const expertBrake = num(expertRun.brakeFeet);
    const bestPickup = num(best.throttle?.pickupFeet);
    const expertPickup = num(expertRun.throttle?.pickupFeet);
    out.push({
      area: area.name,
      driverRuns: area.runs.length,
      bestDeltaS: best.seconds - expertRun.seconds,
      averageDeltaS: average - expertRun.seconds,
      brakepointDeltaFt: bestBrake !== null && expertBrake !== null ? alongLap(bestBrake, expertBrake, lengthFeet) : null,
      driverMaxBrakePct: best.maxBrakePct,
      expertMaxBrakePct: expertRun.maxBrakePct,
      minSpeedDeltaMph: best.minSpeedMph - expertRun.minSpeedMph,
      exitSpeedDeltaMph: best.exitSpeedMph - expertRun.exitSpeedMph,
      throttlePickupDeltaFt: bestPickup !== null && expertPickup !== null ? alongLap(bestPickup, expertPickup, lengthFeet) : null,
      driverTrailS: num(best.braking?.trailSeconds),
      expertTrailS: num(expertRun.braking?.trailSeconds),
      driverMaxSteeringDeg: num(best.steering?.maxDeg),
      expertMaxSteeringDeg: num(expertRun.steering?.maxDeg),
      driverApexGear: num(best.gears?.apexGear),
      expertApexGear: num(expertRun.gears?.apexGear),
    });
  }
  return out.sort((a, b) => b.bestDeltaS - a.bestDeltaS);
}

const REASON_WORDS: Record<SelectionReason, string> = {
  manual: 'picked by hand',
  preferred: 'the preferred reference for this car and track',
  sameSurface: 'same track surface',
  differentSurface: 'a different track surface',
  surfaceUnknown: 'track surface unknown',
  closeTrackTemp: 'similar track temperature',
  farTrackTemp: 'a quite different track temperature',
  sameCompound: 'same tire compound',
  differentCompound: 'a different tire compound',
  sameSetupType: 'same setup type',
  differentSetupType: 'a different setup type',
  sameBuild: 'same simulator build',
  fullLap: 'a full lap',
  fineResolution: 'fine telemetry resolution',
  validated: 'validated telemetry',
  hasWarnings: 'telemetry with validation warnings',
  fuelClose: 'similar fuel load',
  fuelFar: 'a quite different fuel load',
};

const COMPARABILITY_WORDS: Record<Comparability, string> = {
  highlyComparable: 'highly comparable',
  moderatelyComparable: 'moderately comparable',
  significantlyDifferent: 'significantly different',
  insufficientData: 'not comparable (too little is known about one side)',
};

export type ExpertReferenceHeader = {
  expertDriver: string;
  lapSeconds: number | null;
  reasons: SelectionReason[];
  comparability: Comparability;
  // conditions.ts' conditionDifferenceFacts, already in the driver's units
  conditionFacts: string[];
  // The reference's setup type, from its conditions; null or missing when not recorded
  expertSetupType?: 'fixed' | 'open' | null;
};

const signed = (value: number, digits: number) => `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;

// The tool's answer: the reference, how its conditions compare with the driver's now, then the areas (or one)
export function expertComparisonText(
  header: ExpertReferenceHeader,
  areas: ExpertAreaComparison[],
  units: Units,
  asked?: string
): string {
  const dist = (feet: number) => `${roundBrakeChange(Math.abs(distanceFromFeet(feet, units)), units)} ${DISTANCE_UNIT[units]}`;
  const speed = (mph: number) => `${Math.abs(speedFromMph(mph, units)).toFixed(1)} ${SPEED_UNIT[units]}`;
  const lines = [
    `Expert reference: a lap by ${header.expertDriver}${header.lapSeconds ? ` (${header.lapSeconds.toFixed(3)} s)` : ''}, ` +
      `measured through the same focus areas as the driver's laps.`,
    header.reasons.length ? `Chosen for: ${header.reasons.map((r) => REASON_WORDS[r]).join(', ')}.` : '',
    `Conditions against the driver's now: ${COMPARABILITY_WORDS[header.comparability]}.`,
    ...(header.comparability === 'insufficientData' ? [] : header.conditionFacts.slice(0, 8).map((fact) => `- ${fact}`)),
    'These are measured differences. They say what the driver does differently, not why: a different driver, car ' +
      'state or conditions may contribute.',
    '',
  ].filter((line, i) => line !== '' || i > 0);

  const picked = asked ? findFocusArea(areas.map((a) => ({ ...a, name: a.area })), asked) : undefined;
  if (asked && !picked) {
    lines.push(`"${asked}" is in none of the measured focus areas (${areas.map((a) => describeAreaTurns(a.area)).join(', ')}), so it cannot be compared.`);
    return lines.join('\n');
  }
  const shown = picked ? [picked] : areas;
  if (shown.length === 0) {
    lines.push('No focus area was measured on both the driver\'s laps and the reference.');
    return lines.join('\n');
  }
  lines.push(picked ? 'Focus area:' : 'Focus areas, the driver\'s biggest loss to the expert on their best run first:');
  for (const a of shown) {
    const parts = [
      `best run ${signed(a.bestDeltaS, 3)} s against the expert, average of ${a.driverRuns} runs ${signed(a.averageDeltaS, 3)} s`,
      a.brakepointDeltaFt === null
        ? null
        : Math.abs(a.brakepointDeltaFt) < 3
          ? 'brakes at the same point as the expert'
          : `brakes ${dist(a.brakepointDeltaFt)} ${a.brakepointDeltaFt > 0 ? 'later' : 'earlier'} than the expert`,
      `peak brake ${Math.round(a.driverMaxBrakePct)}% (expert ${Math.round(a.expertMaxBrakePct)}%)`,
      a.driverTrailS !== null && a.expertTrailS !== null
        ? `trail braking ${a.driverTrailS.toFixed(2)} s (expert ${a.expertTrailS.toFixed(2)} s)`
        : null,
      Math.abs(a.minSpeedDeltaMph) < 0.3
        ? 'same minimum speed'
        : `minimum speed ${speed(a.minSpeedDeltaMph)} ${a.minSpeedDeltaMph > 0 ? 'faster' : 'slower'}`,
      Math.abs(a.exitSpeedDeltaMph) < 0.3
        ? 'same exit speed'
        : `exit speed ${speed(a.exitSpeedDeltaMph)} ${a.exitSpeedDeltaMph > 0 ? 'faster' : 'slower'}`,
      a.throttlePickupDeltaFt === null
        ? null
        : Math.abs(a.throttlePickupDeltaFt) < 3
          ? 'throttle back on at the same point'
          : `throttle back on ${dist(a.throttlePickupDeltaFt)} ${a.throttlePickupDeltaFt > 0 ? 'later' : 'earlier'}`,
      a.driverMaxSteeringDeg !== null && a.expertMaxSteeringDeg !== null
        ? `most steering ${Math.round(a.driverMaxSteeringDeg)}° (expert ${Math.round(a.expertMaxSteeringDeg)}°)`
        : null,
      a.driverApexGear !== null && a.expertApexGear !== null && a.driverApexGear !== a.expertApexGear
        ? `gear at the slowest point ${a.driverApexGear} (expert ${a.expertApexGear})`
        : null,
    ].filter(Boolean);
    lines.push(`- ${a.area}: ${parts.join('; ')}.`);
  }
  return lines.join('\n');
}

// The Race Engineer's rule while it has get_expert_reference
export const EXPERT_REFERENCE_ENGINEER_RULE =
  ' You have get_expert_reference: the driver\'s laps this session against an expert\'s lap of the same car and ' +
  'track, measured the same way. Call it when the driver asks how they compare with the expert or a fast driver, ' +
  'where they lose time to them, or for a technique question where the expert\'s numbers help. Say what the ' +
  'driver does differently with the numbers (brake later or earlier than the expert, minimum or exit speed, ' +
  'throttle), then one thing to try. Keep what the telemetry shows apart from what might cause it: never say a ' +
  'difference in conditions caused a difference, only that it may contribute, and only when the tool lists it. ' +
  'Never adjust a lap time for conditions. Never name the expert unless the driver asks who it is.';

// ---------------------------------------------------------------------------------------------------------------
// The Setup Engineer's view (docs/expert-references.md): the same comparison, read for one question, whether a
// handling problem is more likely the driving or the car. Where the driver's pedal work differs from the expert's
// (brakepoint, peak brake, trail braking, throttle), a handling difference there can come from the technique. Where
// it matches but the driver still needs more lock for the same or less speed, the car's balance (setup, tires) is the
// likelier place to look, though a tighter line can't be ruled out, as live laps have no track positions. Both, and
// it says the telemetry can't tell. Nothing here is a cause: these are signals for the engineer to weigh, with the
// expert's setup unknown beyond its type. VRS's slip and balance channels are left out: unverified, and the driver's
// laps have nothing to set them against.

// How big a difference has to be before it counts (a little over the spread between two runs of one driver)
export const SETUP_SIGNAL_THRESHOLDS = {
  brakepointFt: 15,
  peakBrakePct: 10,
  trailS: 0.3,
  throttlePickupFt: 20,
  steeringDeg: 5,
  steeringShare: 0.1,
  speedMph: 0.5,
  // An area where the driver's best run loses less than this isn't worth a setup change
  lossS: 0.05,
} as const;

export type TechniqueSignal =
  | 'brakesLater'
  | 'brakesEarlier'
  | 'brakesHarder'
  | 'brakesLighter'
  | 'trailsLonger'
  | 'trailsShorter'
  | 'throttleLater'
  | 'throttleEarlier';
export type BalanceSignal = 'moreLockSameOrLessSpeed' | 'lessLockSameOrMoreSpeed';
export type SetupEvidence = 'technique' | 'balance' | 'mixed' | 'matches';

export type AreaSetupReading = {
  area: string;
  bestDeltaS: number;
  technique: TechniqueSignal[];
  balance: BalanceSignal[];
  evidence: SetupEvidence;
};

export function readAreaForSetup(a: ExpertAreaComparison): AreaSetupReading {
  const t = SETUP_SIGNAL_THRESHOLDS;
  const technique: TechniqueSignal[] = [];
  if (a.brakepointDeltaFt !== null && Math.abs(a.brakepointDeltaFt) >= t.brakepointFt) {
    technique.push(a.brakepointDeltaFt > 0 ? 'brakesLater' : 'brakesEarlier');
  }
  if (Math.abs(a.driverMaxBrakePct - a.expertMaxBrakePct) >= t.peakBrakePct) {
    technique.push(a.driverMaxBrakePct > a.expertMaxBrakePct ? 'brakesHarder' : 'brakesLighter');
  }
  if (a.driverTrailS !== null && a.expertTrailS !== null && Math.abs(a.driverTrailS - a.expertTrailS) >= t.trailS) {
    technique.push(a.driverTrailS > a.expertTrailS ? 'trailsLonger' : 'trailsShorter');
  }
  if (a.throttlePickupDeltaFt !== null && Math.abs(a.throttlePickupDeltaFt) >= t.throttlePickupFt) {
    technique.push(a.throttlePickupDeltaFt > 0 ? 'throttleLater' : 'throttleEarlier');
  }
  const balance: BalanceSignal[] = [];
  if (a.driverMaxSteeringDeg !== null && a.expertMaxSteeringDeg !== null && a.expertMaxSteeringDeg > 0) {
    const diff = a.driverMaxSteeringDeg - a.expertMaxSteeringDeg;
    const big = Math.abs(diff) >= t.steeringDeg && Math.abs(diff) / a.expertMaxSteeringDeg >= t.steeringShare;
    if (big && diff > 0 && a.minSpeedDeltaMph <= t.speedMph) balance.push('moreLockSameOrLessSpeed');
    if (big && diff < 0 && a.minSpeedDeltaMph >= -t.speedMph) balance.push('lessLockSameOrMoreSpeed');
  }
  const evidence: SetupEvidence =
    technique.length && balance.length ? 'mixed' : technique.length ? 'technique' : balance.length ? 'balance' : 'matches';
  return { area: a.area, bestDeltaS: a.bestDeltaS, technique, balance, evidence };
}

const TECHNIQUE_WORDS: Record<TechniqueSignal, string> = {
  brakesLater: 'brakes later than the expert',
  brakesEarlier: 'brakes earlier than the expert',
  brakesHarder: 'brakes harder than the expert',
  brakesLighter: 'brakes lighter than the expert',
  trailsLonger: 'trails the brake longer than the expert',
  trailsShorter: 'releases the brake sooner than the expert',
  throttleLater: 'gets back on the throttle later than the expert',
  throttleEarlier: 'gets back on the throttle earlier than the expert',
};

const BALANCE_WORDS: Record<BalanceSignal, string> = {
  moreLockSameOrLessSpeed:
    'uses more steering lock than the expert for the same or less minimum speed (consistent with understeer, or with a tighter line)',
  lessLockSameOrMoreSpeed:
    'uses less steering lock than the expert for the same or more minimum speed (consistent with the car rotating more, or with a wider line)',
};

const EVIDENCE_WORDS: Record<SetupEvidence, string> = {
  technique: 'the driving differs here, so look at technique before the setup',
  balance: "the pedal work matches the expert's here, so the car's balance is the likelier place to look",
  mixed: 'both the driving and the steering differ here, so the telemetry cannot tell technique from setup',
  matches: "the driving and the steering match the expert's here",
};

// Lines of facts for the Setup Engineer's prompt: the reference's conditions and setup type against the driver's,
// then the focus areas where the driver's best run loses the most (up to four), each with what differs and what that
// points at. driverFixed: whether the driver's session is a fixed setup, null when not known
export function expertSetupFacts(
  header: ExpertReferenceHeader,
  areas: ExpertAreaComparison[],
  driverFixed: boolean | null
): string[] {
  const lines = [
    "Expert reference: a lap of this car and track by an expert, measured through the same focus areas as the driver's laps. " +
      `Conditions against the driver's now: ${COMPARABILITY_WORDS[header.comparability]}.`,
    ...(header.comparability === 'insufficientData' ? [] : header.conditionFacts.slice(0, 6).map((fact) => `- ${fact}`)),
  ];
  const type = header.expertSetupType ?? null;
  if (type === null) {
    lines.push("The expert's setup is not known, not even whether it was fixed or open.");
  } else if (driverFixed !== null && (type === 'fixed') !== driverFixed) {
    lines.push(
      `The expert drove ${type === 'fixed' ? 'a fixed' : 'an open'} setup and the driver is on ` +
        `${driverFixed ? 'a fixed' : 'an open'} one, so the two cars may well be set up differently.`
    );
  } else {
    lines.push(`The expert drove ${type === 'fixed' ? 'a fixed' : 'an open'} setup; its values are not known.`);
  }
  const losing = areas.filter((a) => a.bestDeltaS >= SETUP_SIGNAL_THRESHOLDS.lossS).slice(0, 4);
  if (losing.length === 0) {
    lines.push("On their best runs the driver loses nothing worth a setup change to the expert in the focus areas measured on both.");
    return lines;
  }
  lines.push('Where the driver loses the most to the expert on their best run, and what the telemetry points at:');
  for (const a of losing) {
    const r = readAreaForSetup(a);
    const what = [...r.technique.map((s) => TECHNIQUE_WORDS[s]), ...r.balance.map((s) => BALANCE_WORDS[s])];
    lines.push(`- ${a.area}: ${a.bestDeltaS.toFixed(2)} s slower; ${what.length ? `the driver ${what.join(', ')}; ` : ''}${EVIDENCE_WORDS[r.evidence]}.`);
  }
  lines.push(
    "Steering is compared without track positions, so a different line is always possible. The expert's tire slip " +
      "and balance channels are not used: they are unverified and the driver's laps have nothing to compare them with."
  );
  return lines;
}

// The Setup Engineer's rule while its facts include an expert reference
export const EXPERT_REFERENCE_SETUP_RULE =
  " The facts include the driver's laps against an expert's lap of the same car and track. Use them to judge " +
  'whether the problem is the driving or the car before suggesting a change: where they say the driving differs, ' +
  'give the driving change first and say a setup change may not be needed; where they say the pedal work matches ' +
  "but the steering points at the balance, that supports a setup change for the phase the driver describes; where " +
  'they say the telemetry cannot tell, say so plainly. Never call the expert\'s setup better or tell the driver to ' +
  "copy it, as its values are unknown, and never say a difference in conditions caused anything, only that it may " +
  'contribute. Never name the expert.';

// The In-Car AI Coach's lap callouts' rule while they have get_expert_reference (inCarCoach.ts). The callouts are one
// short spoken sentence at speed, so the reference is one more source for the next change, never a lecture: it may
// pick which focus area matters most or put a number on the change, compared with the driver's own laps first
export const EXPERT_REFERENCE_CALLOUT_RULE =
  ' You also have get_expert_reference: the driver\'s laps this session against an expert\'s lap of the same car and ' +
  'track, measured the same way. Call it once, after the Debrief Coach tools. Use it to choose or sharpen a callout ' +
  'when it agrees with what the driver\'s own laps show, or when their own laps show nothing clear (for example a ' +
  'focus area where the reference lap brakes later, or carries more speed through the slowest point, with the ' +
  'tool\'s number in the driver\'s units). Keep each callout to one change and one number, call it "the reference lap", never ' +
  'name the expert, never say a difference in conditions caused anything, and never adjust a time for conditions. ' +
  'When the tool says the conditions are significantly different, prefer the driver\'s own laps. The brakepoint ' +
  'verdicts and the cold-tire rule still decide any brake-later advice.';

// The Debrief Coach's rule while it has get_expert_reference. Its fixes are checked against the brakepoint verdicts
// (brakeContradictions), which come from the driver's own fast and slow runs, so those still decide. The route never
// tells it the expert's name
export const EXPERT_REFERENCE_DEBRIEF_RULE =
  ' You also have get_expert_reference: these laps against a reference lap of the same car and track by a faster driver, ' +
  'measured the same way. Call it once, after get_session_overview. It shows what the driver\'s own laps cannot: time every ' +
  'one of their runs gives away. Use it to choose between fixes, to sharpen one, or, in an area where their fast and slow ' +
  'runs show nothing clear, to aim part of the way towards its figure, saying it comes from the reference lap. ' +
  'timeGainSeconds stays the time to their own best run. Any brakepoint fix still follows the brakepoint verdict. ' +
  'Call it "the reference lap", never say a difference in conditions caused anything, never adjust a time for ' +
  'conditions, and when the tool says the conditions are significantly different, prefer the driver\'s own laps.';

// Whether a callout names the expert: their whole name, or a word of it of 4 letters or more (a surname said alone)
export function namesExpert(text: string, expertDriver: string): boolean {
  const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const name = words(expertDriver);
  if (name.length === 0) return false;
  const said = words(text);
  const whole = said.some((_, i) => name.every((word, j) => said[i + j] === word));
  return whole || name.some((word) => word.length >= 4 && said.includes(word));
}
