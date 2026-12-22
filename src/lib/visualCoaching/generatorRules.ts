// The Visual Lesson Generator's rules (docs/visual-coaching.md, Phase 3): what the AI is given, and how its answer is
// checked and put into a lesson. The AI never builds a lesson: every candidate lesson is first built by its template
// from the measured evidence (templates.ts), and the AI picks one of them and writes its words (title, captions,
// annotations, practice exercise) into the slots that lesson already has. It writes no numbers: every measured value
// stays in the template's own captions and measurements, and a chapter whose captions state any keeps them as written
// (a model can copy every number right and still say "less" for "more"). Anything it gets wrong is put back to the
// template's own wording, so a lesson is never worse than the deterministic one. Pure.

import { hasTrackPosition } from '../trackPositions.ts';
import type { Evidence, EvidenceMetric } from './evidence.ts';
import { formatEvidence, placeDifference, type Formatters } from './format.ts';
import type { Language } from '../i18n/languages.ts';
import {
  DIFFICULTIES, PRIORITIES, TEMPLATE_IDS, type Chapter, type LessonAction, type LessonDefinition, type LessonTemplate, type NarrationSegment,
} from './lessonSchema.ts';

// Raised when what the generator stores or asks for changes meaning
export const GENERATOR_VERSION = 1;

// The AI's answer, as the response format describes it (generatorSchema.ts)
export type GeneratedLesson = {
  template: string;
  title: string;
  difficulty: string;
  priority: string;
  // Why this lesson for this corner, for the driver (one or two sentences)
  rationale: string;
  captions: { chapterId: string; lines: string[] }[];
  annotations: { chapterId: string; anchor: string; evidenceId: string | null; text: string }[];
  practice: { title: string; instructions: string; successMetric: string };
};

// A lesson a template built for the corner, with the finding and strength it assessed
export type GeneratorCandidate = { template: LessonTemplate; finding: string; strength: number; definition: LessonDefinition };

export const LIMITS = {
  title: 90,
  rationale: 300,
  caption: 220,
  captionsPerChapter: 3,
  annotation: 110,
  annotations: 3,
  practiceTitle: 90,
  practiceInstructions: 300,
  // Captions must be readable while their chapter plays: at most this many words a second of it
  wordsPerSecond: 3.2,
} as const;

// Numbers as they're written: "12", "0.21", "0,21", "1.234" (whatever the locale)
const NUMBER_RE = /\d+(?:[.,]\d+)*/g;
export const numbersIn = (text: string): string[] => text.match(NUMBER_RE) ?? [];

// The numbers the AI may write: only those inside the names it's given (a corner called T1-2, a car's model number)
export function allowedNumbers(sources: string[]): Set<string> {
  const out = new Set<string>();
  for (const s of sources) for (const n of numbersIn(s)) out.add(n);
  return out;
}

export const unsupportedNumbers = (text: string, allowed: ReadonlySet<string>) => numbersIn(text).filter((n) => !allowed.has(n));

// Shown as text, never markup (the same rule as lessonSchema.ts' cleanText)
const cleanText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[<>]|javascript:/i.test(v) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);

const words = (lines: string[]) => lines.join(' ').split(/\s+/).filter(Boolean).length;

// One piece of evidence for the prompt: both laps' values as the lesson shows them, a place only against the
// reference's ("8 m earlier than the reference"), a line only against the reference's line
export function evidenceFact(e: Evidence, f: Formatters): string | null {
  const head = `${e.id} (${e.metric}${e.phase ? `, ${e.phase}` : ''})`;
  if (e.unit === 'position') {
    const d = placeDifference(e);
    if (d === null) return null;
    const shown = f.placeChange(d);
    return numbersIn(shown).every((n) => Number(n.replace(',', '.')) === 0)
      ? `${head}: the driver at the same place as the reference`
      : `${head}: the driver ${shown} ${d < 0 ? 'earlier' : 'later'} than the reference`;
  }
  if (e.unit === 'offset') {
    if (e.driverValue === null) return null;
    const shown = f.lateral(e.driverValue);
    return `${head}: the driver's line ${shown} ${e.driverValue >= 0 ? 'inside' : 'outside'} the reference's line`;
  }
  const driver = e.driverValue === null ? 'not recorded' : formatEvidence(e, e.driverValue, f);
  const reference = e.referenceValue === null ? 'not recorded' : formatEvidence(e, e.referenceValue, f);
  return `${head}: driver ${driver}, reference ${reference}`;
}

