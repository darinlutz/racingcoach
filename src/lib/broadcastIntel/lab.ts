import { createAgent } from 'langchain';
import { z } from 'zod';
import { announcedNames, buildRequest } from '@/lib/announcerCommentary';
import type { AiModel } from '@/lib/aiModelList';
import { chatModel } from '@/lib/aiModels';
import {
  commitAiCall,
  commitDecision,
  direct,
  newDirectorState,
  planCommentary,
  type Decision,
  type DirectorContext,
  type DirectorState,
  type Speaker,
} from '@/lib/broadcastDirector';
import { newPhraseMemory, phraseLines, type PhraseMemory } from '@/lib/broadcastPhrases';
import { DEFAULT_BROADCAST_SETTINGS, type BroadcastSettings } from '@/lib/broadcastSettings';
import { deliveryText, estimatedSeconds } from '@/lib/broadcastValidation';
import { spokenCarName } from '@/lib/carBrands';
import { ELEVENLABS_COACH_VOICE, synthesizeSpeech } from '@/lib/coachVoice';
import { getDictionary } from '@/lib/i18n/server';
import type { Language } from '@/lib/i18n/languages';
import type { NumberedRaceEvent, RaceEventContext } from '@/lib/liveRacing';
import { ANNOUNCER_ROLES, describeEvent, linePlans, raceAnnouncerLines, type AnnouncerLine } from '@/lib/raceAnnouncer';
import { siteAiCall } from '@/lib/rateLimits';
import { checkFixedLines, commitIntel, decisionDrivers, directorOverrides, gateDecision, newIntelChannel, refreshIntel, writeIntelLines, type IntelChannel, type IntelLineMeta } from './engine';
import { evaluateTranscript, JUDGED_DIMENSIONS, type EvaluatedLine, type QualityMetrics } from './evaluation';
import { parseIntelSettings, type BroadcastIntelSettings } from './settings';
import { buildScenario, playScenarioAsync, type Scenario } from './simulation';
import { getIntelSettings, loadVocabulary, saveQualityRun } from './store';

// Admin > Broadcast Intelligence > Broadcast Testing Lab (docs/broadcast-intelligence.md): plays a simulated scenario
// through the existing Race Broadcast and the Broadcast Intelligence Engine side by side, with the Admin's language,
// model and intensity cap, so they can be compared without a live race; scores both (src/lib/broadcastIntel/
// evaluation.ts), optionally has a model judge them and voices a few lines. The model calls are the site's own
// (siteAiCall('broadcastLab')), logged in AiUsage; each engine makes at most maxAiCalls of them per run.

export type LabInput = {
  scenario: Scenario;
  language: Language;
  spanishAccent: 'latinAmerica' | 'spain';
  model?: AiModel;
  maxIntensity: 1 | 2 | 3 | 4 | 5;
  speakers: Speaker[];
  maxAiCalls: number;
  audio: boolean;
  judge: boolean;
  // Unsaved settings to try, else the saved ones
  settings?: unknown;
};

export type LabLine = { at: number; engine: 'legacy' | 'intel'; speaker: 'lead' | 'color' | 'reporter'; text: string; route: 'ai' | 'fixed'; eventType: string; intensity: number; audio?: string | null; meta?: IntelLineMeta | null };

export type LabEngineResult = {
  lines: LabLine[];
  suppressed: { at: number; eventType: string; reason: string }[];
  metrics: QualityMetrics;
  judged: Record<string, number> | null;
  aiCalls: number;
};

export type LabResult = { scenario: Scenario; language: Language; model: string | null; legacy: LabEngineResult; intel: LabEngineResult; events: number };

const CHUNK_MS = 2000;

type Pipe = {
  engine: 'legacy' | 'intel';
  director: DirectorState;
  phrases: PhraseMemory;
  recent: { speaker: 'lead' | 'color' | 'reporter'; text: string }[];
  intel: IntelChannel | null;
  lines: LabLine[];
  evaluated: EvaluatedLine[];
  suppressed: LabEngineResult['suppressed'];
  aiCalls: number;
};

