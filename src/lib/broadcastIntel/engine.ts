import { createAgent } from 'langchain';
import type { AiModel } from '@/lib/aiModelList';
import { chatModel } from '@/lib/aiModels';
import type { Classified, Decision, DirectorContext } from '@/lib/broadcastDirector';
import type { BroadcastTracker, SessionPhase } from '@/lib/broadcastTracker';
import type { LineFacts } from '@/lib/broadcastValidation';
import type { Language } from '@/lib/i18n/languages';
import { validateLines, type AnnouncerLine, type LinePlan } from '@/lib/raceAnnouncer';
import { isBroadcastSimulator, supportedEvidence, unavailableFacts, type BroadcastSimulator } from './capabilities';
import { bandOf, secondsFor, tenFrom, toFive } from './intensity';
import { analyzeRace, newIntelState, relevantInsights, type Insight, type IntelState } from './intelligence';
import { addPending, earlierObservations, focusRun, newMemory, openTopics, recentDialogue, remember, type BroadcastMemory } from './memory';
import { intelLinesSchema, intelSystemPrompt, type IntelWrittenLine } from './prompt';
import { checkRepetition, containsPhrase, regenerationFeedback, sentenceShape, type RepetitionVerdict } from './repetition';
import { momentCategories, momentEvidence, retrieveTransitions, retrieveVocabulary, type TransitionNeed } from './retrieval';
import type { BroadcastIntelSettings } from './settings';
import { activeStories, fromTracker, markCommented, meaningfulDevelopment, storiesOf, storyOnCooldown, updateStories, type StoryInput } from './storylines';
import type { VocabEntry, VocabPhase } from './types';

// The Broadcast Intelligence Engine's part of one broadcast (src/lib/announcerCommentary.ts's Channel), when the
// engine is on for its listeners (docs/broadcast-intelligence.md). The Commentary Director still decides what is
// said; around it the engine keeps the race's intelligence and storylines up to date, holds back a commentary that
// would only repeat (a storyline with nothing new, the same driver too long, facts just said), writes the AI lines
// with a fitting vocabulary palette, the insights, storylines and memory, checks every line for repetition as well
// as facts (one regeneration, then the line goes, or for a critical moment the fixed wording), and remembers what
// was said. Everything is in the Channel's memory: one race, one broadcast.

export type IntelChannel = {
  memory: BroadcastMemory;
  intel: IntelState;
  insights: Insight[];
  previousFlag: string | null;
  simulator: BroadcastSimulator;
};

export function newIntelChannel(sessionKey: string, settings: BroadcastIntelSettings, simulator: string | null | undefined): IntelChannel {
  return {
    memory: newMemory(sessionKey, { statements: settings.repetition.recentStatements, phrases: settings.repetition.recentPhrases }),
    intel: newIntelState(),
    insights: [],
    previousFlag: null,
    simulator: isBroadcastSimulator(simulator) ? simulator : 'iracing',
  };
}

export function directorOverrides(settings: BroadcastIntelSettings): DirectorContext['overrides'] {
  return {
    priorities: settings.director.priorities,
    expiryMs: Object.fromEntries(Object.entries(settings.director.expirySeconds).map(([k, s]) => [k, (s ?? 0) * 1000])),
  };
}

// Brings the race intelligence and the storylines up to date (cheap; the analysis itself runs every 2 s at most)
export function refreshIntel(ch: IntelChannel, tracker: BroadcastTracker, listenerNames: string[], now: number): void {
  ch.insights = analyzeRace(ch.intel, tracker, now);
  const inputs: StoryInput[] = tracker.storylines().map(fromTracker);
  for (const i of ch.insights) {
    if (i.kind === 'train') inputs.push({ id: i.id, kind: 'train', drivers: i.drivers, facts: i.facts, significance: 2, climax: false, ended: false });
    if (i.kind === 'closingFast' || i.kind === 'alongside' || i.kind === 'pullingAway') {
      const id = `battle:${i.cars[0]}>${i.cars[1]}`;
      if (inputs.some((x) => x.id === id)) continue;
      // cars is [behind, ahead] for every battle insight: say who is where, as a storyline's drivers have no order
      const behind = nameOfIdx(tracker, i.cars[0]);
      const ahead = nameOfIdx(tracker, i.cars[1]);
      inputs.push({
        id,
        kind: 'battle',
        drivers: i.drivers,
        facts: { ...i.facts, carAhead: ahead, carBehind: behind },
        significance: typeof i.facts.position === 'number' && i.facts.position <= 3 ? 3 : 2,
        climax: i.kind === 'alongside',
        ended: false,
      });
    }
  }
  updateStories(ch.memory.storylines, inputs, listenerNames, now);
}

