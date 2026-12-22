// The Steering Input Comparison lesson, authored by fixed rules from the measured evidence (docs/visual-coaching.md,
// Phase 1). The Visual Lesson Generator's AI will write lessons in this same shape later; this builder is the
// deterministic baseline it's checked against. Every number in a caption comes from an Evidence item. Pure.

import { steeringReversals, type Evidence } from './evidence.ts';
import type { LessonDefinition } from './lessonSchema.ts';
import { both, byId, clamp01, LessonWriter, type Assessment, type TemplateInput, type TemplateModule } from './lessonWriter.ts';

// Kept here too for the modules that read them from the steering template
export { fill, formatEvidence, formatters, type Formatters } from './format.ts';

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

// How strongly the evidence shows the finding (0-1), for choosing between templates
export function assessSteering(evidence: Evidence[]): Assessment {
  if (!both(byId(evidence, 'ev-peak-steering'))) return null;
  const finding = steeringFinding(evidence);
  const [reversals, rate, gap] = [byId(evidence, 'ev-reversals'), byId(evidence, 'ev-steering-rate'), byId(evidence, 'ev-steering-gap')];
  const strength =
    finding === 'corrections' && both(reversals) ? clamp01((reversals.driverValue - reversals.referenceValue) / 4)
    : finding === 'abrupt' && both(rate) ? clamp01(0.4 + (rate.driverValue / Math.max(1, rate.referenceValue) - 1))
    : (finding === 'moreLock' || finding === 'lessLock') && both(gap) ? clamp01(Math.abs(gap.driverValue - gap.referenceValue) / 20)
    : 0;
  return { finding, strength };
}

export type SteeringLessonInput = TemplateInput;

const MAX_REVERSAL_MARKERS = 6;

export function buildSteeringLesson(input: TemplateInput): LessonDefinition {
  const { evidence, area, text } = input;
  const w = new LessonWriter(input);
  const finding = steeringFinding(evidence);
  const findingText = text.findings[finding];
  const gap = byId(evidence, 'ev-steering-gap');
  const critical = both(gap) && gap.driverAtM != null ? gap.driverAtM : (area.fromM + area.toM) / 2;
  const criticalEvidence = finding === 'corrections' ? byId(evidence, 'ev-reversals') : finding === 'abrupt' ? byId(evidence, 'ev-steering-rate') : gap;

  w.overview(text);
  w.approach(text, critical, text.approach);

  // 3. The key moment, held
  const key = w.held(text, 'wheels');
  if (both(gap)) {
    w.act(
      { type: 'showMarker', startMs: key.startMs, endMs: key.endMs, marker: 'steeringGap', source: 'both', atM: critical, evidenceId: gap.id },
      { type: 'highlightTelemetry', startMs: key.startMs, endMs: key.endMs, channel: 'steering', source: 'both', ...w.around(critical, 15), evidenceId: gap.id },
      { type: 'showAnnotation', startMs: key.startMs, endMs: key.endMs, anchor: 'wheels', text: w.fill(text.gapNumbers, w.values(gap)!), evidenceId: gap.id }
    );
  }
  if (criticalEvidence) w.act({ type: 'showMeasurement', startMs: key.startMs, endMs: key.endMs, evidenceId: criticalEvidence.id });
  w.say(key, [w.fill(findingText.critical, w.values(criticalEvidence) ?? { driver: '–', reference: '–' })]);

  // 4. The steering trace over the area
  const detail = w.detail('detail', text.chapters.detail, 'steering');
  const reversals = byId(evidence, 'ev-reversals');
  if (finding === 'corrections' && reversals) {
    for (const atM of steeringReversals(input.driver, area.fromM, area.toM).atM.slice(0, MAX_REVERSAL_MARKERS)) {
      w.act({ type: 'showMarker', startMs: detail.startMs, endMs: detail.endMs, marker: 'reversal', source: 'driver', atM, evidenceId: reversals.id });
    }
  }
  const rate = byId(evidence, 'ev-steering-rate');
  if (finding === 'abrupt' && rate?.driverAtM != null) {
    w.act({ type: 'highlightTelemetry', startMs: detail.startMs, endMs: detail.endMs, channel: 'steering', source: 'driver', ...w.around(rate.driverAtM, 10), evidenceId: rate.id });
  }
  w.markers(detail, 'turnIn', byId(evidence, 'ev-turn-in'));
  w.say(detail, [findingText.detail]);

  w.replay(text);
  const delta = w.result(text, [], [text.resultCaveat]);
  const practiceText = text.practice[finding];
  const instructions = w.fill(practiceText.instructions);
  w.practice(text, instructions);

  return w.definition({
    template: 'steering-comparison',
    finding,
    title: w.fill(text.titles[finding]),
    charts: ['steering', 'speed', 'timeDelta'],
    delta,
    practice: {
      title: practiceText.title,
      instructions,
      successMetric: finding === 'corrections' ? 'steeringReversals' : finding === 'abrupt' ? 'peakSteeringRate' : finding === 'similar' ? 'areaTime' : 'peakSteering',
    },
  });
}

export const steeringTemplate: TemplateModule = { id: 'steering-comparison', assess: assessSteering, build: buildSteeringLesson };
