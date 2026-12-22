// The Trail Braking lesson (docs/visual-coaching.md, Phase 2): how much brake each lap still had on at its turn-in,
// how far it braked while turning, and how quickly the brake came off from its peak. Pure.

import type { Evidence } from './evidence.ts';
import type { LessonDefinition } from './lessonSchema.ts';
import { both, byId, clamp01, LessonWriter, type Assessment, type TemplateInput, type TemplateModule } from './lessonWriter.ts';

export const TRAIL_FINDINGS = ['noTrail', 'releasedEarly', 'heldLong', 'abruptRelease', 'similar'] as const;
export type TrailFinding = (typeof TRAIL_FINDINGS)[number];

export const TRAIL_THRESHOLDS = {
  brakeAtTurnIn: [0.1, 0.3], // brake (0-1) at turn-in, more or less than the reference's
  noTrailDriverM: 5, // the driver brakes while turning for less than this...
  noTrailReferenceM: 15, // ...while the reference does for at least this
  noTrailStrongM: 40,
  releaseShare: 0.7, // the driver's release takes at most this share of the reference's...
  releaseSeconds: [0.25, 0.6], // ...and is at least this much shorter
} as const;

type Candidate = { finding: TrailFinding; strength: number };

function candidates(evidence: Evidence[]): Candidate[] {
  const t = TRAIL_THRESHOLDS;
  const out: Candidate[] = [];
  const trail = byId(evidence, 'ev-trail-brake');
  if (both(trail) && trail.driverValue < t.noTrailDriverM && trail.referenceValue >= t.noTrailReferenceM) {
    out.push({ finding: 'noTrail', strength: clamp01((trail.referenceValue - trail.driverValue) / t.noTrailStrongM) });
  }
  const atTurnIn = byId(evidence, 'ev-brake-at-turn-in');
  if (both(atTurnIn)) {
    const d = atTurnIn.driverValue - atTurnIn.referenceValue;
    if (Math.abs(d) >= t.brakeAtTurnIn[0]) out.push({ finding: d < 0 ? 'releasedEarly' : 'heldLong', strength: clamp01(Math.abs(d) / t.brakeAtTurnIn[1]) });
  }
  const release = byId(evidence, 'ev-release-time');
  if (both(release)) {
    const shorter = release.referenceValue - release.driverValue;
    if (release.driverValue <= release.referenceValue * t.releaseShare && shorter >= t.releaseSeconds[0]) {
      out.push({ finding: 'abruptRelease', strength: clamp01(shorter / t.releaseSeconds[1]) });
    }
  }
  return out.sort((a, b) => b.strength - a.strength);
}

export const trailFinding = (evidence: Evidence[]): TrailFinding => candidates(evidence)[0]?.finding ?? 'similar';

export function assessTrail(evidence: Evidence[]): Assessment {
  // It needs the brake and the steering on both laps, and a braking zone with a turn-in
  if (!both(byId(evidence, 'ev-brake-at-turn-in')) && !both(byId(evidence, 'ev-trail-brake'))) return null;
  return candidates(evidence)[0] ?? { finding: 'similar', strength: 0 };
}

export function buildTrailBrakingLesson(input: TemplateInput): LessonDefinition {
  const { evidence, area, text } = input;
  const tb = text.trailBraking;
  const w = new LessonWriter(input);
  const finding = trailFinding(evidence);
  const atTurnIn = byId(evidence, 'ev-brake-at-turn-in');
  const turnIn = byId(evidence, 'ev-turn-in');
  const at = atTurnIn?.referenceAtM ?? turnIn?.referenceAtM ?? atTurnIn?.driverAtM ?? (area.fromM + area.toM) / 2;

  w.overview(text);
  w.approach(text, Math.max(1, at), tb.approach);

  // The reference's turn-in, held: both wheels and both brake pedals
  const held = w.held(text, 'wheels');
  const key = finding === 'abruptRelease' ? byId(evidence, 'ev-release-time') : finding === 'noTrail' ? byId(evidence, 'ev-trail-brake') : atTurnIn;
  if (key) w.act({ type: 'showMeasurement', startMs: held.startMs, endMs: held.endMs, evidenceId: key.id });
  if (atTurnIn) {
    w.act({ type: 'highlightTelemetry', startMs: held.startMs, endMs: held.endMs, channel: 'brake', source: 'both', ...w.around(at, 20), evidenceId: atTurnIn.id });
    if (both(atTurnIn)) w.act({ type: 'showAnnotation', startMs: held.startMs, endMs: held.endMs, anchor: 'wheels', text: w.fill(text.gapNumbers, w.values(atTurnIn)!), evidenceId: atTurnIn.id });
  }
  w.markers(held, 'turnIn', turnIn);
  w.say(held, [w.fill(tb.findings[finding].critical, w.values(key) ?? { driver: '–', reference: '–' })]);

  // The brake and the steering together, from the peak pressure to the brake fully off
  const detail = w.detail('trail', text.chapters.trail, 'brake');
  w.markers(detail, 'peakBrake', byId(evidence, 'ev-peak-brake'));
  w.markers(detail, 'brakeRelease', byId(evidence, 'ev-brake-release'));
  w.markers(detail, 'turnIn', turnIn);
  const trail = byId(evidence, 'ev-trail-brake');
  if (both(trail)) w.act({ type: 'showMeasurement', startMs: detail.startMs, endMs: detail.endMs, evidenceId: trail.id });
  w.say(detail, [tb.findings[finding].detail]);

  w.replay(text);
  const delta = w.result(text, [], [text.brakeThrottle.caveat, text.resultCaveat]);
  const practiceText = tb.practice[finding];
  const instructions = w.fill(practiceText.instructions);
  w.practice(text, instructions);

  return w.definition({
    template: 'trail-braking',
    finding,
    title: w.fill(tb.titles[finding]),
    charts: ['brake', 'steering', 'speed', 'timeDelta'],
    delta,
    practice: {
      title: practiceText.title,
      instructions,
      successMetric: finding === 'abruptRelease' ? 'releaseTime' : finding === 'noTrail' ? 'trailBrakeDistance' : finding === 'similar' ? 'areaTime' : 'brakeAtTurnIn',
    },
  });
}

export const trailBrakingTemplate: TemplateModule = { id: 'trail-braking', assess: assessTrail, build: buildTrailBrakingLesson };
