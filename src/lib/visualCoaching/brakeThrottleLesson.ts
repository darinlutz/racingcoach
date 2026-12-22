// The Brake and Throttle Comparison lesson (docs/visual-coaching.md, Phase 2): the brakepoint, the peak pressure, the
// coasting between the pedals and the throttle pickup, each lap's own, at the places Lap Compare marks them
// (lapEvents.ts). Brakepoint changes are said in whole meters or to the nearest 5 ft and brake pressure to the
// nearest 5 %, never hedged (AGENTS.md). Pure.

import type { Evidence } from './evidence.ts';
import { placeDifference } from './format.ts';
import type { LessonDefinition } from './lessonSchema.ts';
import { both, byId, clamp01, LessonWriter, type Assessment, type TemplateInput, type TemplateModule } from './lessonWriter.ts';

export const PEDAL_FINDINGS = ['brakeEarly', 'brakeLate', 'brakeHarder', 'brakeSofter', 'throttleLate', 'throttleEarly', 'coasting', 'similar'] as const;
export type PedalFinding = (typeof PEDAL_FINDINGS)[number];

// The smallest difference each finding needs, and the difference at which it's as strong as it gets
export const PEDAL_THRESHOLDS = {
  brakePointM: [5, 20],
  peakBrake: [0.1, 0.3],
  throttlePickupM: [10, 30],
  coastM: [10, 30],
} as const;

type Candidate = { finding: PedalFinding; strength: number };

// Every pedal difference over its threshold, the strongest first
function candidates(evidence: Evidence[]): Candidate[] {
  const t = PEDAL_THRESHOLDS;
  const out: Candidate[] = [];
  const consider = (finding: PedalFinding, diff: number | null, [min, strong]: readonly [number, number]) => {
    if (diff !== null && Math.abs(diff) >= min) out.push({ finding, strength: clamp01(Math.abs(diff) / strong) });
  };
  const brake = byId(evidence, 'ev-brake-point');
  const bp = brake ? placeDifference(brake) : null;
  consider(bp !== null && bp < 0 ? 'brakeEarly' : 'brakeLate', bp, t.brakePointM);
  const peak = byId(evidence, 'ev-peak-brake');
  const pk = both(peak) ? peak.driverValue - peak.referenceValue : null;
  consider(pk !== null && pk > 0 ? 'brakeHarder' : 'brakeSofter', pk, t.peakBrake);
  const pickup = byId(evidence, 'ev-throttle-pickup');
  const tp = pickup ? placeDifference(pickup) : null;
  consider(tp !== null && tp > 0 ? 'throttleLate' : 'throttleEarly', tp, t.throttlePickupM);
  const coast = byId(evidence, 'ev-coast');
  const cd = both(coast) ? coast.driverValue - coast.referenceValue : null;
  if (cd !== null && cd > 0) consider('coasting', cd, t.coastM);
  return out.sort((a, b) => b.strength - a.strength);
}

export function pedalFinding(evidence: Evidence[]): PedalFinding {
  return candidates(evidence)[0]?.finding ?? 'similar';
}

export function assessPedals(evidence: Evidence[]): Assessment {
  if (!byId(evidence, 'ev-brake-point') && !byId(evidence, 'ev-throttle-pickup')) return null;
  return candidates(evidence)[0] ?? { finding: 'similar', strength: 0 };
}

// Where the lesson stops the cars: the driver's own place for the finding
function keyEvidence(evidence: Evidence[], finding: PedalFinding) {
  const id =
    finding === 'brakeEarly' || finding === 'brakeLate' ? 'ev-brake-point'
    : finding === 'brakeHarder' || finding === 'brakeSofter' ? 'ev-peak-brake'
    : finding === 'coasting' ? 'ev-brake-release'
    : 'ev-throttle-pickup';
  return byId(evidence, id) ?? byId(evidence, 'ev-brake-point');
}

const KEY_MARKER = {
  brakeEarly: 'brakePoint', brakeLate: 'brakePoint', brakeHarder: 'peakBrake', brakeSofter: 'peakBrake',
  throttleLate: 'throttlePickup', throttleEarly: 'throttlePickup', coasting: 'brakeRelease', similar: 'brakePoint',
} as const;

export function buildBrakeThrottleLesson(input: TemplateInput): LessonDefinition {
  const { evidence, area, text } = input;
  const bt = text.brakeThrottle;
  const w = new LessonWriter(input);
  const finding = pedalFinding(evidence);
  const key = keyEvidence(evidence, finding);
  const at = key?.driverAtM ?? area.fromM;

  w.overview(text);
  w.approach(text, Math.max(1, at), bt.approach);

  // The key moment, held, with the pedals under each wheel
  const held = w.held(text, 'wheels');
  const keyChannel = finding.startsWith('throttle') ? 'throttle' : 'brake';
  if (key) {
    w.act(
      { type: 'highlightTelemetry', startMs: held.startMs, endMs: held.endMs, channel: keyChannel, source: 'both', ...w.around(at, 20), evidenceId: key.id },
      { type: 'showMeasurement', startMs: held.startMs, endMs: held.endMs, evidenceId: key.id }
    );
    w.markers(held, KEY_MARKER[finding], key);
  }
  const coast = byId(evidence, 'ev-coast');
  const diff = key ? placeDifference(key) : null;
  const values =
    finding === 'coasting' ? w.values(coast)
    : finding === 'brakeHarder' || finding === 'brakeSofter' ? w.values(byId(evidence, 'ev-peak-brake'))
    : null;
  if (finding === 'coasting' && both(coast)) w.act({ type: 'showMeasurement', startMs: held.startMs, endMs: held.endMs, evidenceId: coast.id });
  w.say(held, [w.fill(bt.findings[finding].critical, { ...(values ?? { driver: '–', reference: '–' }), distance: w.f.placeChange(diff ?? 0) })]);

  // Both pedal traces over the area, every event of both laps marked
  const detail = w.detail('pedals', text.chapters.pedals, keyChannel);
  w.markers(detail, 'brakePoint', byId(evidence, 'ev-brake-point'));
  w.markers(detail, 'brakeRelease', byId(evidence, 'ev-brake-release'));
  w.markers(detail, 'throttlePickup', byId(evidence, 'ev-throttle-pickup'));
  w.markers(detail, 'fullThrottle', byId(evidence, 'ev-full-throttle'), ['driver']);
  w.say(detail, [bt.findings[finding].detail]);

  w.replay(text);
  const delta = w.result(text, [], [bt.caveat, text.resultCaveat]);
  const practiceText = bt.practice[finding];
  const instructions = w.fill(practiceText.instructions);
  w.practice(text, instructions);

  return w.definition({
    template: 'brake-throttle-comparison',
    finding,
    title: w.fill(bt.titles[finding]),
    charts: ['brake', 'throttle', 'speed', 'timeDelta'],
    delta,
    practice: {
      title: practiceText.title,
      instructions,
      successMetric:
        finding === 'brakeEarly' || finding === 'brakeLate' ? 'brakePoint'
        : finding === 'brakeHarder' || finding === 'brakeSofter' ? 'peakBrake'
        : finding === 'coasting' ? 'coastDistance'
        : finding === 'similar' ? 'areaTime'
        : 'throttlePickup',
    },
  });
}

export const brakeThrottleTemplate: TemplateModule = { id: 'brake-throttle-comparison', assess: assessPedals, build: buildBrakeThrottleLesson };