export const vocabPhase = (phase: SessionPhase): VocabPhase => (phase === 'session' ? 'practice' : phase);

const nameOfIdx = (tracker: BroadcastTracker, idx: number) => tracker.roster().find((r) => r.idx === idx)?.driver ?? null;

export function decisionDrivers(decision: Decision, tracker: BroadcastTracker, listener: string): string[] {
  const names = decision.selected.cars.map((c) => (c === tracker.userIdx ? listener : nameOfIdx(tracker, c))).filter((n): n is string => !!n);
  const e = decision.selected.event as unknown as Record<string, unknown>;
  for (const k of ['driver', 'passed', 'ahead', 'behind', 'leader', 'winner', 'passedBy']) if (typeof e[k] === 'string' && !names.includes(e[k] as string)) names.push(e[k] as string);
  return names.length ? names : [listener];
}

// The facts a decision states, as keys and values, for the fact cooldown: the same values again within it add
// nothing
export function decisionFacts(c: Classified, drivers: string[]): { key: string; value: string }[] {
  const e = c.event as unknown as Record<string, unknown>;
  const pick = ['position', 'to', 'phase', 'flag', 'kind', 'change', 'added', 'total', 'lap'].filter((k) => e[k] !== undefined && e[k] !== null).map((k) => `${k}=${String(e[k])}`);
  const gap = typeof e.gap === 'number' ? [`gap=${(e.gap as number).toFixed(1)}`] : [];
  const time = typeof e.lapTime === 'number' ? [`lapTime=${(e.lapTime as number).toFixed(1)}`] : [];
  return [{ key: `${c.event.type}:${drivers.join('|')}`, value: [...pick, ...gap, ...time].join(',') }];
}

export type Gate = { ok: true } | { ok: false; reason: 'storylineCooldown' | 'driverFocus' | 'factCooldown' };

// Whether the Director's choice would only repeat the broadcast: critical and major moments always go through
export function gateDecision(ch: IntelChannel, decision: Decision, drivers: string[], settings: BroadcastIntelSettings, now: number): Gate {
  const c = decision.selected;
  if (c.priority <= 1) return { ok: true };
  const stories = storiesFor(ch, c);
  const developing = stories.some(meaningfulDevelopment);
  if (stories.length > 0 && stories.every((s) => storyOnCooldown(s, settings.repetition.storylineCooldownS, now))) return { ok: false, reason: 'storylineCooldown' };
  if (drivers[0] && focusRun(ch.memory, drivers[0]) >= settings.repetition.maxDriverFocus && !developing) return { ok: false, reason: 'driverFocus' };
  const facts = decisionFacts(c, drivers);
  const repeated = facts.every((f) => {
    const said = ch.memory.facts.get(f.key);
    return said && said.value === f.value && now - said.at < settings.repetition.factCooldownS * 1000;
  });
  if (repeated) return { ok: false, reason: 'factCooldown' };
  return { ok: true };
}

function storiesFor(ch: IntelChannel, c: Classified) {
  const e = c.event as unknown as Record<string, unknown>;
  if (c.event.type === 'storyline') {
    const story = e.storyline as { id: string; kind: string; drivers: string[] };
    const s = ch.memory.storylines.stories.get(story.id);
    // a long battle is the same story as the battle of those two drivers just called
    const same = (d: string[]) => d.length === story.drivers.length && d.every((x) => story.drivers.includes(x));
    const battles = story.kind === 'longBattle' ? [...ch.memory.storylines.stories.values()].filter((b) => b.kind === 'battle' && same(b.drivers)) : [];
    return [...(s ? [s] : []), ...battles];
  }
  if (c.event.type === 'battle') {
    const s = ch.memory.storylines.stories.get(`battle:${e.behindIdx}>${e.aheadIdx}`);
    return s ? [s] : [];
  }
  return [];
}

