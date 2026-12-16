import { normalize, sentenceKey, sentenceShape, splitSentences, type RepetitionMemory } from './repetition.ts';
import type { StorylineBook } from './storylines.ts';
import { newStorylineBook } from './storylines.ts';

// Race-scoped commentary memory (docs/broadcast-intelligence.md): what one broadcast (a Channel in
// src/lib/announcerCommentary.ts: one driver's session, language and preferences) has said, shared by both
// announcers. Kept in the server's memory beside the Channel and dropped with it, so nothing from another race or
// another broadcast can leak in, and nothing is written to the database per telemetry frame. Bounded throughout.
// Pure.

export type Statement = {
  id: number;
  at: number;
  speaker: 'lead' | 'color' | 'reporter';
  text: string;
  shape: string;
  drivers: string[];
  eventSeq: number;
  eventType: string;
  storylineIds: string[];
  vocabIds: string[];
  facts: string[];
  category: string;
  certainty: string;
  // Whether a viewer's page played it, when it reports back (the queue's acknowledgment); 'sent' until then
  playback: 'sent' | 'played' | 'dropped';
};

export type Prediction = { at: number; text: string; drivers: string[]; storylineId: string | null };
export type PendingTopic = { at: number; topic: string; drivers: string[]; storylineId: string | null; eventSeq: number };

export type BroadcastMemory = RepetitionMemory & {
  sessionKey: string;
  statementsLog: Statement[];
  vocabUsed: Map<string, number>;
  // Primary driver of each recent commentary, newest last
  driverFocus: string[];
  predictions: Prediction[];
  pending: PendingTopic[];
  storylines: StorylineBook;
  // A compact account of the whole race, for the prompt: counts and notable moments
  summary: { segments: number; byType: Record<string, number>; notable: { at: number; text: string }[]; lastFlag: string | null };
  nextId: number;
  limits: { statements: number; phrases: number };
};

const MAX_SENTENCES = 3000;
const MAX_FACTS = 400;
const MAX_NOTABLE = 12;
const MAX_PREDICTIONS = 10;
const MAX_PENDING = 4;

export function newMemory(sessionKey: string, limits = { statements: 50, phrases: 100 }): BroadcastMemory {
  return {
    sessionKey,
    sentencesEver: new Set(),
    statements: [],
    statementsLog: [],
    phrases: new Map(),
    facts: new Map(),
    vocabUsed: new Map(),
    driverFocus: [],
    predictions: [],
    pending: [],
    storylines: newStorylineBook(),
    summary: { segments: 0, byType: {}, notable: [], lastFlag: null },
    nextId: 1,
    limits,
  };
}

const trimMap = <K, V>(m: Map<K, V>, max: number) => {
  while (m.size > max) m.delete(m.keys().next().value as K);
};

export type Remembered = Omit<Statement, 'id' | 'shape' | 'playback'> & { phrases: string[]; factValues: { key: string; value: string }[] };

// Records what was said: its sentences (for the whole race), the statement, the phrases and vocabulary it used, the
// facts it gave, whose story it was, and any prediction
export function remember(memory: BroadcastMemory, lines: Remembered[], notable: string | null): Statement[] {
  const out: Statement[] = [];
  for (const l of lines) {
    for (const s of splitSentences(l.text)) memory.sentencesEver.add(sentenceKey(s));
    if (memory.sentencesEver.size > MAX_SENTENCES) memory.sentencesEver = new Set([...memory.sentencesEver].slice(-MAX_SENTENCES));
    const statement: Statement = { ...l, id: memory.nextId++, shape: sentenceShape(l.text), playback: 'sent' };
    delete (statement as Partial<Remembered>).phrases;
    delete (statement as Partial<Remembered>).factValues;
    memory.statements.push({ text: l.text, at: l.at, shape: statement.shape });
    memory.statementsLog.push(statement);
    for (const p of l.phrases) {
      memory.phrases.delete(normalize(p));
      memory.phrases.set(normalize(p), l.at);
    }
    for (const id of l.vocabIds) {
      memory.vocabUsed.delete(id);
      memory.vocabUsed.set(id, l.at);
    }
    for (const f of l.factValues) {
      memory.facts.delete(f.key);
      memory.facts.set(f.key, { value: f.value, at: l.at });
    }
    if (l.certainty === 'prediction') {
      memory.predictions.push({ at: l.at, text: l.text, drivers: l.drivers, storylineId: l.storylineIds[0] ?? null });
      memory.predictions = memory.predictions.slice(-MAX_PREDICTIONS);
    }
    out.push(statement);
  }
  const first = lines[0];
  if (first) {
    memory.driverFocus.push(first.drivers[0] ?? '');
    memory.driverFocus = memory.driverFocus.slice(-10);
    memory.summary.segments++;
    memory.summary.byType[first.eventType] = (memory.summary.byType[first.eventType] ?? 0) + 1;
  }
  if (notable) {
    memory.summary.notable.push({ at: first?.at ?? Date.now(), text: notable });
    memory.summary.notable = memory.summary.notable.slice(-MAX_NOTABLE);
  }
  memory.statements = memory.statements.slice(-memory.limits.statements);
  memory.statementsLog = memory.statementsLog.slice(-memory.limits.statements);
  trimMap(memory.phrases, memory.limits.phrases);
  trimMap(memory.vocabUsed, memory.limits.phrases * 2);
  trimMap(memory.facts, MAX_FACTS);
  return out;
}

// The same driver at the center of the last n commentaries
export function focusRun(memory: BroadcastMemory, driver: string): number {
  let n = 0;
  for (let i = memory.driverFocus.length - 1; i >= 0 && memory.driverFocus[i] === driver; i--) n++;
  return n;
}

export function addPending(memory: BroadcastMemory, topic: PendingTopic): void {
  memory.pending = [...memory.pending.filter((p) => p.topic !== topic.topic), topic].slice(-MAX_PENDING);
}

// Topics raised and not followed up, still fresh enough (3 minutes) to return to
export function openTopics(memory: BroadcastMemory, now: number): PendingTopic[] {
  memory.pending = memory.pending.filter((p) => now - p.at < 180_000);
  return memory.pending;
}

export function markPlayback(memory: BroadcastMemory, statementIds: number[], playback: 'played' | 'dropped'): void {
  for (const s of memory.statementsLog) if (statementIds.includes(s.id)) s.playback = playback;
}

// The last n lines, for the prompt
export const recentDialogue = (memory: BroadcastMemory, n: number, now: number) =>
  memory.statementsLog.slice(-n).map((s) => ({ speaker: s.speaker, text: s.text, secondsAgo: Math.round((now - s.at) / 1000) }));

// What was said earlier about these drivers (older than a minute), for the announcers to refer back to
export function earlierObservations(memory: BroadcastMemory, drivers: string[], now: number, max = 3): { minutesAgo: number; said: string }[] {
  if (drivers.length === 0) return [];
  return memory.statementsLog
    .filter((s) => now - s.at > 60_000 && s.drivers.some((d) => drivers.includes(d)) && (s.speaker === 'color' || s.certainty === 'prediction'))
    .slice(-max)
    .map((s) => ({ minutesAgo: Math.max(1, Math.round((now - s.at) / 60_000)), said: s.text }));
}