// The time lost or gained through the area, as the lessons write it
export function areaDeltaFact(evidence: Evidence[], f: Formatters): string | null {
  const e = evidence.find((x) => x.id === 'ev-area-time');
  if (!e || e.driverValue === null || e.referenceValue === null) return null;
  const delta = e.driverValue - e.referenceValue;
  return `Time through the area: the driver ${f.plain(Math.abs(delta), 2)} s ${delta >= 0 ? 'slower' : 'faster'} than the reference`;
}

// The names a lesson is about, whose digits are part of the name, not a measurement
export const lessonNames = (def: LessonDefinition) => [def.track.name, def.car, def.area.name];

const withoutNames = (text: string, names: string[]) => names.reduce((t, n) => (n ? t.split(n).join(' ') : t), text);

// The chapters whose own captions state a measured value: the AI can't caption them, so the measurements are always
// said by the template's fixed wording
export function lockedChapters(def: LessonDefinition): Set<string> {
  const names = lessonNames(def);
  return new Set(
    def.chapters
      .filter((ch) => def.narration.some((n) => n.startMs >= ch.startMs && n.startMs < ch.endMs && numbersIn(withoutNames(n.text, names)).length > 0))
      .map((ch) => ch.id)
  );
}

// The layout in force through a chapter (its setLayout action)
export function chapterLayout(def: LessonDefinition, chapter: Chapter): string | null {
  const a = def.actions.find((x) => x.type === 'setLayout' && x.startMs <= chapter.startMs && x.endMs >= chapter.endMs);
  return a && a.type === 'setLayout' ? a.layout : null;
}

// Where an annotation can be shown in each layout: the map always, the wheels in split and wheels
const anchorsFor = (layout: string | null): string[] => (layout === 'split' || layout === 'wheels' ? ['map', 'wheels'] : ['map']);

// A candidate for the prompt: its chapters with their scene, layout, length and current captions
export function candidateBlock(c: GeneratorCandidate): string {
  const def = c.definition;
  const lines = [`Template ${c.template}: finding ${c.finding}, strength ${c.strength.toFixed(2)}, ${Math.round(def.durationMs / 1000)} s`];
  lines.push(`  Title: ${def.title}`);
  const locked = lockedChapters(def);
  for (const ch of def.chapters) {
    const seconds = (ch.endMs - ch.startMs) / 1000;
    const layout = chapterLayout(def, ch);
    const captions = locked.has(ch.id) ? 'states measurements: kept as written, write no captions for it' : `captions of at most ${Math.floor(seconds * LIMITS.wordsPerSecond)} words`;
    lines.push(`  Chapter ${ch.id} ("${ch.title}", ${ch.scene}, ${seconds.toFixed(1)} s, ${captions}, annotation anchors: ${anchorsFor(layout).join(' or ')})`);
    for (const n of def.narration.filter((x) => x.startMs >= ch.startMs && x.startMs < ch.endMs)) lines.push(`    Caption: ${n.text}`);
  }
  lines.push(`  Practice: ${def.practiceExercise.title}: ${def.practiceExercise.instructions} (metric ${def.practiceExercise.successMetric})`);
  return lines.join('\n');
}

// The practice metrics a lesson may measure success by: evidence the corner has on both laps
export const practiceMetrics = (evidence: Evidence[]): EvidenceMetric[] => [
  ...new Set(evidence.filter((e) => e.driverValue !== null && (e.referenceValue !== null || e.unit === 'offset')).map((e) => e.metric)),
];

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

// Every text the answer has, for the language and track-position checks
export function answerTexts(answer: GeneratedLesson): string[] {
  return [
    answer.title,
    answer.rationale,
    ...answer.captions.flatMap((c) => c.lines),
    ...answer.annotations.map((a) => a.text),
    answer.practice.title,
    answer.practice.instructions,
  ].filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
}

