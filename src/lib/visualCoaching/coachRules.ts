// Conversational Visual Coaching's rules (docs/visual-coaching.md, Phase 5): what the Coach is told about the lesson on
// screen and the lessons offered, and how its answer is checked. Pure. Every fact comes from the lesson the server
// rebuilt and its measured evidence, never from the page; the Coach's reply may state only numbers those facts hold
// (or the names' own digits), and its commands are checked by commands.ts.

import { hasTrackPosition } from '../trackPositions.ts';
import type { Evidence } from './evidence.ts';
import type { Formatters } from './format.ts';
import { allowedNumbers, areaDeltaFact, evidenceFact, unsupportedNumbers } from './generatorRules.ts';
import type { LessonAction, LessonDefinition, LessonTemplate } from './lessonSchema.ts';
import { MAX_REPLY_LENGTH } from './commands.ts';
import { PLAYBACK_RATES, lessonStateAt } from './timeline.ts';

// A lesson the page offers, as the Coach is told about it
export type OfferedLesson = {
  key: string;
  areaIndex: number;
  areaName: string;
  template: LessonTemplate;
  title: string;
  recommended: boolean;
  // Driver minus reference through the corner (s)
  deltaSeconds: number | null;
  generated: boolean;
};

export type OpenLesson = {
  definition: LessonDefinition;
  evidence: Evidence[];
  ms: number;
  rate: number;
  playing: boolean;
};

export type CoachFactsInput = {
  track: string;
  car: string;
  areas: { index: number; name: string }[];
  lessons: OfferedLesson[];
  lesson: OpenLesson | null;
  driving: boolean;
  aiEnabled: boolean;
  formatters: Formatters;
};

const seconds = (ms: number) => (ms / 1000).toFixed(1);

// What's on screen at ms: the chapter, the caption being said, the measurements, markers and notes shown and the
// charts brought forward
export function frameFacts(open: OpenLesson, f: Formatters): string[] {
  const def = open.definition;
  const state = lessonStateAt(def, open.ms);
  const chapter = def.chapters[state.chapterIndex];
  const byId = new Map(open.evidence.map((e) => [e.id, e]));
  const fact = (id: string | undefined) => {
    const e = id ? byId.get(id) : undefined;
    return e ? evidenceFact(e, f) : null;
  };
  const out: string[] = [
    `Playing chapter ${state.chapterIndex + 1} of ${def.chapters.length}: ${chapter?.id} "${chapter?.title}", at ${seconds(open.ms)} s of ${seconds(def.durationMs)} s, ${open.playing ? 'playing' : 'paused'} at ${open.rate}x.`,
    `Comparison: ${state.cursor.mode === 'distance' ? 'both cars at the same place on the track' : 'both cars at the same time since the start of the corner'}${state.holding ? ', the picture held still' : ''}.`,
  ];
  if (state.caption) out.push(`Caption on screen: "${state.caption.text}"`);
  for (const o of state.overlays as LessonAction[]) {
    if (o.type === 'showMeasurement') {
      const x = fact(o.evidenceId);
      if (x) out.push(`Measurement shown: ${x}`);
    } else if (o.type === 'showMarker') {
      const x = fact(o.evidenceId);
      out.push(`Marker shown: ${o.marker} on the ${o.source === 'both' ? 'both laps' : o.source === 'driver' ? "driver's lap" : "reference lap"}${x ? ` (${x})` : ''}`);
    } else if (o.type === 'showAnnotation') {
      out.push(`Note shown: "${o.text}"`);
    } else if (o.type === 'highlightTelemetry') {
      out.push(`Highlighted on the ${o.channel} chart`);
    } else if (o.type === 'emphasizeChannel') {
      out.push(`Chart brought forward: ${o.channel}`);
    } else if (o.type === 'zoomCorner') {
      out.push('The map is zoomed into the corner');
    }
  }
  return out;
}

// The caption that explains the frame: the one on screen, else the chapter's last one before it, else its first
export function frameCaption(def: LessonDefinition, ms: number): string | null {
  const state = lessonStateAt(def, ms);
  if (state.caption) return state.caption.text;
  const chapter = def.chapters[state.chapterIndex];
  if (!chapter) return null;
  const inChapter = def.narration.filter((n) => n.startMs >= chapter.startMs && n.startMs < chapter.endMs);
  return [...inChapter].reverse().find((n) => n.startMs <= ms)?.text ?? inChapter[0]?.text ?? null;
}

