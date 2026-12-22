// The Steering Input Comparison lesson, authored by fixed rules from the measured evidence (docs/visual-coaching.md,
// Phase 1). The Visual Lesson Generator's AI will write lessons in this same shape later; this builder is the
// deterministic baseline it's checked against. Every number in a caption comes from an Evidence item. Pure.

import { distanceFromMeters, DISTANCE_UNIT, SPEED_UNIT, speedFromMetersPerSecond, type Units } from '../units.ts';
import { timeAtDistance } from './align.ts';
import { steeringReversals, type Evidence } from './evidence.ts';
import { LESSON_SCHEMA_VERSION, type Chapter, type LessonAction, type LessonDefinition, type NarrationSegment } from './lessonSchema.ts';
import type { TelemetrySegment } from './segment.ts';
import type { VisualCoachingText } from '../i18n/dictionaries/visualCoachingText.ts';

export const STEERING_FINDINGS = ['corrections', 'abrupt', 'moreLock', 'lessLock', 'similar'] as const;
export type SteeringFinding = (typeof STEERING_FINDINGS)[number];

// How big a difference has to be before the lesson calls it one
export const FINDING_THRESHOLDS = {
  extraReversals: 2, // more wheel direction changes than the reference
  lockShare: 0.1, // 10% more or less lock...
  lockDeg: 5, // ...and at least 5°
  rateShare: 0.25, // 25% faster wheel movement...
  rateDegPerS: 30, // ...and at least 30°/s
} as const;

const byId = (evidence: Evidence[], id: string) => evidence.find((e) => e.id === id) ?? null;
const both = (e: Evidence | null): e is Evidence & { driverValue: number; referenceValue: number } =>
  !!e && e.driverValue !== null && e.referenceValue !== null;

// The steering difference the lesson teaches, the most important first
export function steeringFinding(evidence: Evidence[]): SteeringFinding {
  const t = FINDING_THRESHOLDS;
  const reversals = byId(evidence, 'ev-reversals');
  if (both(reversals) && reversals.driverValue - reversals.referenceValue >= t.extraReversals) return 'corrections';
  const rate = byId(evidence, 'ev-steering-rate');
  if (both(rate) && rate.driverValue >= rate.referenceValue * (1 + t.rateShare) && rate.driverValue - rate.referenceValue >= t.rateDegPerS) return 'abrupt';
  const gap = byId(evidence, 'ev-steering-gap');
  if (both(gap)) {
    const diff = gap.driverValue - gap.referenceValue;
    if (Math.abs(diff) >= t.lockDeg && Math.abs(diff) >= gap.referenceValue * t.lockShare) return diff > 0 ? 'moreLock' : 'lessLock';
  }
  return 'similar';
}

const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? String(values[key]) : all));

export function formatters(units: Units, locale: string) {
  const number = (v: number, digits: number) => v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return {
    deg: (v: number) => `${number(v, 0)}°`,
    degPerS: (v: number) => `${number(v, 0)}°/s`,
    seconds: (v: number) => `${number(v, 2)} s`,
    speed: (ms: number) => `${number(speedFromMetersPerSecond(ms, units), 0)} ${SPEED_UNIT[units]}`,
    distance: (m: number) => `${number(distanceFromMeters(m, units), 0)} ${DISTANCE_UNIT[units]}`,
    count: (v: number) => number(v, 0),
    plain: (v: number, digits: number) => number(v, digits),
  };
}
export type Formatters = ReturnType<typeof formatters>;

export function formatEvidence(e: Evidence, value: number, f: Formatters): string {
  switch (e.unit) {
    case 's': return f.seconds(value);
    case 'm/s': return f.speed(value);
    case 'deg': return f.deg(value);
    case 'deg/s': return f.degPerS(value);
    case 'm': return f.distance(value);
    case 'count': return f.count(value);
  }
}

export type SteeringLessonInput = {
  driver: TelemetrySegment;
  reference: TelemetrySegment;
  evidence: Evidence[];
  track: { key: string; name: string };
  car: string;
  area: { name: string; fromM: number; toM: number };
  driverLapId: number;
  referenceId: string;
  text: VisualCoachingText['lesson'];
  units: Units;
  locale: string;
};

const PRIORITY_SECONDS = { high: 0.2, medium: 0.05 };
const MAX_REVERSAL_MARKERS = 6;

