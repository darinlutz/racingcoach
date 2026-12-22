// The Visual Coaching lesson definition (docs/visual-coaching.md): what a lesson shows and says, as data. The player
// interprets it through a fixed registry of actions, scenes and layouts; nothing in it is ever run as code, and every
// lesson, whoever or whatever wrote it (an author today, the Visual Lesson Generator's AI later), is checked by
// validateLesson before it reaches a player. Pure, no zod (this module is also imported by client components; see
// AGENTS.md's Security Headers).

import { EVIDENCE_METRICS, type EvidenceMetric } from './evidence.ts';
import type { ComparisonMode } from './align.ts';
import type { TelemetrySegment } from './segment.ts';

// 1.1: every template implemented, the charts a lesson shows (charts), the pedal, line and apex markers
export const LESSON_SCHEMA_VERSION = '1.1';

// The five templates (docs/visual-coaching.md). Only the ones `implemented` can be built or played
export const LESSON_TEMPLATES = {
  'steering-comparison': { implemented: true },
  'racing-line-comparison': { implemented: true },
  'brake-throttle-comparison': { implemented: true },
  'corner-time-loss': { implemented: true },
  'trail-braking': { implemented: true },
} as const;
export const TEMPLATE_IDS = Object.keys(LESSON_TEMPLATES) as (keyof typeof LESSON_TEMPLATES)[];
export type LessonTemplate = keyof typeof LESSON_TEMPLATES;

export const SCENES = ['corner-overview', 'approach', 'critical-moment', 'technique-detail', 'expert-replay', 'result', 'practice'] as const;
export type Scene = (typeof SCENES)[number];

// How the player arranges its panels: the whole corner map; map, wheels and charts together; the wheels large; the
// charts large; the practice card
export const LAYOUTS = ['overview', 'split', 'wheels', 'telemetry', 'practice'] as const;
export type Layout = (typeof LAYOUTS)[number];

// lineOffset: the driver's line across the track from the reference's (needs both laps' positions)
export const LESSON_CHANNELS = ['steering', 'speed', 'brake', 'throttle', 'timeDelta', 'line', 'lineOffset'] as const;
// The channels drawn as charts (the line is the map)
export const CHART_CHANNELS = ['steering', 'speed', 'brake', 'throttle', 'timeDelta', 'lineOffset'] as const;
export type ChartChannel = (typeof CHART_CHANNELS)[number];
export type LessonChannel = (typeof LESSON_CHANNELS)[number];

export const MARKERS = [
  'turnIn', 'peakSteering', 'minSpeed', 'steeringGap', 'reversal',
  'brakePoint', 'peakBrake', 'brakeRelease', 'throttlePickup', 'fullThrottle', 'apex', 'lineGap',
] as const;
export type MarkerKind = (typeof MARKERS)[number];

export const ANCHORS = ['map', 'wheels', 'chart'] as const;
export type Anchor = (typeof ANCHORS)[number];

export type Source = 'driver' | 'reference' | 'both';
export const DIFFICULTIES = ['foundation', 'developing', 'intermediate', 'advanced', 'expert'] as const;
export const PRIORITIES = ['high', 'medium', 'low'] as const;

type Timed = { startMs: number; endMs: number };

export type LessonAction = Timed &
  (
    // Moves both cars from `from` to `to`: meters along the segment (distance mode, both cars at the same place) or
    // seconds since the start line (time mode, each car at its own elapsed time)
    | { type: 'animateVehicles'; mode: ComparisonMode; from: number; to: number }
    // Keeps the cars where they are
    | { type: 'holdFrame' }
    | { type: 'setLayout'; layout: Layout }
    | { type: 'setVisibility'; target: 'driver' | 'reference'; visible: boolean }
    | { type: 'highlightTelemetry'; channel: LessonChannel; source: Source; fromM: number; toM: number; evidenceId: string }
    | { type: 'showMarker'; marker: MarkerKind; source: Source; atM: number; evidenceId: string }
    | { type: 'showMeasurement'; evidenceId: string }
    | { type: 'showAnnotation'; anchor: Anchor; text: string; evidenceId?: string }
    | { type: 'zoomCorner'; fromM: number; toM: number }
    | { type: 'emphasizeChannel'; channel: LessonChannel }
  );