export type IntelLineMeta = {
  vocabIds: string[];
  transitionIds: string[];
  storylineIds: string[];
  eventIds: number[];
  drivers: string[];
  certainty: string;
  category: string;
  newFacts: string[];
  followUp: boolean;
  similarity: number;
  intensity10: number;
};

export type IntelWriteResult = {
  lines: AnnouncerLine[];
  meta: IntelLineMeta[];
  dropped: { speaker: string; text: string; reason: string }[];
  repetition: { text: string; reasons: string[] }[];
  regenerated: boolean;
  offered: VocabEntry[];
  transitions: VocabEntry[];
  insights: Insight[];
  intensity10: number;
  model: string | null;
  ms: number;
  // Every line failed: a critical moment falls back to the fixed wording
  needsFallback: boolean;
};

const modelName = (m: unknown) => {
  const o = m as { model?: string; modelName?: string; inner?: { model?: string } };
  return o.model ?? o.modelName ?? null;
};

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
};

// Writes the AI lines for a decision with the engine: the request the RaceAnnouncer would get (request, facts), plus
// the engine's palette, intelligence, storylines and memory
export async function writeIntelLines(input: {
  ch: IntelChannel;
  decision: Decision;
  plans: LinePlan[];
  request: Record<string, unknown>;
  facts: LineFacts;
  tracker: BroadcastTracker;
  listener: string;
  drivers: string[];
  settings: BroadcastIntelSettings;
  vocabulary: VocabEntry[];
  language: Language;
  spanishAccent: 'latinAmerica' | 'spain';
  instructions: string;
  maxIntensityFive: number;
  phase: SessionPhase;
  wet: boolean;
  hasWeather: boolean;
  discipline: string | null;
  feature: 'raceAnnouncer' | 'raceAnnouncerRoutine';
  model?: AiModel;
  signal?: AbortSignal;
  now: number;
}): Promise<IntelWriteResult> {
  const { ch, decision, settings, now } = input;
  const c = decision.selected;
  const started = Date.now();
  const i10 = settings.director.dynamicIntensity ? tenFrom(decision.intensity, c, input.maxIntensityFive, input.phase === 'finalLaps') : decision.intensity * 2;
  // Not every moment needs both voices: below the critical, the Color answers only as often as the Admin's interaction
  let plans = input.plans;
  if (plans.length > 1 && c.priority >= 2 && hash(`${ch.memory.sessionKey}|${c.seq}`) > settings.interaction) plans = plans.slice(0, 1);
  const phase = vocabPhase(input.phase);
  const insights = relevantInsights(ch.insights, decision.selected.cars);
  const evidence = supportedEvidence(
    ch.simulator,
    momentEvidence({
      eventType: c.event.type,
      event: c.event as unknown as Record<string, unknown>,
      insights,
      multiClass: input.tracker.multiClass,
      positionsKnown: c.position !== null || input.tracker.roster().length > 0,
      phase,
      wet: input.wet,
      hasWeather: input.hasWeather,
      previousFlag: ch.previousFlag,
    })
  );
  // the reporter's segments are written by the classic writer (src/lib/reporter/), never here
  const roles = [...new Set(plans.map((p) => p.speaker).filter((s): s is 'lead' | 'color' => s !== 'reporter'))];
  const seed = `${ch.memory.sessionKey}|${c.seq}`;
  const offered = retrieveVocabulary(
    input.vocabulary,
    { language: input.language, spanishAccent: input.language === 'es' ? input.spanishAccent : null, roles, intensity: i10, eventType: c.event.type, phase, evidence, discipline: input.discipline, categories: momentCategories(c.event.type, insights, phase), now, seed },
    ch.memory.vocabUsed,
    settings.vocabulary
  ).map((r) => r.entry);
  const observations = earlierObservations(ch.memory, input.drivers, now);
  const topics = openTopics(ch.memory, now);
  const needs: TransitionNeed[] =
    plans.length > 1 ? ['question', 'followUp', 'disagreement', 'acknowledgment', ...(observations.length ? (['callback'] as const) : []), ...(topics.length ? (['return'] as const) : [])] : decision.replaceQueued ? ['interruption'] : ['handoff'];
  const transitions = retrieveTransitions(input.vocabulary, { language: input.language, spanishAccent: input.language === 'es' ? input.spanishAccent : null, intensity: i10, evidence, now, seed }, needs, ch.memory.vocabUsed);
  const stories = activeStories(ch.memory.storylines, settings.director.storylineMinImportance);
  const mine = storiesOf(ch.memory.storylines, input.drivers).filter((s) => !stories.includes(s));
  const recent = recentDialogue(ch.memory, 12, now);
  const engine = {
    intensityScale: '1-10',
    momentIds: [c.seq, ...decision.related.map((r) => r.seq)],
    insights: insights.map((i) => ({ id: i.id, certainty: i.certainty, fact: i.text })),
    storylines: [...mine, ...stories].slice(0, 5).map((s) => ({
      id: s.id,
      kind: s.kind,
      state: s.state,
      drivers: s.drivers,
      facts: s.facts,
      importance: s.importance,
      previouslySaid: s.previousCommentary,
      hasDevelopment: meaningfulDevelopment(s),
    })),
    earlierObservations: observations,
    openTopics: topics.map((t) => t.topic),
    recentPredictions: ch.memory.predictions.slice(-3).map((p) => p.text),
    raceSoFar: { commentaries: ch.memory.summary.segments, notable: ch.memory.summary.notable.map((n) => n.text) },
    vocabulary: offered.map((e) => ({ id: e.id, phrase: e.phrase, meaning: e.definition, certainty: e.certainty, example: e.example })),
    transitions: transitions.map((e) => ({ id: e.id, phrase: e.phrase, use: e.subcategory })),
    avoid: {
      expressions: [...ch.memory.phrases.keys()].slice(-25),
      openings: [...new Set(recent.map((l) => l.text.split(/\s+/).slice(0, 3).join(' ')))].slice(-10),
      sentencePatterns: [...new Set(ch.memory.statements.slice(-4).map((s) => s.shape))],
      overfocusedDrivers: input.drivers.filter((d) => focusRun(ch.memory, d) >= settings.repetition.maxDriverFocus - 1),
    },
    noDataFor: unavailableFacts(ch.simulator),
  };
  const request = {
    ...input.request,
    recentCommentary: recent.map((l) => `${l.speaker === 'lead' ? 'Lead' : 'Color'} (${l.secondsAgo} s ago): ${l.text}`),
    engine,
    lines: plans.map((p) => {
      const lineI = p.speaker === 'lead' ? i10 : Math.max(1, i10 - (i10 >= 7 ? 2 : 1));
      const persona = settings.personalities[p.speaker === 'reporter' ? 'color' : p.speaker];
      const seconds = secondsFor(lineI, p.maxSeconds);
      return {
        speaker: p.speaker === 'lead' ? 'Lead Announcer' : 'Color Announcer',
        job: p.job,
        intensity: lineI,
        band: bandOf(lineI),
        maxWords: Math.min(Math.floor(seconds * 2.8), Math.round(persona.averageWords * (bandOf(lineI) === 'calm' ? 1.4 : 1))),
      };
    }),
  };
  const linePlansFive = plans.map((p, i) => ({ ...p, intensity: toFive(request.lines[i].intensity), maxSeconds: secondsFor(request.lines[i].intensity, p.maxSeconds) }));
  const model = await chatModel(input.feature, 0.9, input.model);
  const agent = createAgent({
    model,
    tools: [],
    systemPrompt: intelSystemPrompt({ language: input.language, instructions: input.instructions, lead: settings.personalities.lead, color: settings.personalities.color }),
    responseFormat: intelLinesSchema,
  });
  const names = input.tracker.driverNames();
  const offeredPhrases = [...offered, ...transitions];
  const ask = async (feedback: string | null) => {
    const messages = [{ role: 'user' as const, content: JSON.stringify(request) }, ...(feedback ? [{ role: 'user' as const, content: feedback }] : [])];
    const result = await agent.invoke({ messages }, { signal: input.signal });
    return (result.structuredResponse as { lines: IntelWrittenLine[] }).lines;
  };
  const judge = async (written: IntelWrittenLine[]) => {
    const factual = await validateLines({ written, plans: linePlansFive, facts: input.facts, request: request as unknown as Record<string, unknown>, language: input.language });
    const verdicts: { speaker: string; text: string; verdict: RepetitionVerdict }[] = [];
    const accepted: string[] = [];
    for (let i = 0; i < factual.lines.length; i++) {
      const line = factual.lines[i];
      const used = offeredPhrases.filter((e) => containsPhrase(line.text, e.phrase)).map((e) => e.phrase);
      const verdict = checkRepetition({
        text: line.text,
        language: input.language,
        names,
        memory: ch.memory,
        settings: settings.repetition,
        now,
        phrasesUsed: used,
        facts: i === 0 ? decisionFacts(c, input.drivers) : [],
        sameTurn: accepted,
      });
      // critical moments must be said: only identical sentences and filler count against them
      const blocking = c.priority === 0 ? verdict.reasons.filter((r) => r.startsWith('identicalSentence') || r.startsWith('filler')) : verdict.reasons;
      verdicts.push({ speaker: line.speaker, text: line.text, verdict: { ...verdict, ok: blocking.length === 0 } });
      if (blocking.length > 0) break;
      accepted.push(line.text);
    }
    return { factual, verdicts };
  };
  let written = await ask(null);
  let judged = await judge(written);
  let regenerated = false;
  const rejected = judged.verdicts.filter((v) => !v.verdict.ok);
  const repetition = rejected.map((v) => ({ text: v.text, reasons: v.verdict.reasons }));
  if (rejected.length > 0 && settings.repetition.regenerations > 0 && !input.signal?.aborted) {
    regenerated = true;
    try {
      written = await ask(regenerationFeedback(judged.verdicts));
      judged = await judge(written);
      repetition.push(...judged.verdicts.filter((v) => !v.verdict.ok).map((v) => ({ text: v.text, reasons: v.verdict.reasons })));
    } catch (error) {
      console.warn('Broadcast Intelligence regeneration failed:', error);
    }
  }
  const okCount = judged.verdicts.findIndex((v) => !v.verdict.ok);
  const keep = okCount < 0 ? judged.factual.lines.length : okCount;
  const lines = judged.factual.lines.slice(0, keep);
  const offeredIds = new Set(offeredPhrases.map((e) => e.id));
  const storyIds = new Set(engine.storylines.map((s) => s.id));
  const momentIds = new Set(engine.momentIds);
  const meta: IntelLineMeta[] = lines.map((line, i) => {
    const w = written[i];
    const used = offeredPhrases.filter((e) => containsPhrase(line.text, e.phrase)).map((e) => e.id);
    return {
      vocabIds: [...new Set([...(w?.vocabularyUsed ?? []).filter((id) => offeredIds.has(id) && offered.some((e) => e.id === id)), ...used.filter((id) => offered.some((e) => e.id === id))])],
      transitionIds: used.filter((id) => transitions.some((e) => e.id === id)),
      storylineIds: (w?.storylineIds ?? []).filter((id) => storyIds.has(id)),
      eventIds: (w?.eventIds ?? []).filter((id) => momentIds.has(id)),
      drivers: (w?.drivers ?? []).filter((d) => names.includes(d) || d === input.listener),
      certainty: w?.confidence ?? 'fact',
      category: w?.category ?? 'commentary',
      newFacts: (w?.newFacts ?? []).slice(0, 6),
      followUp: w?.followUp ?? false,
      similarity: judged.verdicts[i]?.verdict.maxSimilarity ?? 0,
      intensity10: request.lines[i].intensity,
    };
  });
  return {
    lines,
    meta,
    dropped: judged.factual.dropped,
    repetition,
    regenerated,
    offered,
    transitions,
    insights,
    intensity10: i10,
    model: modelName(model),
    ms: Date.now() - started,
    needsFallback: lines.length === 0 && c.priority === 0,
  };
}