// What's wrong with an answer, as English feedback for its one rewrite; empty when nothing is
export function answerProblems(answer: GeneratedLesson, candidates: GeneratorCandidate[], evidence: Evidence[], allowed: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const candidate = candidates.find((c) => c.template === answer.template);
  if (!candidate) {
    problems.push(`template must be one of ${candidates.map((c) => c.template).join(', ')}.`);
    return problems;
  }
  const def = candidate.definition;
  const locked = lockedChapters(def);
  const numbers = (text: string, what: string) => {
    const bad = unsupportedNumbers(text, allowed);
    if (bad.length) problems.push(`${what} has numbers (${[...new Set(bad)].join(', ')}): write no numbers, as the lesson already shows every measurement; say the difference in words.`);
  };
  if (!cleanText(answer.title, LIMITS.title)) problems.push(`title must be plain text of at most ${LIMITS.title} characters.`);
  else numbers(answer.title, 'title');
  if (!cleanText(answer.rationale, LIMITS.rationale)) problems.push(`rationale must be plain text of at most ${LIMITS.rationale} characters.`);
  else numbers(answer.rationale, 'rationale');
  const seen = new Set<string>();
  for (const c of answer.captions) {
    const chapter = def.chapters.find((ch) => ch.id === c.chapterId);
    if (!chapter) {
      problems.push(`captions name chapter ${c.chapterId}, which ${answer.template} doesn't have.`);
      continue;
    }
    if (seen.has(c.chapterId)) problems.push(`chapter ${c.chapterId} has captions twice.`);
    seen.add(c.chapterId);
    if (locked.has(chapter.id)) {
      problems.push(`chapter ${c.chapterId} states measurements and keeps its own captions: leave it out of captions.`);
      continue;
    }
    if (c.lines.length === 0 || c.lines.length > LIMITS.captionsPerChapter || !c.lines.every((l) => cleanText(l, LIMITS.caption))) {
      problems.push(`chapter ${c.chapterId} needs 1-${LIMITS.captionsPerChapter} captions of plain text, each at most ${LIMITS.caption} characters.`);
      continue;
    }
    const max = Math.floor(((chapter.endMs - chapter.startMs) / 1000) * LIMITS.wordsPerSecond);
    if (words(c.lines) > max) problems.push(`chapter ${c.chapterId}'s captions are too long to read while it plays: at most ${max} words.`);
    c.lines.forEach((l) => numbers(l, `A caption of chapter ${c.chapterId}`));
  }
  if (answer.annotations.length > LIMITS.annotations) problems.push(`at most ${LIMITS.annotations} annotations.`);
  for (const a of answer.annotations) {
    const chapter = def.chapters.find((ch) => ch.id === a.chapterId);
    if (!chapter) problems.push(`an annotation names chapter ${a.chapterId}, which ${answer.template} doesn't have.`);
    else if (!anchorsFor(chapterLayout(def, chapter)).includes(a.anchor)) problems.push(`chapter ${a.chapterId} can't show an annotation on ${a.anchor}.`);
    if (a.evidenceId !== null && !evidence.some((e) => e.id === a.evidenceId)) problems.push(`annotation evidence ${a.evidenceId} doesn't exist.`);
    if (!cleanText(a.text, LIMITS.annotation)) problems.push(`annotations must be plain text of at most ${LIMITS.annotation} characters.`);
    else numbers(a.text, 'An annotation');
  }
  if (!oneOf(DIFFICULTIES, answer.difficulty)) problems.push(`difficulty must be one of ${DIFFICULTIES.join(', ')}.`);
  if (!oneOf(PRIORITIES, answer.priority)) problems.push(`priority must be one of ${PRIORITIES.join(', ')}.`);
  const metrics = practiceMetrics(evidence);
  if (!cleanText(answer.practice.title, LIMITS.practiceTitle) || !cleanText(answer.practice.instructions, LIMITS.practiceInstructions)) {
    problems.push('practice needs a short title and instructions of plain text.');
  } else {
    numbers(answer.practice.title, 'The practice title');
    numbers(answer.practice.instructions, 'The practice instructions');
  }
  if (!oneOf(metrics, answer.practice.successMetric)) problems.push(`practice.successMetric must be one of ${metrics.join(', ')}.`);
  return problems;
}

// Captions split evenly across their chapter, like LessonWriter.say
function captionsFor(chapter: Chapter, lines: string[]): NarrationSegment[] {
  const span = (chapter.endMs - chapter.startMs) / lines.length;
  return lines.map((text, i) => ({
    id: `${chapter.id}-${i}`,
    startMs: Math.round(chapter.startMs + i * span),
    endMs: Math.round(chapter.startMs + (i + 1) * span),
    text: text.trim(),
  }));
}

export type AppliedLesson = {
  definition: LessonDefinition;
  rationale: string | null;
  // The pieces of the answer that were left out and the template's own wording kept, for the log and the Admin
  dropped: string[];
};