export type ActionType = LessonAction['type'];

// Each action type's fields besides type, startMs and endMs: kind and whether it's required. A field not listed is
// refused, so nothing unexpected can ride along in a lesson
type FieldKind = 'mode' | 'number' | 'layout' | 'target' | 'boolean' | 'channel' | 'source' | 'marker' | 'evidenceId' | 'text' | 'anchor' | 'meters';
export const ACTION_REGISTRY: Record<ActionType, Record<string, { kind: FieldKind; required: boolean }>> = {
  animateVehicles: { mode: { kind: 'mode', required: true }, from: { kind: 'number', required: true }, to: { kind: 'number', required: true } },
  holdFrame: {},
  setLayout: { layout: { kind: 'layout', required: true } },
  setVisibility: { target: { kind: 'target', required: true }, visible: { kind: 'boolean', required: true } },
  highlightTelemetry: {
    channel: { kind: 'channel', required: true },
    source: { kind: 'source', required: true },
    fromM: { kind: 'meters', required: true },
    toM: { kind: 'meters', required: true },
    evidenceId: { kind: 'evidenceId', required: true },
  },
  showMarker: {
    marker: { kind: 'marker', required: true },
    source: { kind: 'source', required: true },
    atM: { kind: 'meters', required: true },
    evidenceId: { kind: 'evidenceId', required: true },
  },
  showMeasurement: { evidenceId: { kind: 'evidenceId', required: true } },
  showAnnotation: { anchor: { kind: 'anchor', required: true }, text: { kind: 'text', required: true }, evidenceId: { kind: 'evidenceId', required: false } },
  zoomCorner: { fromM: { kind: 'meters', required: true }, toM: { kind: 'meters', required: true } },
  emphasizeChannel: { channel: { kind: 'channel', required: true } },
};

export type Chapter = { id: string; title: string; startMs: number; endMs: number; scene: Scene };
export type NarrationSegment = { id: string; startMs: number; endMs: number; text: string };

export type LessonDefinition = {
  schemaVersion: string;
  template: LessonTemplate;
  // The finding the lesson teaches (pocLesson.ts' STEERING_FINDINGS)
  finding: string;
  title: string;
  difficulty: (typeof DIFFICULTIES)[number];
  priority: (typeof PRIORITIES)[number];
  durationMs: number;
  track: { key: string; name: string };
  car: string;
  area: { name: string; fromM: number; toM: number };
  telemetry: { driverLapId: number; referenceId: string; comparisonMode: ComparisonMode; lengthM: number };
  // The charts the player shows, in order (1-4)
  charts: ChartChannel[];
  chapters: Chapter[];
  actions: LessonAction[];
  narration: NarrationSegment[];
  practiceExercise: { title: string; instructions: string; successMetric: EvidenceMetric };
};

export type ValidationContext = {
  evidenceIds: ReadonlySet<string>;
  // What each lap has, so a lesson can't highlight a channel that isn't there
  channels: { driver: ReadonlySet<LessonChannel>; reference: ReadonlySet<LessonChannel> };
  // The longest elapsed time either lap takes through the segment (s), for time-mode animation
  maxSeconds: number;
};

// The lesson channels a segment can show: the line needs positions, the time delta only the segment itself
export const lessonChannels = (seg: TelemetrySegment): Set<LessonChannel> =>
  new Set(LESSON_CHANNELS.filter((c) => (c === 'line' || c === 'lineOffset' ? seg.available.position : c === 'timeDelta' ? true : seg.available[c])));

export const MAX_DURATION_MS = 5 * 60 * 1000;
const MAX_TEXT = 400;
const MAX_ITEMS = 200;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
// Text is shown as text, never markup; refused if it looks like any, or is empty or too long
const cleanText = (v: unknown) => typeof v === 'string' && v.trim().length > 0 && v.length <= MAX_TEXT && !/[<>]|javascript:/i.test(v) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
const cleanId = (v: unknown) => typeof v === 'string' && /^[a-z0-9-]{1,64}$/i.test(v);

