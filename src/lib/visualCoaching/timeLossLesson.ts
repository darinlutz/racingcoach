// The Corner Time-Loss Breakdown lesson (docs/visual-coaching.md, Phase 2): the area's time split into the reference
// lap's own corner phases (braking, turn-in, apex, exit; thirds of the area when it doesn't brake there), both laps
// over the same stretches of track, and the phase where the difference is largest. Pure.

import type { Evidence, PhaseId } from './evidence.ts';
import type { LessonDefinition } from './lessonSchema.ts';
import { both, byId, LessonWriter, type Assessment, type Both, type TemplateInput, type TemplateModule } from './lessonWriter.ts';

export const TIME_LOSS_FINDINGS = ['braking', 'turnIn', 'apex', 'exit', 'entry', 'middle', 'end', 'gain'] as const;
export type TimeLossFinding = (typeof TIME_LOSS_FINDINGS)[number];

// The breakdown is the fallback lesson for a corner: offered at this strength when the driver is this much slower
// through the area, so any template with a clear finding of its own is recommended before it
export const TIME_LOSS_STRENGTH = { slower: 0.3, otherwise: 0.1, minLossSeconds: 0.05 } as const;

const phases = (evidence: Evidence[]) => evidence.filter((e): e is Both & { phase: PhaseId } => e.metric === 'phaseTime' && both(e) && !!e.phase);
const loss = (e: Both) => e.driverValue - e.referenceValue;

// The phase that matters: the one losing most, or, when the driver is quicker through the area, the one gaining most
export function keyPhase(evidence: Evidence[]) {
  const list = phases(evidence);
  if (!list.length) return null;
  const areaTime = byId(evidence, 'ev-area-time');
  const gaining = both(areaTime) && areaTime.driverValue < areaTime.referenceValue;
  const key = list.reduce((a, b) => (gaining ? (loss(b) < loss(a) ? b : a) : loss(b) > loss(a) ? b : a));
  return { key, gaining };
}

export function timeLossFinding(evidence: Evidence[]): TimeLossFinding {
  const k = keyPhase(evidence);
  return !k ? 'gain' : k.gaining ? 'gain' : k.key.phase;
}

export function assessTimeLoss(evidence: Evidence[]): Assessment {
  if (!keyPhase(evidence)) return null;
  const areaTime = byId(evidence, 'ev-area-time');
  const slower = both(areaTime) && areaTime.driverValue - areaTime.referenceValue >= TIME_LOSS_STRENGTH.minLossSeconds;
  return { finding: timeLossFinding(evidence), strength: slower ? TIME_LOSS_STRENGTH.slower : TIME_LOSS_STRENGTH.otherwise };
}

const PHASE_MS = 2500;

export function buildTimeLossLesson(input: TemplateInput): LessonDefinition {
  const { evidence, area, text } = input;
  const tl = text.timeLoss;
  const w = new LessonWriter(input);
  const list = phases(evidence);
  const k = keyPhase(evidence);
  const finding = timeLossFinding(evidence);
  const key = k?.key ?? null;
  const thirds = list.some((p) => p.phase === 'entry');

  w.overview(text);
  w.approach(text, Math.max(1, key?.fromM ?? area.fromM), tl.approach);

  // Each phase in turn on the time delta: how much each one adds or takes back
  const all = w.detail('phases', text.chapters.phases, 'timeDelta', Math.max(4000, list.length * PHASE_MS));
  const span = (all.endMs - all.startMs) / Math.max(1, list.length);
  list.forEach((p, i) => {
    const [startMs, endMs] = [Math.round(all.startMs + i * span), Math.round(all.startMs + (i + 1) * span)];
    w.act(
      { type: 'highlightTelemetry', startMs, endMs, channel: 'timeDelta', source: 'both', fromM: p.fromM, toM: p.toM, evidenceId: p.id },
      { type: 'showMeasurement', startMs, endMs, evidenceId: p.id }
    );
  });
  w.say(all, [
    thirds ? tl.thirdsNote : tl.phaseNote,
    ...list.map((p) => w.fill(tl.phaseLine, { phase: tl.phaseTitles[p.phase], ...w.values(p)!, delta: signed(w, loss(p)) })),
  ]);

  // The phase that matters, held and zoomed in on
  const held = w.held(text, 'split');
  if (key) {
    w.act(
      { type: 'zoomCorner', startMs: held.startMs, endMs: held.endMs, fromM: Math.max(0, key.fromM - 10), toM: Math.min(w.lengthM, key.toM + 10) },
      { type: 'highlightTelemetry', startMs: held.startMs, endMs: held.endMs, channel: 'timeDelta', source: 'both', fromM: key.fromM, toM: key.toM, evidenceId: key.id },
      { type: 'showMeasurement', startMs: held.startMs, endMs: held.endMs, evidenceId: key.id }
    );
    w.markers(held, 'minSpeed', byId(evidence, 'ev-min-speed'));
    w.say(held, [
      w.fill(k!.gaining ? tl.criticalGain : tl.critical, { phase: tl.phases[key.phase], delta: w.f.plain(Math.abs(loss(key)), 2) }),
      tl.detail,
    ]);
  } else {
    w.say(held, [tl.detail]);
  }

  w.replay(text);
  const delta = w.result(text, [], [text.resultCaveat]);
  const practiceText = tl.practice[finding];
  const instructions = w.fill(practiceText.instructions);
  w.practice(text, instructions);

  return w.definition({
    template: 'corner-time-loss',
    finding,
    title: w.fill(finding === 'gain' ? tl.titleGain : tl.title),
    charts: ['timeDelta', 'speed', 'brake', 'throttle'],
    delta,
    practice: { title: practiceText.title, instructions, successMetric: finding === 'gain' ? 'areaTime' : 'phaseTime' },
  });
}

// A time difference with its sign: + the driver slower
const signed = (w: LessonWriter, seconds: number) => `${seconds >= 0 ? '+' : '−'}${w.f.plain(Math.abs(seconds), 2)} s`;

export const timeLossTemplate: TemplateModule = { id: 'corner-time-loss', assess: assessTimeLoss, build: buildTimeLossLesson };
