// What every Visual Coaching lesson template shares (docs/visual-coaching.md): the chapters, timed actions and
// captions written back to back, and the chapters most templates have (the corner, the approach, the time-aligned
// replay, what it cost, practice). Every number in a caption comes from an Evidence item. Pure.

import type { Units } from '../units.ts';
import type { VisualCoachingText } from '../i18n/dictionaries/visualCoachingText.ts';
import { timeAtDistance } from './align.ts';
import type { Evidence, EvidenceMetric } from './evidence.ts';
import { fill, formatEvidence, formatters, type Formatters } from './format.ts';
import {
  LESSON_SCHEMA_VERSION, type ChartChannel, type Chapter, type LessonAction, type LessonDefinition, type LessonTemplate, type NarrationSegment, type Scene,
} from './lessonSchema.ts';
import type { TelemetrySegment } from './segment.ts';
import { lessonLevel } from './progressRules.ts';

export type TemplateInput = {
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

// What a template makes of a corner's evidence: the finding it would teach and how strongly the evidence shows it
// (0-1, from the template's fixed thresholds), or null when the laps don't have what it needs
export type Assessment = { finding: string; strength: number } | null;

export type TemplateModule = {
  id: LessonTemplate;
  assess: (evidence: Evidence[]) => Assessment;
  build: (input: TemplateInput) => LessonDefinition;
};

export const byId = (evidence: Evidence[], id: string) => evidence.find((e) => e.id === id) ?? null;
export type Both = Evidence & { driverValue: number; referenceValue: number };
export const both = (e: Evidence | null): e is Both => !!e && e.driverValue !== null && e.referenceValue !== null;
export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

// A lesson's priority from the time it measured lost through the area
const PRIORITY_SECONDS = { high: 0.2, medium: 0.05 };

export class LessonWriter {
  readonly chapters: Chapter[] = [];
  readonly actions: LessonAction[] = [];
  readonly narration: NarrationSegment[] = [];
  at = 0;
  readonly f: Formatters;
  readonly place: { area: string; track: string };
  readonly lengthM: number;

  constructor(readonly input: TemplateInput) {
    this.f = formatters(input.units, input.locale);
    this.place = { area: input.area.name, track: input.track.name };
    this.lengthM = Math.min(input.driver.lengthM, input.reference.lengthM);
  }

  chapter(id: string, title: string, scene: Scene, ms: number): Chapter {
    const c = { id, title, startMs: this.at, endMs: this.at + Math.round(ms), scene };
    this.chapters.push(c);
    this.at = c.endMs;
    return c;
  }

  act(...actions: LessonAction[]) {
    this.actions.push(...actions);
  }

  // Captions split evenly across the chapter, in order, never overlapping
  say(c: Chapter, lines: string[]) {
    const kept = lines.filter((l) => l.trim().length > 0);
    const span = (c.endMs - c.startMs) / Math.max(1, kept.length);
    kept.forEach((line, i) =>
      this.narration.push({ id: `${c.id}-${i}`, startMs: Math.round(c.startMs + i * span), endMs: Math.round(c.startMs + (i + 1) * span), text: line })
    );
  }

  fill(template: string, values: Record<string, string | number> = {}) {
    return fill(template, { ...this.place, ...values });
  }

  // Both laps' values of a piece of evidence, as shown
  values(e: Evidence | null) {
    return both(e) ? { driver: formatEvidence(e, e.driverValue, this.f), reference: formatEvidence(e, e.referenceValue, this.f) } : null;
  }

  // Inside the segment, a little either side of a place
  around(m: number, half: number) {
    return { fromM: Math.max(0, m - half), toM: Math.min(this.lengthM, m + half) };
  }

  // 1. The whole corner, cars waiting at the start line
  overview(text: VisualCoachingText['lesson']) {
    const c = this.chapter('overview', text.chapters.overview, 'corner-overview', 4500);
    this.act({ type: 'setLayout', startMs: c.startMs, endMs: c.endMs, layout: 'overview' });
    this.say(c, [this.fill(text.intro)]);
    return c;
  }

  // 2. Into the corner at real speed, both cars at the same place, stopping at toM
  approach(text: VisualCoachingText['lesson'], toM: number, caption: string) {
    const seconds = Math.max(0.5, timeAtDistance(this.input.driver, toM));
    const c = this.chapter('approach', text.chapters.approach, 'approach', Math.max(2500, seconds * 1000));
    this.act(
      { type: 'setLayout', startMs: c.startMs, endMs: c.endMs, layout: 'split' },
      { type: 'animateVehicles', startMs: c.startMs, endMs: c.endMs, mode: 'distance', from: 0, to: toM }
    );
    this.say(c, [caption]);
    return c;
  }

  // The key moment, held, in a layout of the template's choosing
  held(text: VisualCoachingText['lesson'], layout: 'wheels' | 'split', ms = 7000) {
    const c = this.chapter('critical', text.chapters.critical, 'critical-moment', ms);
    this.act({ type: 'holdFrame', startMs: c.startMs, endMs: c.endMs }, { type: 'setLayout', startMs: c.startMs, endMs: c.endMs, layout });
    return c;
  }

  // A chapter of charts over the area, one channel emphasized
  detail(id: string, title: string, emphasis: ChartChannel, ms = 7000) {
    const { area } = this.input;
    const c = this.chapter(id, title, 'technique-detail', ms);
    this.act(
      { type: 'setLayout', startMs: c.startMs, endMs: c.endMs, layout: 'telemetry' },
      { type: 'emphasizeChannel', startMs: c.startMs, endMs: c.endMs, channel: emphasis },
      { type: 'zoomCorner', startMs: c.startMs, endMs: c.endMs, fromM: area.fromM, toM: area.toM }
    );
    return c;
  }

  // A marker on each lap (or both) where the evidence says it happened
  markers(c: Chapter, marker: Extract<LessonAction, { type: 'showMarker' }>['marker'], e: Evidence | null, sources: ('driver' | 'reference')[] = ['driver', 'reference']) {
    if (!e) return;
    for (const source of sources) {
      const at = source === 'driver' ? e.driverAtM : e.referenceAtM;
      if (at != null && at >= 0 && at <= this.lengthM) this.act({ type: 'showMarker', startMs: c.startMs, endMs: c.endMs, marker, source, atM: at, evidenceId: e.id });
    }
  }

  // 5. The same stretch by elapsed time, at half speed: the gap between the cars is the time building up
  replay(text: VisualCoachingText['lesson']) {
    const { driver, reference, area } = this.input;
    const seconds = Math.max(timeAtDistance(driver, area.toM), timeAtDistance(reference, area.toM));
    const c = this.chapter('replay', text.chapters.replay, 'expert-replay', Math.max(3000, seconds * 2000));
    this.act(
      { type: 'setLayout', startMs: c.startMs, endMs: c.endMs, layout: 'split' },
      { type: 'animateVehicles', startMs: c.startMs, endMs: c.endMs, mode: 'time', from: 0, to: seconds }
    );
    this.say(c, [text.replay]);
    return c;
  }

  // 6. What it cost: the area's time and speeds, then the template's own lines and caveats. Returns the time lost (s)
  result(text: VisualCoachingText['lesson'], extra: string[], caveats: string[]): number {
    const { evidence } = this.input;
    const c = this.chapter('result', text.chapters.result, 'result', 9000);
    this.act(
      { type: 'setLayout', startMs: c.startMs, endMs: c.endMs, layout: 'telemetry' },
      { type: 'emphasizeChannel', startMs: c.startMs, endMs: c.endMs, channel: 'timeDelta' }
    );
    const lines: string[] = [];
    let delta = 0;
    const areaTime = byId(evidence, 'ev-area-time');
    if (both(areaTime)) {
      delta = areaTime.driverValue - areaTime.referenceValue;
      this.act({ type: 'showMeasurement', startMs: c.startMs, endMs: c.endMs, evidenceId: areaTime.id });
      lines.push(this.fill(delta >= 0 ? text.resultSlower : text.resultFaster, { ...this.values(areaTime)!, delta: this.f.plain(Math.abs(delta), 2) }));
    }
    const [minSpeed, exitSpeed] = [byId(evidence, 'ev-min-speed'), byId(evidence, 'ev-exit-speed')];
    if (both(minSpeed) && both(exitSpeed)) {
      this.act(
        { type: 'showMeasurement', startMs: c.startMs, endMs: c.endMs, evidenceId: minSpeed.id },
        { type: 'showMeasurement', startMs: c.startMs, endMs: c.endMs, evidenceId: exitSpeed.id }
      );
      lines.push(
        this.fill(text.resultSpeeds, {
          driverMin: this.f.speed(minSpeed.driverValue), referenceMin: this.f.speed(minSpeed.referenceValue),
          driverExit: this.f.speed(exitSpeed.driverValue), referenceExit: this.f.speed(exitSpeed.referenceValue),
        })
      );
    }
    this.say(c, [...lines, ...extra, ...caveats]);
    return delta;
  }

  // 7. Practice
  practice(text: VisualCoachingText['lesson'], instructions: string) {
    const c = this.chapter('practice', text.chapters.practice, 'practice', 8000);
    this.act({ type: 'setLayout', startMs: c.startMs, endMs: c.endMs, layout: 'practice' });
    this.say(c, [instructions]);
    return c;
  }

  definition({
    template, finding, title, charts, delta, practice,
  }: {
    template: LessonTemplate;
    finding: string;
    title: string;
    charts: ChartChannel[];
    delta: number;
    practice: { title: string; instructions: string; successMetric: EvidenceMetric };
  }): LessonDefinition {
    const { input } = this;
    return {
      schemaVersion: LESSON_SCHEMA_VERSION,
      template,
      finding,
      title,
      // How demanding the technique is (Phase 6's skill progression), whoever the driver is
      difficulty: lessonLevel(template, finding),
      priority: delta >= PRIORITY_SECONDS.high ? 'high' : delta >= PRIORITY_SECONDS.medium ? 'medium' : 'low',
      durationMs: this.at,
      track: input.track,
      car: input.car,
      area: input.area,
      telemetry: { driverLapId: input.driverLapId, referenceId: input.referenceId, comparisonMode: 'distance', lengthM: this.lengthM },
      // Only the charts both laps can draw
      charts: charts.filter((ch) => ch === 'timeDelta' || (ch === 'lineOffset' ? input.driver.available.position && input.reference.available.position : input.driver.available[ch] && input.reference.available[ch])),
      chapters: this.chapters,
      actions: this.actions,
      narration: this.narration,
      practiceExercise: practice,
    };
  }
}