// Every problem with a lesson, empty when it may be played. Unknown action types, fields, scenes and layouts,
// evidence a lesson doesn't have, channels a lap doesn't have, times outside the lesson and places outside the segment
// are all refused.
export function validateLesson(input: unknown, ctx: ValidationContext): string[] {
  const errors: string[] = [];
  const fail = (message: string) => {
    if (errors.length < 50) errors.push(message);
  };
  if (!isObject(input)) return ['The lesson is not an object'];
  const def = input as Record<string, unknown>;
  if (def.schemaVersion !== LESSON_SCHEMA_VERSION) fail(`Unsupported schemaVersion ${String(def.schemaVersion)}`);
  if (!oneOf(Object.keys(LESSON_TEMPLATES) as LessonTemplate[], def.template)) fail('Unknown template');
  else if (!LESSON_TEMPLATES[def.template].implemented) fail(`Template ${def.template} is not implemented yet`);
  for (const key of ['title', 'car', 'finding'] as const) if (!cleanText(def[key])) fail(`Bad ${key}`);
  if (!oneOf(DIFFICULTIES, def.difficulty)) fail('Bad difficulty');
  if (!oneOf(PRIORITIES, def.priority)) fail('Bad priority');
  const duration = def.durationMs;
  if (!finite(duration) || duration <= 0 || duration > MAX_DURATION_MS) fail('Bad durationMs');
  const dur = finite(duration) ? duration : 0;
  const telemetry = isObject(def.telemetry) ? def.telemetry : null;
  const lengthM = telemetry && finite(telemetry.lengthM) && telemetry.lengthM > 0 ? telemetry.lengthM : null;
  if (!telemetry || !Number.isInteger(telemetry.driverLapId) || typeof telemetry.referenceId !== 'string' || !lengthM) fail('Bad telemetry');
  if (telemetry && !oneOf(['distance', 'time'] as const, telemetry.comparisonMode)) fail('Bad comparisonMode');
  const area = isObject(def.area) ? def.area : null;
  if (!area || !cleanText(area.name) || !finite(area.fromM) || !finite(area.toM) || area.toM <= area.fromM) fail('Bad area');
  if (!isObject(def.track) || !cleanText(def.track.key) || !cleanText(def.track.name)) fail('Bad track');
  const inSegment = (m: unknown) => finite(m) && lengthM !== null && m >= -1 && m <= lengthM + 1;
  const timed = (item: Record<string, unknown>, what: string) => {
    if (!finite(item.startMs) || !finite(item.endMs) || item.startMs < 0 || item.endMs > dur || item.endMs < item.startMs) {
      fail(`${what}: times outside the lesson`);
      return false;
    }
    return true;
  };

  // Chapters: in order, back to back, covering the whole lesson
  const chapters = Array.isArray(def.chapters) ? def.chapters : [];
  if (chapters.length === 0 || chapters.length > 20) fail('A lesson needs 1-20 chapters');
  let expected = 0;
  const chapterIds = new Set<string>();
  chapters.forEach((c, i) => {
    if (!isObject(c)) return fail(`Chapter ${i} is not an object`);
    if (!cleanId(c.id) || chapterIds.has(c.id as string)) fail(`Chapter ${i}: bad or repeated id`);
    chapterIds.add(c.id as string);
    if (!cleanText(c.title)) fail(`Chapter ${i}: bad title`);
    if (!oneOf(SCENES, c.scene)) fail(`Chapter ${i}: unknown scene`);
    if (timed(c, `Chapter ${i}`)) {
      if (c.startMs !== expected) fail(`Chapter ${i}: chapters must follow one another`);
      if ((c.endMs as number) <= (c.startMs as number)) fail(`Chapter ${i}: empty`);
      expected = c.endMs as number;
    }
  });
  if (chapters.length && expected !== dur) fail('Chapters must end with the lesson');

  const actions = Array.isArray(def.actions) ? def.actions : [];
  if (actions.length > MAX_ITEMS) fail('Too many actions');
  actions.slice(0, MAX_ITEMS).forEach((a, i) => {
    const what = `Action ${i}`;
    if (!isObject(a)) return fail(`${what} is not an object`);
    if (!oneOf(Object.keys(ACTION_REGISTRY) as ActionType[], a.type)) return fail(`${what}: unknown type ${String(a.type)}`);
    timed(a, what);
    const fields = ACTION_REGISTRY[a.type];
    for (const key of Object.keys(a)) if (!['type', 'startMs', 'endMs'].includes(key) && !fields[key]) fail(`${what}: unknown field ${key}`);
    for (const [key, spec] of Object.entries(fields)) {
      const v = a[key];
      if (v === undefined) {
        if (spec.required) fail(`${what}: missing ${key}`);
        continue;
      }
      const ok = (() => {
        switch (spec.kind) {
          case 'mode': return oneOf(['distance', 'time'] as const, v);
          case 'number': return finite(v);
          case 'meters': return inSegment(v);
          case 'layout': return oneOf(LAYOUTS, v);
          case 'target': return oneOf(['driver', 'reference'] as const, v);
          case 'boolean': return typeof v === 'boolean';
          case 'channel': return oneOf(LESSON_CHANNELS, v);
          case 'source': return oneOf(['driver', 'reference', 'both'] as const, v);
          case 'marker': return oneOf(MARKERS, v);
          case 'evidenceId': return typeof v === 'string' && ctx.evidenceIds.has(v);
          case 'text': return cleanText(v);
          case 'anchor': return oneOf(ANCHORS, v);
        }
      })();
      if (!ok) fail(`${what}: bad ${key}`);
    }
    if (a.type === 'animateVehicles' && finite(a.from) && finite(a.to)) {
      const ok = a.mode === 'distance' ? inSegment(a.from) && inSegment(a.to) : a.from >= 0 && a.to >= 0 && a.from <= ctx.maxSeconds + 1 && a.to <= ctx.maxSeconds + 1;
      if (!ok) fail(`${what}: animates outside the segment`);
    }
    if ((a.type === 'highlightTelemetry' || a.type === 'zoomCorner') && finite(a.fromM) && finite(a.toM) && a.toM <= a.fromM) fail(`${what}: empty stretch`);
    // A channel a lap doesn't have can't be highlighted on it
    if ((a.type === 'highlightTelemetry' || a.type === 'emphasizeChannel') && oneOf(LESSON_CHANNELS, a.channel)) {
      const sources = a.type === 'highlightTelemetry' && a.source !== 'both' ? [a.source as 'driver' | 'reference'] : (['driver', 'reference'] as const);
      for (const s of sources) if (!ctx.channels[s].has(a.channel)) fail(`${what}: the ${s} lap has no ${a.channel}`);
    }
  });

  // Narration: in order, never two at once
  const narration = Array.isArray(def.narration) ? def.narration : [];
  if (narration.length > MAX_ITEMS) fail('Too much narration');
  let lastEnd = 0;
  narration.slice(0, MAX_ITEMS).forEach((n, i) => {
    if (!isObject(n)) return fail(`Narration ${i} is not an object`);
    if (!cleanId(n.id)) fail(`Narration ${i}: bad id`);
    if (!cleanText(n.text)) fail(`Narration ${i}: bad text`);
    if (timed(n, `Narration ${i}`)) {
      if ((n.startMs as number) < lastEnd) fail(`Narration ${i} overlaps the one before`);
      lastEnd = n.endMs as number;
    }
  });

  // Charts: known, not repeated, and on both laps
  const charts = Array.isArray(def.charts) ? def.charts : [];
  if (charts.length === 0 || charts.length > 4 || new Set(charts).size !== charts.length) fail('A lesson shows 1-4 different charts');
  for (const c of charts) {
    if (!oneOf(CHART_CHANNELS, c)) fail(`Unknown chart ${String(c)}`);
    else for (const s of ['driver', 'reference'] as const) if (!ctx.channels[s].has(c)) fail(`Chart ${c}: the ${s} lap has no ${c}`);
  }

  const practice = isObject(def.practiceExercise) ? def.practiceExercise : null;
  if (!practice || !cleanText(practice.title) || !cleanText(practice.instructions) || !oneOf(EVIDENCE_METRICS, practice.successMetric)) {
    fail('Bad practiceExercise');
  }
  return errors;
}