// The candidate lesson the answer picked, with every piece of the answer that passes its checks put in, and the
// template's own wording kept for every piece that doesn't. Null when the answer picked no candidate. A piece is
// left out when it has a number the facts don't, says where on the track something happens, doesn't fit its slot,
// or (extra) the caller's language check says so.
export function applyGenerated(
  answer: GeneratedLesson,
  candidates: GeneratorCandidate[],
  evidence: Evidence[],
  allowed: ReadonlySet<string>,
  extra: (text: string) => boolean = () => true
): AppliedLesson | null {
  const candidate = candidates.find((c) => c.template === answer.template);
  if (!candidate || !oneOf(TEMPLATE_IDS, answer.template)) return null;
  const base = candidate.definition;
  const locked = lockedChapters(base);
  const dropped: string[] = [];
  const ok = (text: unknown, max: number): text is string =>
    cleanText(text, max) && unsupportedNumbers(text, allowed).length === 0 && !hasTrackPosition(text) && extra(text);

  const title = ok(answer.title, LIMITS.title) ? answer.title.trim() : (dropped.push('title'), base.title);
  const rationale = ok(answer.rationale, LIMITS.rationale) ? answer.rationale.trim() : (dropped.push('rationale'), null);

  // Captions, chapter by chapter
  const replaced = new Map<string, NarrationSegment[]>();
  for (const c of answer.captions) {
    const chapter = base.chapters.find((ch) => ch.id === c.chapterId);
    if (!chapter || replaced.has(chapter.id)) continue;
    if (locked.has(chapter.id)) {
      dropped.push(`captions:${chapter.id}`);
      continue;
    }
    const max = Math.floor(((chapter.endMs - chapter.startMs) / 1000) * LIMITS.wordsPerSecond);
    const fits = c.lines.length > 0 && c.lines.length <= LIMITS.captionsPerChapter && words(c.lines) <= max && c.lines.every((l) => ok(l, LIMITS.caption));
    if (fits) replaced.set(chapter.id, captionsFor(chapter, c.lines));
    else dropped.push(`captions:${chapter.id}`);
  }
  const narration = base.chapters.flatMap((ch) =>
    replaced.get(ch.id) ?? base.narration.filter((n) => n.startMs >= ch.startMs && n.startMs < ch.endMs)
  );

  // Annotations: one per chapter and anchor, over its whole chapter
  const annotations: LessonAction[] = [];
  const used = new Set<string>();
  for (const a of answer.annotations.slice(0, LIMITS.annotations)) {
    const chapter = base.chapters.find((ch) => ch.id === a.chapterId);
    const anchorOk = chapter && anchorsFor(chapterLayout(base, chapter)).includes(a.anchor) && (a.anchor === 'map' || a.anchor === 'wheels');
    const evidenceOk = a.evidenceId === null || evidence.some((e) => e.id === a.evidenceId);
    const key = `${a.chapterId}:${a.anchor}`;
    if (!chapter || !anchorOk || !evidenceOk || used.has(key) || !ok(a.text, LIMITS.annotation)) {
      dropped.push(`annotation:${a.chapterId}`);
      continue;
    }
    used.add(key);
    annotations.push({
      type: 'showAnnotation',
      startMs: chapter.startMs,
      endMs: chapter.endMs,
      anchor: a.anchor as 'map' | 'wheels',
      text: a.text.trim(),
      ...(a.evidenceId ? { evidenceId: a.evidenceId } : {}),
    });
  }

  const metrics = practiceMetrics(evidence);
  const practice =
    ok(answer.practice.title, LIMITS.practiceTitle) && ok(answer.practice.instructions, LIMITS.practiceInstructions) && oneOf(metrics, answer.practice.successMetric)
      ? { title: answer.practice.title.trim(), instructions: answer.practice.instructions.trim(), successMetric: answer.practice.successMetric }
      : (dropped.push('practice'), base.practiceExercise);
  // The practice chapter's caption is the practice instructions, so they change together
  const practiceChapter = base.chapters.find((ch) => ch.scene === 'practice');
  const withPractice =
    practice !== base.practiceExercise && practiceChapter && !replaced.has(practiceChapter.id) && !locked.has(practiceChapter.id)
      ? narration.filter((n) => !(n.startMs >= practiceChapter.startMs && n.startMs < practiceChapter.endMs)).concat(captionsFor(practiceChapter, [practice.instructions]))
      : narration;

  const difficulty = oneOf(DIFFICULTIES, answer.difficulty) ? answer.difficulty : (dropped.push('difficulty'), base.difficulty);
  const priority = oneOf(PRIORITIES, answer.priority) ? answer.priority : (dropped.push('priority'), base.priority);

  return {
    definition: {
      ...base,
      title,
      difficulty,
      priority,
      actions: [...base.actions, ...annotations],
      narration: withPractice.sort((a, b) => a.startMs - b.startMs),
      practiceExercise: practice,
    },
    rationale,
    dropped,
  };
}