export async function runLab(input: LabInput): Promise<LabResult> {
  const settings: BroadcastIntelSettings = input.settings !== undefined ? parseIntelSettings(input.settings) : await getIntelSettings();
  const vocabulary = await loadVocabulary();
  const run = buildScenario(input.scenario);
  const sessionKey = `lab:${input.scenario}:${Date.now()}`;
  const broadcast: BroadcastSettings = { ...DEFAULT_BROADCAST_SETTINGS, maxIntensity: input.maxIntensity };
  const pipes: Pipe[] = (['legacy', 'intel'] as const).map((engine) => ({
    engine,
    director: newDirectorState(sessionKey),
    phrases: newPhraseMemory(),
    recent: [],
    intel: engine === 'intel' ? newIntelChannel(sessionKey, settings, 'iracing') : null,
    lines: [],
    evaluated: [],
    suppressed: [],
    aiCalls: 0,
  }));
  const dictionary = getDictionary(input.language).broadcastPhrases;
  const tracker = run.sim.tracker;
  return siteAiCall('broadcastLab', async () => {
    // both engines decide on each chunk's events as the race runs, the tracker holding the race as it then stood
    await playScenarioAsync(run, CHUNK_MS, async (events, now) => {
      if (events.length === 0) return;
      for (const pipe of pipes) await decide(pipe, events, now);
    });
    const names = tracker.driverNames();
    const phrases = vocabulary.filter((e) => e.language === input.language).map((e) => e.phrase);
    const results = await Promise.all(
      pipes.map(async (pipe) => {
        const metrics = evaluateTranscript(pipe.evaluated, names, phrases, input.language);
        const judged = input.judge && pipe.lines.length > 0 ? await judgeTranscript(pipe.lines, input.language, input.model).catch(() => null) : null;
        if (input.audio) {
          for (const line of pipe.lines.slice(0, 4)) {
            line.audio = await synthesizeSpeech(line.text, ELEVENLABS_COACH_VOICE, input.language, input.spanishAccent, ANNOUNCER_ROLES[line.speaker], 'mp3', Math.min(5, Math.ceil(line.intensity / 2)))
              .then((b) => b.toString('base64'))
              .catch(() => null);
          }
        }
        await saveQualityRun({ scenario: input.scenario, language: input.language, model: input.model ?? null, engine: pipe.engine, metrics: { ...metrics, judged }, lines: pipe.lines.map((l) => ({ ...l, audio: undefined })) }).catch((e) =>
          console.error('Failed to save a Broadcast Testing Lab run:', e)
        );
        return { lines: pipe.lines, suppressed: pipe.suppressed, metrics, judged, aiCalls: pipe.aiCalls } satisfies LabEngineResult;
      })
    );
    return { scenario: input.scenario, language: input.language, model: input.model ?? null, legacy: results[0], intel: results[1], events: run.sim.events.length };
  });

  async function decide(pipe: Pipe, events: NumberedRaceEvent[], now: number) {
    const ctx: DirectorContext = {
      isRace: true,
      phase: tracker.phase(),
      raceProgress: tracker.raceProgress(),
      userIdx: run.listenerIdx,
      userPosition: tracker.carStats(run.listenerIdx)?.position ?? null,
      storylines: tracker.storylines(),
    };
    const listener = run.sim.car(run.listenerIdx).name;
    if (pipe.intel) {
      refreshIntel(pipe.intel, tracker, [listener], now);
      ctx.overrides = directorOverrides(settings);
    }
    const { decision } = direct({ events, now, settings: broadcast, speakers: input.speakers, ctx, state: pipe.director });
    if (!decision) return;
    const drivers = pipe.intel ? decisionDrivers(decision, tracker, listener) : [];
    if (pipe.intel) {
      const gate = gateDecision(pipe.intel, decision, drivers, settings, now);
      if (!gate.ok) {
        pipe.suppressed.push({ at: now, eventType: decision.selected.event.type, reason: gate.reason });
        return;
      }
    }
    const context = labContext(run.sim.car(run.listenerIdx), tracker.roster(), ctx.userPosition);
    const names = announcedNames(context, tracker, broadcast, dictionary.carNumber);
    let plan = planCommentary(decision, pipe.director, broadcast.mode, now);
    if (plan === 'ai' && pipe.aiCalls >= input.maxAiCalls) plan = 'fixed';
    let written: AnnouncerLine[] = [];
    let meta: (IntelLineMeta | null)[] = [];
    let route: 'ai' | 'fixed' = 'fixed';
    let offered: Parameters<typeof commitIntel>[0]['offered'] = [];
    const phrase = () =>
      phraseLines(
        decision.selected,
        decision.format,
        { driver: names.driver, name: names.name, carOf: (n) => (context.carsByDriver[n] ? spokenCarName(context.carsByDriver[n]) : null), multiClass: tracker.multiClass, decimal: input.language === 'en' ? '.' : ',' },
        dictionary,
        pipe.phrases
      );
    const fixedLines = (p: NonNullable<ReturnType<typeof phrase>>) =>
      p.map((l) => {
        const intensity = l.speaker === 'lead' ? decision.intensity : decision.colorIntensity;
        const text = deliveryText(l.text, intensity);
        return { speaker: l.speaker, text, spoken: text, intensity, claims: [] };
      });
    if (plan === 'fixed') {
      let p = phrase();
      if (p && pipe.intel && checkFixedLines(pipe.intel, p.map((l) => l.text), decision.selected, drivers, input.language, tracker.driverNames(), settings, now).some((v) => !v.ok)) {
        p = phrase();
        if (p && checkFixedLines(pipe.intel, p.map((l) => l.text), decision.selected, drivers, input.language, tracker.driverNames(), settings, now).some((v) => !v.ok)) p = null;
      }
      if (!p) {
        pipe.suppressed.push({ at: now, eventType: decision.selected.event.type, reason: 'repetition' });
        return;
      }
      written = fixedLines(p);
      meta = written.map(() => null);
    } else if (plan === 'ai') {
      route = 'ai';
      const built = buildRequest(decision, context, tracker, broadcast, { director: pipe.director, recent: pipe.recent }, '', 'metric', null);
      const plans = linePlans(decision);
      pipe.aiCalls++;
      try {
        if (pipe.intel) {
          const r = await writeIntelLines({
            ch: pipe.intel,
            decision,
            plans,
            request: built.request,
            facts: built.facts,
            tracker,
            listener,
            drivers,
            settings,
            vocabulary,
            language: input.language,
            spanishAccent: input.spanishAccent,
            instructions: '',
            maxIntensityFive: input.maxIntensity,
            phase: ctx.phase,
            wet: run.sim.weather?.wet ?? false,
            hasWeather: run.sim.weather !== null,
            discipline: 'Sports Car',
            feature: 'raceAnnouncer',
            model: input.model,
            now,
          });
          written = r.lines;
          meta = r.meta;
          offered = [...r.offered, ...r.transitions];
          if (r.needsFallback) {
            const p = phrase();
            written = p ? fixedLines(p) : [];
            meta = written.map(() => null);
            route = 'fixed';
          }
          for (const x of r.repetition) pipe.suppressed.push({ at: now, eventType: decision.selected.event.type, reason: `line: ${x.reasons.join(', ')}` });
        } else {
          const r = await raceAnnouncerLines({ request: built.request, plans, facts: built.facts, instructions: '', language: input.language, feature: 'raceAnnouncer', model: input.model });
          written = r.lines;
          meta = written.map(() => null);
        }
      } catch (error) {
        console.warn(`Broadcast Testing Lab (${pipe.engine}) model call failed:`, error);
        written = [];
      }
      commitAiCall(pipe.director, now);
      if (written.length === 0) {
        pipe.suppressed.push({ at: now, eventType: decision.selected.event.type, reason: 'noLines' });
        return;
      }
    } else return;
    const audioMs = written.reduce((s, l) => s + estimatedSeconds(l.text) * 1000, 0);
    commitDecision(pipe.director, decision, now, audioMs + 400 * written.length, decision.format, run.listenerIdx);
    pipe.recent = [...pipe.recent, ...written.map((l) => ({ speaker: l.speaker, text: l.text }))].slice(-12);
    if (pipe.intel) commitIntel({ ch: pipe.intel, decision, lines: written, meta, drivers, notable: decision.selected.priority <= 1 ? describeEvent(decision.selected.event, listener, (n) => n, {}) : null, offered, now });
    const mentioned = (text: string) => tracker.driverNames().filter((n) => text.includes(n) || text.includes(n.split(' ').slice(-1)[0]));
    written.forEach((l, i) => {
      pipe.lines.push({ at: now, engine: pipe.engine, speaker: l.speaker, text: l.text, route, eventType: decision.selected.event.type, intensity: meta[i]?.intensity10 ?? l.intensity * 2, meta: meta[i] });
      pipe.evaluated.push({
        at: now,
        speaker: l.speaker,
        text: l.text,
        eventType: decision.selected.event.type,
        drivers: mentioned(l.text),
        facts: factKeys(decision, l.text),
        intensity: meta[i]?.intensity10 ?? l.intensity * 2,
        expectedIntensity: decision.intensity * 2,
      });
    });
  }
}

