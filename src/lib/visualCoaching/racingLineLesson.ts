// The Racing Line Comparison lesson (docs/visual-coaching.md, Phase 2): where the driver's recorded line ran inside
// or outside the reference's through a corner, measured from both laps' own positions. There are no track edges in
// RacingCoach's data, so the line is only ever compared with the reference's, never with the track. Pure.

import type { Evidence } from './evidence.ts';
import type { LessonDefinition } from './lessonSchema.ts';
import { both, byId, clamp01, LessonWriter, type Assessment, type TemplateInput, type TemplateModule } from './lessonWriter.ts';

export const LINE_FINDINGS = ['inside', 'outside', 'similar'] as const;
export type LineFinding = (typeof LINE_FINDINGS)[number];

export const LINE_THRESHOLDS = {
  // Lines closer than this aren't called different: two recordings' positions can disagree by about this much
  minOffsetM: 1.5,
  // The offset at which the finding is as strong as it gets
  strongOffsetM: 5,
} as const;

const POINTS = ['ev-line-turn-in', 'ev-line-apex', 'ev-line-exit'] as const;
const POINT_KEY = { 'ev-line-turn-in': 'turnIn', 'ev-line-apex': 'apex', 'ev-line-exit': 'exit' } as const;

// The place where the driver's line was furthest from the reference's, of the turn-in, apex and exit
export function keyLinePoint(evidence: Evidence[]) {
  let best: (Evidence & { driverValue: number }) | null = null;
  for (const id of POINTS) {
    const e = byId(evidence, id);
    if (e && e.driverValue !== null && (!best || Math.abs(e.driverValue) > Math.abs(best.driverValue))) best = e as Evidence & { driverValue: number };
  }
  return best;
}

export function lineFinding(evidence: Evidence[]): LineFinding {
  const key = keyLinePoint(evidence);
  if (!key || Math.abs(key.driverValue) < LINE_THRESHOLDS.minOffsetM) return 'similar';
  return key.driverValue > 0 ? 'inside' : 'outside';
}

export function assessLine(evidence: Evidence[]): Assessment {
  const key = keyLinePoint(evidence);
  if (!key) return null;
  const finding = lineFinding(evidence);
  return { finding, strength: finding === 'similar' ? 0 : clamp01(Math.abs(key.driverValue) / LINE_THRESHOLDS.strongOffsetM) };
}

export function buildRacingLineLesson(input: TemplateInput): LessonDefinition {
  const { evidence, area, text } = input;
  const lt = text.racingLine;
  const w = new LessonWriter(input);
  const finding = lineFinding(evidence);
  const key = keyLinePoint(evidence);
  const at = key?.driverAtM ?? (area.fromM + area.toM) / 2;
  const threshold = w.f.lateral(LINE_THRESHOLDS.minOffsetM);

  w.overview(text);
  w.approach(text, at, lt.approach);

  // The key place, held on the map, zoomed in on the corner
  const held = w.held(text, 'split');
  w.act({ type: 'zoomCorner', startMs: held.startMs, endMs: held.endMs, fromM: area.fromM, toM: area.toM });
  if (key) {
    w.act(
      { type: 'showMarker', startMs: held.startMs, endMs: held.endMs, marker: 'lineGap', source: 'driver', atM: at, evidenceId: key.id },
      { type: 'highlightTelemetry', startMs: held.startMs, endMs: held.endMs, channel: 'lineOffset', source: 'driver', ...w.around(at, 20), evidenceId: key.id },
      { type: 'showMeasurement', startMs: held.startMs, endMs: held.endMs, evidenceId: key.id }
    );
    const distance = w.f.lateral(key.driverValue);
    w.act({ type: 'showAnnotation', startMs: held.startMs, endMs: held.endMs, anchor: 'map', text: w.fill(lt.annotation[finding], { distance }), evidenceId: key.id });
  }
  const point = key ? w.fill(lt.points[POINT_KEY[key.id as keyof typeof POINT_KEY]]) : '';
  const largest = byId(evidence, 'ev-line-max');
  w.say(held, [
    finding === 'similar'
      ? w.fill(lt.findings.similar.critical, { distance: w.f.lateral(largest?.driverValue ?? key?.driverValue ?? 0) })
      : w.fill(lt.findings[finding].critical, { point, distance: w.f.lateral(key!.driverValue) }),
  ]);

  // The two lines' separation through the area, with the turn-in, apex and exit marked
  const detail = w.detail('line', text.chapters.line, 'lineOffset');
  for (const id of POINTS) {
    const e = byId(evidence, id);
    if (e?.driverAtM != null) w.act({ type: 'showMarker', startMs: detail.startMs, endMs: detail.endMs, marker: id === 'ev-line-apex' ? 'apex' : id === 'ev-line-turn-in' ? 'turnIn' : 'lineGap', source: 'both', atM: e.driverAtM, evidenceId: e.id });
  }
  if (both(largest)) w.act({ type: 'showMeasurement', startMs: detail.startMs, endMs: detail.endMs, evidenceId: largest.id });
  w.say(detail, [lt.findings[finding].detail]);

  w.replay(text);
  const delta = w.result(text, [], [w.fill(lt.caveat, { distance: threshold }), text.resultCaveat]);
  const practiceText = lt.practice[finding];
  const instructions = w.fill(practiceText.instructions);
  w.practice(text, instructions);

  return w.definition({
    template: 'racing-line-comparison',
    finding,
    title: w.fill(lt.title),
    charts: ['lineOffset', 'speed', 'timeDelta'],
    delta,
    practice: { title: practiceText.title, instructions, successMetric: finding === 'similar' ? 'areaTime' : 'minSpeed' },
  });
}

export const racingLineTemplate: TemplateModule = { id: 'racing-line-comparison', assess: assessLine, build: buildRacingLineLesson };