const TEMPLATE_NAMES: Record<LessonTemplate, string> = {
  'steering-comparison': 'steering comparison',
  'racing-line-comparison': 'racing line comparison',
  'brake-throttle-comparison': 'brake and throttle comparison',
  'trail-braking': 'trail braking',
  'corner-time-loss': 'corner time loss',
};

// Every fact the Coach is given, and every number its reply may use
export function coachFacts(input: CoachFactsInput): { content: string; allowed: Set<string> } {
  const f = input.formatters;
  const lines: string[] = [`Track: ${input.track}. Car: ${input.car}.`];
  lines.push(input.driving ? 'The driver is OUT ON TRACK right now: open and play no lessons until they are back in the pits.' : 'The driver is not on track (reviewing the session).');
  lines.push(input.aiEnabled ? '' : 'Writing new lessons (generateLesson) is off.');
  lines.push('Corners (areaIndex: name):', ...input.areas.map((a) => `- ${a.index}: ${a.name}`));
  if (input.lessons.length > 0) {
    lines.push('Lessons offered (lesson key | corner | type | title | time through the corner):');
    for (const l of input.lessons) {
      const delta =
        l.deltaSeconds == null ? 'not measured' : `${f.plain(Math.abs(l.deltaSeconds), 2)} s ${l.deltaSeconds >= 0 ? 'slower' : 'faster'} than the reference`;
      lines.push(
        `- ${l.key} | ${l.areaName} | ${TEMPLATE_NAMES[l.template]}${l.recommended ? ' (recommended for this corner)' : ''}${l.generated ? ' (written by the AI)' : ''} | ${l.title} | ${delta}`
      );
    }
  } else {
    lines.push('No lessons are offered for these laps.');
  }
  const open = input.lesson;
  if (open) {
    const def = open.definition;
    lines.push(
      `Lesson open: "${def.title}" (${TEMPLATE_NAMES[def.template]}) at ${def.area.name}.`,
      `Chapters (id: title, from-to s): ${def.chapters.map((c, i) => `${i + 1}. ${c.id}: "${c.title}", ${seconds(c.startMs)}-${seconds(c.endMs)}`).join('; ')}.`,
      `Charts it shows (channels you may bring forward): ${def.charts.join(', ')}.`,
      ...frameFacts(open, f)
    );
    const delta = areaDeltaFact(open.evidence, f);
    if (delta) lines.push(`${delta}.`);
    lines.push('Measured evidence of this lesson (id, metric: values):', ...open.evidence.map((e) => evidenceFact(e, f)).filter((x): x is string => x !== null).map((x) => `- ${x}`));
    lines.push(`Practice exercise: ${def.practiceExercise.title}. ${def.practiceExercise.instructions}`);
  } else {
    lines.push('No lesson is open.');
  }
  lines.push(`Playback speeds: ${PLAYBACK_RATES.map((r) => `${r}x`).join(', ')}.`);
  const content = lines.filter(Boolean).join('\n');
  return { content, allowed: allowedNumbers([content]) };
}

// What's wrong with a reply: empty, too long, markup, a number the facts don't hold, a place on the track
export function replyProblems(reply: unknown, allowed: ReadonlySet<string>): string[] {
  if (typeof reply !== 'string' || !reply.trim()) return ['The reply is empty.'];
  const problems: string[] = [];
  if (reply.length > MAX_REPLY_LENGTH) problems.push(`The reply is longer than ${MAX_REPLY_LENGTH} characters: say it in one to three short sentences.`);
  if (/[<>]|javascript:|```/i.test(reply)) problems.push('The reply has markup or code: write plain spoken words only.');
  const numbers = unsupportedNumbers(reply, allowed);
  if (numbers.length) problems.push(`The reply has numbers the facts don't hold (${numbers.slice(0, 5).join(', ')}): use only the measured values given, or none.`);
  if (hasTrackPosition(reply)) problems.push('The reply says where on the track something happens: say it only against the reference lap (earlier, later, inside, outside).');
  return problems;
}