// Checks fixed-wording lines against the memory (no regeneration: the phrase memory gives another wording instead)
export function checkFixedLines(ch: IntelChannel, texts: string[], c: Classified, drivers: string[], language: string, names: string[], settings: BroadcastIntelSettings, now: number): RepetitionVerdict[] {
  const accepted: string[] = [];
  return texts.map((text, i) => {
    const v = checkRepetition({ text, language, names, memory: ch.memory, settings: settings.repetition, now, phrasesUsed: [], facts: i === 0 ? decisionFacts(c, drivers) : [], sameTurn: accepted });
    // fixed wordings are short and routine: only an identical sentence or a near-copy holds one back, and never a
    // critical one
    const blocking = c.priority === 0 ? [] : v.reasons.filter((r) => r.startsWith('identicalSentence') || r.startsWith('semantic'));
    accepted.push(text);
    return { ...v, ok: blocking.length === 0 };
  });
}

// Remembers a commentary once it's going out: its lines, phrases, vocabulary and facts, the storylines it touched,
// the driver it was about, an open topic when the Lead asked and nobody answered, and the flag
export function commitIntel(input: {
  ch: IntelChannel;
  decision: Decision;
  lines: AnnouncerLine[];
  meta: (IntelLineMeta | null)[];
  drivers: string[];
  notable: string | null;
  offered: VocabEntry[];
  now: number;
}): string[] {
  const { ch, decision, now } = input;
  const c = decision.selected;
  const facts = decisionFacts(c, input.drivers);
  const usedIds: string[] = [];
  const remembered = input.lines.map((line, i) => {
    const m = input.meta[i];
    const phrases = [...input.offered.filter((e) => containsPhrase(line.text, e.phrase)).map((e) => e.phrase)];
    const vocabIds = m ? [...m.vocabIds, ...m.transitionIds] : [];
    usedIds.push(...vocabIds);
    return {
      at: now,
      speaker: line.speaker,
      text: line.text,
      drivers: m?.drivers.length ? m.drivers : input.drivers,
      eventSeq: c.seq,
      eventType: c.event.type,
      storylineIds: m?.storylineIds ?? [],
      vocabIds,
      facts: [...facts.map((f) => f.key), ...(m?.newFacts ?? [])],
      category: m?.category ?? 'fixed',
      certainty: m?.certainty ?? 'fact',
      phrases,
      factValues: i === 0 ? [...facts, ...(m?.newFacts ?? []).map((f) => ({ key: `said:${f.toLowerCase()}`, value: '1' }))] : (m?.newFacts ?? []).map((f) => ({ key: `said:${f.toLowerCase()}`, value: '1' })),
    };
  });
  remember(ch.memory, remembered, input.notable);
  const touched = new Set([...input.meta.flatMap((m) => m?.storylineIds ?? []), ...storiesFor(ch, c).map((s) => s.id)]);
  for (const id of touched) {
    const s = ch.memory.storylines.stories.get(id);
    if (s) markCommented(s, input.lines.map((l) => l.text).join(' '), now);
  }
  const last = input.meta[input.meta.length - 1];
  if (input.lines.length === 1 && input.lines[0].speaker === 'lead' && last?.followUp) {
    addPending(ch.memory, { at: now, topic: input.lines[0].text, drivers: input.drivers, storylineId: last.storylineIds[0] ?? null, eventSeq: c.seq });
  }
  if (c.event.type === 'flag' && c.event.flag !== 'black') ch.previousFlag = c.event.flag;
  return usedIds;
}

export { sentenceShape };