// What a line tells, as keys for the evaluation: the event and the numbers in it
function factKeys(decision: Decision, text: string): string[] {
  const numbers = text.match(/\d+(?:[.,]\d+)?/g) ?? [];
  return [`${decision.selected.event.type}:${decision.selected.cars.join(',')}`, ...numbers.map((n) => `${decision.selected.event.type}:${n}`)];
}

function labContext(car: { name: string }, roster: { driver: string; car: string | null }[], position: number | null): RaceEventContext {
  return {
    driver: car.name,
    track: 'Circuit de Simulation',
    car: roster.find((r) => r.driver === car.name)?.car ?? 'Porsche 911 GT3 R (992)',
    sessionType: 'Race',
    sessionName: 'RACE',
    lap: null,
    lapsTotal: 20,
    lapsRemain: null,
    timeRemain: null,
    position,
    carsInSession: roster.length,
    lastLapTime: null,
    bestLapTime: null,
    incidents: 0,
    leaders: [],
    carsByDriver: Object.fromEntries(roster.filter((r) => r.car).map((r) => [r.driver, r.car!])),
    weather: null,
    weatherTrend: null,
    tire: null,
    simulator: 'iracing',
  };
}

const judgeSchema = z.object({ scores: z.object(Object.fromEntries(JUDGED_DIMENSIONS.map((d) => [d, z.number().int().min(1).max(5)])) as Record<(typeof JUDGED_DIMENSIONS)[number], z.ZodNumber>) });

