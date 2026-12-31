import { baseName, checkLine } from '../broadcastValidation.ts';
import { roundedBrakeFigures } from '../brakeFigures.ts';
import { hasTrackPosition } from '../trackPositions.ts';
import { distanceFromMeters, speedFromMetersPerSecond, type Units } from '../units.ts';
import { CONTACT, numbersIn } from './commentary.ts';
import type { ViewEvent } from './edits.ts';
import type { IncidentReview, Missing, StepCode } from './incidentReview.ts';
import type { RaceMeta } from './schemas.ts';
import type { EventType } from './types.ts';

// What the AI may say about an incident (docs/ai-race-director.md, Incident review): the facts it's given, and the checks
// each part of its answer passes before the driver sees it. A coach's opinion with its doubts, never a ruling: nobody is
// called at fault, and it can only lean on what was measured. Pure.

export const AVOIDABLE = ['perhaps', 'probablyNot', 'cannotTell'] as const;
export type Avoidable = (typeof AVOIDABLE)[number];
export const PARTS = ['developed', 'overlap', 'braking', 'factors', 'avoidableWhy', 'alternatives', 'advice', 'doubts'] as const;
export type Part = (typeof PARTS)[number];
export const LISTS = ['factors', 'alternatives', 'advice', 'doubts'] as const satisfies readonly Part[];
// A part that couldn't be written within the rules is empty, and the page says nothing in its place
export type Assessment = { developed: string; overlap: string; braking: string; factors: string[]; avoidable: Avoidable; avoidableWhy: string; alternatives: string[]; advice: string[]; doubts: string[] };
const LIMITS: Record<Part, { items: number; length: number }> = {
  developed: { items: 1, length: 900 }, overlap: { items: 1, length: 600 }, braking: { items: 1, length: 700 }, avoidableWhy: { items: 1, length: 500 },
  factors: { items: 4, length: 300 }, alternatives: { items: 3, length: 300 }, advice: { items: 3, length: 300 }, doubts: { items: 4, length: 300 },
};

const TYPES: Partial<Record<EventType, string>> = {
  incidentPoints: 'incident points were given', offTrack: 'a car left the track', possibleSpin: 'possibly a spin', suddenSlowdown: 'a car suddenly lost a lot of speed', stoppedOnTrack: 'a car stopped on or beside the track',
  possibleContact: 'possibly contact: cars were close together when it went wrong, but contact itself is never recorded', possibleMultiCarIncident: 'possibly an incident of several cars at one place', possibleNearMiss: 'possibly a near miss',
  towOrReset: 'a car was moved back to the pits', leftTheWorld: 'a car disappeared from the track',
};
const STEPS: Record<StepCode, string> = {
  follows: 'is behind the other car', leads: 'is ahead of the other car', overlap: 'the two are within a car length along the road, so may have been alongside', passes: 'gets ahead of the other car', passed: 'drops behind the other car',
  lifts: 'comes off the throttle', brakes: 'begins to brake', offTrack: 'leaves the track', slows: 'loses speed', stops: 'comes to a stop', points: 'is given incident points',
};
const MISSING_FACTS: Record<Missing, string> = {
  room: 'how far apart the cars were across the track, so racing room', contact: 'whether cars touched', intent: 'what the drivers saw, heard or meant', otherInputs: 'the other car’s brakes, throttle and steering',
  ownInputs: 'the driver’s own brakes, throttle and steering, as no lap file covers this moment', notInIt: 'the driver wasn’t in this incident, so nobody’s brakes, throttle or steering are known',
  otherSpeeds: 'other cars’ measured speed: theirs is estimated from their positions', coarse: 'positions between samples', length: 'distances, as the track’s length isn’t known', usual: 'how the driver usually takes this place', gaps: 'positions for part of it',
};

// Whether anything measured can bear on it at all; the AI may still say it can't tell
export const canJudge = (review: Pick<IncidentReview, 'own' | 'inputs' | 'at'>) =>
  review.own && !!review.inputs && review.inputs.rows.some((row, k) => row && Math.abs(review.inputs!.from + k * review.inputs!.step - review.at) < 2);