// A short, stable fingerprint of a corner's evidence (FNV-1a over its ids and values): a stored lesson is only played
// against exactly the evidence it was written from
export function evidenceFingerprint(evidence: Evidence[]): string {
  const text = evidence
    .map((e) => [e.id, e.metric, e.driverValue, e.referenceValue, e.driverAtM ?? null, e.referenceAtM ?? null].map((v) => (typeof v === 'number' ? v.toFixed(4) : String(v))).join('|'))
    .join(';');
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${GENERATOR_VERSION}-${hash.toString(16).padStart(8, '0')}-${evidence.length}`;
}

export type GeneratorInput = {
  candidates: GeneratorCandidate[];
  evidence: Evidence[];
  track: string;
  car: string;
  area: string;
  // The candidate the driver asked for, if any; the AI then writes that one
  template: string | null;
  formatters: Formatters;
  language: Language;
  // The driver's teaching level from Driver Rating (Phase 6), or null without a rating: it changes how the lesson is
  // worded, never which lesson the driver may have
  driverLevel?: (typeof DIFFICULTIES)[number] | null;
};

// How the words are pitched at each teaching level (the spec's skill progression)
export const LEVEL_GUIDANCE: Record<(typeof DIFFICULTIES)[number], string> = {
  foundation: 'plain everyday words, one idea per caption, explain any racing term the first time, and keep the practice to one simple focus',
  developing: 'plain words with the common racing terms (brake point, apex, turn-in), one or two ideas per chapter, and a practice with one clear reference to aim for',
  intermediate: 'normal racing vocabulary (trail braking, weight transfer, minimum speed), linking cause and effect between the phases of the corner',
  advanced: 'precise technical vocabulary and finer detail (brake release, small steering corrections, traction on exit), assuming the basics',
  expert: 'concise, technical language about marginal gains and combined tyre demand, with a practice that asks for high-precision consistency',
};

// The facts the AI is given, and every number it may use
export function generatorPrompt(input: GeneratorInput) {
  const facts = input.evidence.map((e) => evidenceFact(e, input.formatters)).filter((f): f is string => f !== null);
  const delta = areaDeltaFact(input.evidence, input.formatters);
  const metrics = practiceMetrics(input.evidence);
  const content = [
    `Track: ${input.track}. Car: ${input.car}. Corner (focus area): ${input.area}.`,
    delta ? `${delta}.` : '',
    'Measured evidence (id, metric: values):',
    ...facts.map((f) => `- ${f}`),
    `Practice success metrics you may use: ${metrics.join(', ')}.`,
    input.template ? `The driver asked for the ${input.template} lesson: pick that candidate.` : '',
    input.driverLevel
      ? `The driver's teaching level is ${input.driverLevel}: write with ${LEVEL_GUIDANCE[input.driverLevel]}. Never mention the level or any rating to the driver.`
      : '',
    'Candidate lessons:',
    ...input.candidates.map(candidateBlock),
  ]
    .filter(Boolean)
    .join('\n');
  return { content, allowed: allowedNumbers([input.track, input.car, input.area]) };
}

// What a stored lesson's status is now: one still queued or generating after this long was interrupted (a restart)
export const STALE_GENERATION_MS = 5 * 60_000;
export const GENERATION_STATUSES = ['queued', 'generating', 'ready', 'failed'] as const;
export type GenerationStatus = (typeof GENERATION_STATUSES)[number];
export const GENERATION_ERRORS = ['interrupted', 'invalid', 'aiFailed', 'notAvailable'] as const;
export type GenerationError = (typeof GENERATION_ERRORS)[number];

export function currentStatus(status: GenerationStatus, updatedAt: Date, now = Date.now()): { status: GenerationStatus; error: GenerationError | null } {
  if ((status === 'queued' || status === 'generating') && now - updatedAt.getTime() > STALE_GENERATION_MS) return { status: 'failed', error: 'interrupted' };
  return { status, error: null };
}