// A model's 1-5 scores for what can't be counted
async function judgeTranscript(lines: LabLine[], language: Language, model?: AiModel): Promise<Record<string, number>> {
  const agent = createAgent({
    model: await chatModel('raceAnnouncerRoutine', 0, model),
    tools: [],
    systemPrompt:
      'You are a senior motorsport television producer grading a two-person commentary transcript (Lead play-by-play, Color analyst) from a simulated race. ' +
      `It should be in ${language}. Score 1 (poor) to 5 (broadcast quality) for: motorsportAuthenticity (real broadcast terminology and idiom), technicalInsight (explains why), ` +
      'narrativeContinuity (connects moments into stories), personalityConsistency (the two roles stay distinct), conversationalNaturalness (natural handoffs, no filler), ' +
      'appropriateIntensity (excitement fits the moment), languageQuality (fluent, natural in that language and dialect). Judge only the transcript.',
    responseFormat: judgeSchema,
  });
  const transcript = lines.map((l) => `[${l.eventType}, intensity ${l.intensity}] ${l.speaker === 'lead' ? 'Lead' : 'Color'}: ${l.text}`).join('\n');
  const result = await agent.invoke({ messages: [{ role: 'user', content: transcript.slice(0, 20_000) }] });
  return (result.structuredResponse as z.infer<typeof judgeSchema>).scores;
}