export function assessmentFacts(event: ViewEvent, review: IncidentReview, meta: RaceMeta, units: Units) {
  const drivers = new Map(meta.drivers.map((d) => [d.carIdx, d]));
  const name = (car: number | null) => (car !== null && drivers.has(car) ? baseName(drivers.get(car)!.name) || undefined : undefined);
  const metric = units === 'metric';
  const speed = (v: number | null | undefined) => (v == null ? undefined : `${Math.round(speedFromMetersPerSecond(v, units))} ${metric ? 'km/h' : 'mph'}`);
  const distance = (m: number | null | undefined) => (m == null ? undefined : `${Math.round(distanceFromMeters(m, units))} ${metric ? 'm' : 'ft'}`);
  const brakeDistance = (m: number) => (metric ? `${Math.max(1, Math.round(Math.abs(m)))} m` : `${Math.max(5, Math.round(Math.abs(m) / 0.3048 / 5) * 5)} ft`);
  const seconds = (s: number | null | undefined) => (s == null ? undefined : `${s.toFixed(1)} s`);
  const near = (t: number) => Math.round((review.at + t - review.from) / review.step);
  const moments = [-4, -2, -1, 0, 1, 2].filter((t) => near(t) >= 0 && near(t) < (review.cars[0]?.pcts.length ?? 0));
  const two = review.cars.filter((c) => c.car === review.subject || c.car === review.other);
  const row = (t: number) => review.inputs?.rows[Math.round((review.at + t - review.inputs.from) / review.inputs.step)];
  return {
    incident: {
      what: TYPES[event.type] ?? 'something the driver marked themselves', confidence: event.custom ? undefined : event.confidence >= 0.8 ? 'high' : event.confidence >= 0.55 ? 'medium' : 'low',
      track: [meta.track, meta.trackConfig].filter(Boolean).join(', '), lap: event.lap ?? undefined, corner: event.place ?? undefined, incidentPoints: review.own ? (event.incidentPoints ?? undefined) : undefined,
    },
    reviewedDriver: { name: name(review.subject), isTheReader: review.own, car: drivers.get(review.subject)?.car ?? undefined },
    otherCar: review.other === null ? undefined : { name: name(review.other), car: drivers.get(review.other)?.car ?? undefined, namedByTheEvent: review.otherNamed, note: review.otherNamed ? undefined : 'only the car nearest; it may have had nothing to do with it' },
    alsoInIt: review.cars.filter((c) => c.involved && c.car !== review.subject && c.car !== review.other).map((c) => name(c.car)).filter(Boolean),
    // secondsFromIncident: before it is negative
    sequence: review.steps.map((s) => ({
      secondsFromIncident: s.t, driver: name(s.car), what: STEPS[s.code], other: name(s.other),
      ...(s.code === 'follows' || s.code === 'leads' ? { gap: seconds(s.a), distance: distance(s.b) } : {}),
      ...(s.code === 'overlap' ? { lasted: seconds(s.a) } : {}), ...(s.code === 'brakes' ? { atSpeed: speed(s.a), peakPressure: s.b === null ? undefined : `${Math.round(s.b / 5) * 5}%` } : {}),
      ...(s.code === 'slows' ? { fromSpeed: speed(s.a), toSpeed: speed(s.b) } : {}), ...(s.code === 'points' ? { points: s.a ?? undefined } : {}),
    })),
    around: moments.map((t) => {
      const inputs = row(t);
      const metres = review.gapMeters[near(t)];
      return {
        secondsFromIncident: t, speeds: two.map((c) => ({ driver: name(c.car), speed: speed(c.speeds[near(t)]), estimated: c.estimated || undefined })),
        gap: review.other === null ? undefined : { ahead: metres == null ? undefined : metres >= 0 ? name(review.subject) : name(review.other), seconds: seconds(review.gapSeconds[near(t)]), distance: distance(metres == null ? null : Math.abs(metres)) },
        reviewedDriversInputs: inputs ? { throttle: `${inputs[3]}%`, brake: `${Math.round(inputs[4] / 5) * 5}%`, steering: `${Math.abs(inputs[5])}° ${inputs[5] > 0 ? 'right' : 'left'}` } : undefined,
      };
    }),
    againstTheirOwnOtherLaps: review.usual
      ? {
          laps: review.usual.laps, braked: review.usual.brakeMeters === null ? undefined : Math.abs(review.usual.brakeMeters) < 1.5 ? 'where they usually do' : `${brakeDistance(review.usual.brakeMeters)} ${review.usual.brakeMeters > 0 ? 'later' : 'earlier'} than usual`,
          speedThere: review.usual.speed === null ? undefined : Math.abs(review.usual.speed) < 0.5 ? 'as usual' : `${speed(Math.abs(review.usual.speed))} ${review.usual.speed > 0 ? 'faster' : 'slower'} than usual`,
        }
      : undefined,
    notKnown: review.missing.map((m) => MISSING_FACTS[m]),
    mayJudgeAvoidable: canJudge(review),
  };
}
export type AssessmentFacts = ReturnType<typeof assessmentFacts>;