export function buildSteeringLesson(input: SteeringLessonInput): LessonDefinition {
  const { driver, reference, evidence, area, text } = input;
  const f = formatters(input.units, input.locale);
  const finding = steeringFinding(evidence);
  const findingText = text.findings[finding];
  const chapters: Chapter[] = [];
  const actions: LessonAction[] = [];
  const narration: NarrationSegment[] = [];
  let at = 0;
  const chapter = (id: keyof VisualCoachingText['lesson']['chapters'], scene: Chapter['scene'], ms: number) => {
    const c = { id, title: text.chapters[id], startMs: at, endMs: at + Math.round(ms), scene };
    chapters.push(c);
    at = c.endMs;
    return c;
  };
  // Captions split evenly across the chapter, in order, never overlapping
  const say = (c: Chapter, lines: string[]) => {
    const span = (c.endMs - c.startMs) / lines.length;
    lines.forEach((line, i) =>
      narration.push({ id: `${c.id}-${i}`, startMs: Math.round(c.startMs + i * span), endMs: Math.round(c.startMs + (i + 1) * span), text: line })
    );
  };
  const values = (e: Evidence | null) => (both(e) ? { driver: formatEvidence(e, e.driverValue, f), reference: formatEvidence(e, e.referenceValue, f) } : null);

  const gap = byId(evidence, 'ev-steering-gap');
  const critical = both(gap) && gap.driverAtM !== null && gap.driverAtM !== undefined ? gap.driverAtM : (area.fromM + area.toM) / 2;
  const criticalEvidence = finding === 'corrections' ? byId(evidence, 'ev-reversals') : finding === 'abrupt' ? byId(evidence, 'ev-steering-rate') : gap;
  const lengthM = Math.min(driver.lengthM, reference.lengthM);
  const placeArea = { area: area.name, track: input.track.name };

  // 1. The whole corner, cars waiting at the start line
  const overview = chapter('overview', 'corner-overview', 4500);
  actions.push({ type: 'setLayout', startMs: overview.startMs, endMs: overview.endMs, layout: 'overview' });
  say(overview, [fill(text.intro, placeArea)]);

  // 2. Into the corner at real speed, both cars at the same place
  const toCritical = Math.max(0.5, timeAtDistance(driver, critical));
  const approach = chapter('approach', 'approach', Math.max(2500, toCritical * 1000));
  actions.push(
    { type: 'setLayout', startMs: approach.startMs, endMs: approach.endMs, layout: 'split' },
    { type: 'animateVehicles', startMs: approach.startMs, endMs: approach.endMs, mode: 'distance', from: 0, to: critical }
  );
  say(approach, [text.approach]);

  // 3. The key moment, held
  const key = chapter('critical', 'critical-moment', 7000);
  actions.push(
    { type: 'holdFrame', startMs: key.startMs, endMs: key.endMs },
    { type: 'setLayout', startMs: key.startMs, endMs: key.endMs, layout: 'wheels' }
  );
  if (both(gap)) {
    actions.push(
      { type: 'showMarker', startMs: key.startMs, endMs: key.endMs, marker: 'steeringGap', source: 'both', atM: critical, evidenceId: gap.id },
      { type: 'highlightTelemetry', startMs: key.startMs, endMs: key.endMs, channel: 'steering', source: 'both', fromM: Math.max(0, critical - 15), toM: Math.min(lengthM, critical + 15), evidenceId: gap.id }
    );
    const v = values(gap)!;
    actions.push({ type: 'showAnnotation', startMs: key.startMs, endMs: key.endMs, anchor: 'wheels', text: fill(text.gapNumbers, v), evidenceId: gap.id });
  }
  if (criticalEvidence) actions.push({ type: 'showMeasurement', startMs: key.startMs, endMs: key.endMs, evidenceId: criticalEvidence.id });
  const criticalValues = values(criticalEvidence) ?? { driver: '–', reference: '–' };
  say(key, [fill(findingText.critical, { ...placeArea, ...criticalValues })]);

  // 4. The steering trace over the area
  const detail = chapter('detail', 'technique-detail', 7000);
  actions.push(
    { type: 'setLayout', startMs: detail.startMs, endMs: detail.endMs, layout: 'telemetry' },
    { type: 'emphasizeChannel', startMs: detail.startMs, endMs: detail.endMs, channel: 'steering' },
    { type: 'zoomCorner', startMs: detail.startMs, endMs: detail.endMs, fromM: area.fromM, toM: area.toM }
  );
  const reversals = byId(evidence, 'ev-reversals');
  if (finding === 'corrections' && reversals) {
    const places = steeringReversals(driver, area.fromM, area.toM).atM.slice(0, MAX_REVERSAL_MARKERS);
    for (const atM of places) actions.push({ type: 'showMarker', startMs: detail.startMs, endMs: detail.endMs, marker: 'reversal', source: 'driver', atM, evidenceId: reversals.id });
  }
  const rate = byId(evidence, 'ev-steering-rate');
  if (finding === 'abrupt' && rate?.driverAtM != null) {
    actions.push({ type: 'highlightTelemetry', startMs: detail.startMs, endMs: detail.endMs, channel: 'steering', source: 'driver', fromM: Math.max(0, rate.driverAtM - 10), toM: Math.min(lengthM, rate.driverAtM + 10), evidenceId: rate.id });
  }
  const turnIn = byId(evidence, 'ev-turn-in');
  if (turnIn?.driverAtM != null) actions.push({ type: 'showMarker', startMs: detail.startMs, endMs: detail.endMs, marker: 'turnIn', source: 'driver', atM: turnIn.driverAtM, evidenceId: turnIn.id });
  if (turnIn?.referenceAtM != null) actions.push({ type: 'showMarker', startMs: detail.startMs, endMs: detail.endMs, marker: 'turnIn', source: 'reference', atM: turnIn.referenceAtM, evidenceId: turnIn.id });
  say(detail, [findingText.detail]);

  // 5. Time-aligned, half speed: the gap opening up
  const replaySeconds = Math.max(timeAtDistance(driver, area.toM), timeAtDistance(reference, area.toM));
  const replay = chapter('replay', 'expert-replay', Math.max(3000, replaySeconds * 2000));
  actions.push(
    { type: 'setLayout', startMs: replay.startMs, endMs: replay.endMs, layout: 'split' },
    { type: 'animateVehicles', startMs: replay.startMs, endMs: replay.endMs, mode: 'time', from: 0, to: replaySeconds }
  );
  say(replay, [text.replay]);

  // 6. What it cost, measured
  const result = chapter('result', 'result', 9000);
  actions.push(
    { type: 'setLayout', startMs: result.startMs, endMs: result.endMs, layout: 'telemetry' },
    { type: 'emphasizeChannel', startMs: result.startMs, endMs: result.endMs, channel: 'timeDelta' }
  );
  const areaTime = byId(evidence, 'ev-area-time');
  const resultLines: string[] = [];
  let delta = 0;
  if (both(areaTime)) {
    delta = areaTime.driverValue - areaTime.referenceValue;
    actions.push({ type: 'showMeasurement', startMs: result.startMs, endMs: result.endMs, evidenceId: areaTime.id });
    resultLines.push(
      fill(delta >= 0 ? text.resultSlower : text.resultFaster, { ...placeArea, ...values(areaTime)!, delta: f.plain(Math.abs(delta), 2) })
    );
  }
  const [minSpeed, exitSpeed] = [byId(evidence, 'ev-min-speed'), byId(evidence, 'ev-exit-speed')];
  if (both(minSpeed) && both(exitSpeed)) {
    actions.push(
      { type: 'showMeasurement', startMs: result.startMs, endMs: result.endMs, evidenceId: minSpeed.id },
      { type: 'showMeasurement', startMs: result.startMs, endMs: result.endMs, evidenceId: exitSpeed.id }
    );
    resultLines.push(
      fill(text.resultSpeeds, {
        driverMin: f.speed(minSpeed.driverValue), referenceMin: f.speed(minSpeed.referenceValue),
        driverExit: f.speed(exitSpeed.driverValue), referenceExit: f.speed(exitSpeed.referenceValue),
      })
    );
  }
  resultLines.push(text.resultCaveat);
  say(result, resultLines);

  // 7. Practice
  const practiceText = text.practice[finding];
  const practice = chapter('practice', 'practice', 8000);
  actions.push({ type: 'setLayout', startMs: practice.startMs, endMs: practice.endMs, layout: 'practice' });
  const instructions = fill(practiceText.instructions, placeArea);
  say(practice, [instructions]);

  return {
    schemaVersion: LESSON_SCHEMA_VERSION,
    template: 'steering-comparison',
    finding,
    title: fill(text.titles[finding], placeArea),
    // Fixed until Driver Rating personalizes lessons (Phase 6)
    difficulty: 'intermediate',
    priority: delta >= PRIORITY_SECONDS.high ? 'high' : delta >= PRIORITY_SECONDS.medium ? 'medium' : 'low',
    durationMs: at,
    track: input.track,
    car: input.car,
    area,
    telemetry: { driverLapId: input.driverLapId, referenceId: input.referenceId, comparisonMode: 'distance', lengthM },
    chapters,
    actions,
    narration,
    practiceExercise: {
      title: practiceText.title,
      instructions,
      successMetric: finding === 'corrections' ? 'steeringReversals' : finding === 'abrupt' ? 'peakSteeringRate' : finding === 'similar' ? 'areaTime' : 'peakSteering',
    },
  };
}