// Blame, penalties and rulings, in the site's languages: not this page's to give
const word = (list: string) => new RegExp(String.raw`(?<!\p{L})(?:${list})`, 'iu');
const RULING = word(
  String.raw`fault(?!\p{L})|at fault|blam\p{L}*|guilt\p{L}*|culpab\p{L}*|penalt\p{L}*|penali[sz]\p{L}*|responsib\p{L}*|steward\p{L}*|reckless\p{L}*|illegal\p{L}*|` +
  String.raw`schuld\p{L}*|verschuld\p{L}*|straf\p{L}*|verantwort\p{L}*|kommissar\p{L}*|` +
  String.raw`culpa\p{L}*|respons[aá]\p{L}*|penali[sz]a\p{L}*|sanci\p{L}*|comisari\p{L}*|puni[çd]\p{L}*|comiss[aá]ri\p{L}*|` +
  String.raw`fautif\p{L}*|fautiv\p{L}*|en faute|sa faute|la faute|coupable\p{L}*|pénali\p{L}*|sanction\p{L}*|commissaire\p{L}*|` +
  String.raw`colp(?:a|e|evol\p{L}*)(?!\p{L})|penalit\p{L}*|penalizz\p{L}*|sanzion\p{L}*|commissar\p{L}*`
);

// The gaps between the cars it was given, out of the text: "21 m along the road" is how far apart they were, not a place
const GAP = /(?:\d+(?:[.,]\d+)?\s*(?:[–—-]|to|bis|a|à|e|y|et|und|and)\s*)?(\d+)\s*(?:m|ft|feet|foot|met(?:er|re)s?|Metern?|metros?|mètres?|metri|Fuß|pies|pieds|piedi|pés)(?!\p{L})/giu;
function withoutGaps(text: string, facts: AssessmentFacts): string {
  const given = new Set([...facts.sequence.map((s) => s.distance), ...facts.around.map((a) => a.gap?.distance)].filter((d) => d !== undefined).map((d) => parseInt(d, 10)));
  return text.replace(GAP, (whole, n) => (given.has(Number(n)) ? '' : whole));
}

export function partProblem(text: string, facts: AssessmentFacts, event: Pick<ViewEvent, 'type'>, meta: RaceMeta): string | null {
  if (hasTrackPosition(withoutGaps(text, facts))) return 'it says where on the track something happens';
  const ruling = RULING.exec(text);
  if (ruling) return `it judges who was at fault or speaks of penalties (“${ruling[0]}”)`;
  if (CONTACT.test(text) && event.type !== 'possibleContact' && event.type !== 'possibleMultiCarIncident') return 'it speaks of contact, which nothing measured suggests';
  const whole = new Set<number>([0, 1, 2, 3]);
  const decimals = new Set<string>();
  numbersIn(facts, whole, decimals);
  const names = [facts.reviewedDriver.name, facts.otherCar?.name, ...facts.alsoInIt].filter((n): n is string => !!n);
  const checked = checkLine(text, { allowedNames: names, fieldNames: meta.drivers.map((d) => d.name), allowedNumbers: [...whole], allowedDecimals: [...decimals], allowFastestLap: false });
  return checked.ok ? null : `${checked.reason}: ${checked.detail}`;
}

export type Written = Omit<Assessment, 'avoidable'> & { avoidable: string };
// The parts of an answer that can be used, and why the others can't
export function checkAssessment(raw: Written, problemOf: (text: string) => string | null): { good: Partial<Assessment>; wrong: string[] } {
  const good: Record<string, unknown> = {};
  const wrong: string[] = [];
  for (const part of PARTS) {
    const list = (LISTS as readonly Part[]).includes(part);
    const texts = [raw[part]].flat().filter((t): t is string => typeof t === 'string').map((t) => roundedBrakeFigures(t.trim())).filter(Boolean).slice(0, LIMITS[part].items);
    const fine = texts.filter((t) => {
      const problem = t.length > LIMITS[part].length ? 'it is too long' : problemOf(t);
      if (problem) wrong.push(`${part}: ${problem}`);
      return !problem;
    });
    if (list) good[part] = fine;
    else if (fine.length > 0 || texts.length === 0) good[part] = fine[0] ?? '';
  }
  return { good: good as Partial<Assessment>, wrong };
}

// The answer as it's kept. Nothing measured to judge by means it can't be told, whatever was written; and an answer
// without how it developed, or with nothing to learn, is no assessment
export function finishAssessment(parts: Partial<Assessment>, avoidable: string, judge: boolean): Assessment | null {
  const verdict = judge && (AVOIDABLE as readonly string[]).includes(avoidable) ? (avoidable as Avoidable) : 'cannotTell';
  const done: Assessment = {
    developed: parts.developed ?? '', overlap: parts.overlap ?? '', braking: parts.braking ?? '', factors: parts.factors ?? [], avoidable: verdict, avoidableWhy: verdict === avoidable ? (parts.avoidableWhy ?? '') : '',
    alternatives: parts.alternatives ?? [], advice: parts.advice ?? [], doubts: parts.doubts ?? [],
  };
  return done.developed && done.advice.length + done.alternatives.length > 0 ? done : null;
}
