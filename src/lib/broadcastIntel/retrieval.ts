import type { Insight } from './intelligence.ts';
import type { Evidence, VocabCategory, VocabEntry, VocabLanguage, VocabPhase, VocabRole } from './types.ts';

// Contextual vocabulary retrieval (docs/broadcast-intelligence.md): picks the 10-25 entries of the library that fit
// this moment, by metadata first (language and accent, the event, the evidence the moment and the simulator have,
// the role, the intensity, the race phase, the discipline), then scores what's left to prefer the relevant, the
// unused and the rarely used, with a seeded jitter so two broadcasts of one race don't get the same list. Never the
// whole library: the announcers get a short, relevant palette and are told to use it naturally, not all of it.
// No embeddings: the metadata already narrows it to a few dozen, and a model call per request would add latency for
// no measured gain (docs, Retrieval). Pure.

export type RetrievalQuery = {
  language: VocabLanguage;
  // The listener's Spanish accent: es-ES entries only for Spain, es-419 only for Latin America
  spanishAccent: 'latinAmerica' | 'spain' | null;
  roles: ('lead' | 'color')[];
  intensity: number; // 1-10
  eventType: string;
  phase: VocabPhase;
  evidence: Set<Evidence>;
  // The car's discipline from Car Data, when known
  discipline: string | null;
  // Categories the moment is about (from its event and insights), scored up
  categories: VocabCategory[];
  now: number;
  seed: string;
};

export type RetrievalOptions = { min: number; max: number; maxInterpretive: number; perCategory?: number };

export type Retrieved = { entry: VocabEntry; score: number; reason: string };

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10_000) / 10_000;
};

const localeOk = (e: VocabEntry, accent: RetrievalQuery['spanishAccent']) =>
  e.locale === 'es-ES' ? accent === 'spain' : e.locale === 'es-419' ? accent !== 'spain' : true;

const roleOk = (role: VocabRole, roles: RetrievalQuery['roles']) => role === 'both' || roles.includes(role);

const phaseOk = (phases: VocabPhase[], phase: VocabPhase) => phases.includes('any') || phases.includes(phase);

const disciplineOk = (e: VocabEntry, discipline: string | null) => e.disciplines.includes('all') || (discipline !== null && (e.disciplines as string[]).includes(discipline));

// recentlyUsed: this broadcast's own use of each entry (its cooldown); the library's usageCount is everyone's
export function retrieveVocabulary(entries: VocabEntry[], q: RetrievalQuery, recentlyUsed: Map<string, number>, opts: RetrievalOptions): Retrieved[] {
  const perCategory = opts.perCategory ?? 4;
  const candidates: Retrieved[] = [];
  for (const e of entries) {
    if (!e.enabled || e.language !== q.language || e.category === 'transitions') continue;
    if (!localeOk(e, q.spanishAccent) || !roleOk(e.role, q.roles) || !phaseOk(e.phases, q.phase) || !disciplineOk(e, q.discipline)) continue;
    if (q.intensity < e.minIntensity || q.intensity > e.maxIntensity) continue;
    if (!e.evidence.every((ev) => q.evidence.has(ev))) continue;
    const eventMatch = e.eventTypes.includes('*') || e.eventTypes.includes(q.eventType);
    const categoryMatch = q.categories.includes(e.category);
    if (!eventMatch && !categoryMatch) continue;
    const last = recentlyUsed.get(e.id);
    if (last !== undefined && q.now - last < e.cooldownSeconds * 1000) continue;
    const score =
      (eventMatch ? 3 : 0) +
      (categoryMatch ? 2.5 : 0) +
      (e.certainty === 'fact' || e.certainty === 'calculated' ? 0.5 : 0) +
      (last === undefined ? 1 : 0) -
      Math.log1p(e.usageCount) * 0.25 +
      Math.log(Math.max(0.1, e.weight)) +
      hash(`${q.seed}|${e.id}`) * 1.2;
    candidates.push({ entry: e, score, reason: [eventMatch && 'event', categoryMatch && 'category', last === undefined && 'unused'].filter(Boolean).join('+') });
  }
  candidates.sort((a, b) => b.score - a.score);
  const out: Retrieved[] = [];
  const byCategory = new Map<string, number>();
  let interpretive = 0;
  for (const c of candidates) {
    if (out.length >= opts.max) break;
    const n = byCategory.get(c.entry.category) ?? 0;
    if (n >= perCategory) continue;
    if (c.entry.certainty === 'interpretation' && interpretive >= opts.maxInterpretive) continue;
    out.push(c);
    byCategory.set(c.entry.category, n + 1);
    if (c.entry.certainty === 'interpretation') interpretive++;
  }
  // Below the minimum, the per-category cap gives way (never the evidence, cooldown or interpretation rules)
  if (out.length < opts.min) {
    for (const c of candidates) {
      if (out.length >= opts.min) break;
      if (out.includes(c) || (c.entry.certainty === 'interpretation' && interpretive >= opts.maxInterpretive)) continue;
      out.push(c);
      if (c.entry.certainty === 'interpretation') interpretive++;
    }
  }
  return out;
}

export type TransitionNeed = 'question' | 'followUp' | 'disagreement' | 'callback' | 'return' | 'interruption' | 'handoff' | 'acknowledgment';

// A few conversational transitions for this exchange, outside their cooldown
export function retrieveTransitions(entries: VocabEntry[], q: Pick<RetrievalQuery, 'language' | 'spanishAccent' | 'intensity' | 'evidence' | 'now' | 'seed'>, needs: TransitionNeed[], recentlyUsed: Map<string, number>, max = 4): VocabEntry[] {
  return entries
    .filter(
      (e) =>
        e.enabled &&
        e.category === 'transitions' &&
        e.language === q.language &&
        localeOk(e, q.spanishAccent) &&
        (needs.length === 0 || needs.includes(e.subcategory as TransitionNeed)) &&
        q.intensity >= e.minIntensity &&
        q.intensity <= e.maxIntensity &&
        e.evidence.every((ev) => q.evidence.has(ev)) &&
        !(recentlyUsed.has(e.id) && q.now - recentlyUsed.get(e.id)! < e.cooldownSeconds * 1000)
    )
    .sort((a, b) => hash(`${q.seed}|${a.id}`) - hash(`${q.seed}|${b.id}`))
    .slice(0, max);
}

// The evidence a moment has: what its event shows, the insights about its cars, and the session
export function momentEvidence(input: {
  eventType: string;
  event: Record<string, unknown>;
  insights: Insight[];
  multiClass: boolean;
  positionsKnown: boolean;
  phase: VocabPhase;
  wet: boolean;
  hasWeather: boolean;
  previousFlag: string | null;
}): Set<Evidence> {
  const e = new Set<Evidence>(['none']);
  const add = (...xs: Evidence[]) => xs.forEach((x) => e.add(x));
  if (input.positionsKnown) add('position');
  if (input.multiClass) add('multiclass');
  if (input.hasWeather) add('weather');
  if (input.wet) add('wet');
  if (input.phase === 'qualifying') add('qualifying');
  if (input.phase === 'practice') add('practice');
  const ev = input.event;
  switch (input.eventType) {
    case 'overtake':
    case 'positionGained':
    case 'positionLost':
      add('positionChange', 'position');
      if (ev.finalLap) add('finalLap');
      break;
    case 'leaderChange':
      add('leader', 'positionChange', 'position');
      break;
    case 'battle':
      add('battle', 'gap');
      if (ev.closingPerLap !== null && ev.closingPerLap !== undefined) add('gapTrend');
      if (typeof ev.gap === 'number' && ev.gap <= 0.1) add('alongside');
      if (ev.position === 1) add('leader');
      break;
    case 'pitStop':
    case 'pitEntry':
    case 'pitExit':
      add('pit');
      if (typeof ev.seconds === 'number') add('pitTime');
      break;
    case 'offTrack':
      add('offTrack');
      break;
    case 'incident':
      add('incident', 'offTrack');
      break;
    case 'fieldIncident':
    case 'nearbyIncident':
      add('incident');
      if (ev.kind === 'offTrack') add('offTrack');
      break;
    case 'flag': {
      add('flag');
      const flag = String(ev.flag ?? '').toLowerCase();
      if (flag.includes('yellow') || flag.includes('caution')) add('caution');
      if (flag === 'green' && input.previousFlag && /yellow|caution/.test(input.previousFlag)) add('restart');
      break;
    }
    case 'weatherUpdate':
      add('weather');
      if (ev.wet) add('wet');
      break;
    case 'lapComplete':
      add('lapTime');
      break;
    case 'sessionFastestLap':
      add('fastestLap', 'lapTime');
      break;
    case 'preRace':
    case 'raceStart':
      add('start');
      break;
    case 'finalLap':
      add('finalLap', 'leader');
      break;
    case 'raceWon':
    case 'driverFinished':
      add('finish');
      if (typeof ev.margin === 'number') add('gap');
      break;
    case 'storyline': {
      add('storyline');
      const kind = (ev.storyline as { kind?: string } | undefined)?.kind;
      if (kind === 'longBattle') add('battle');
      if (kind === 'leaderPressure') add('leader', 'battle', 'gap', 'gapTrend');
      break;
    }
    case 'statsUpdate':
    case 'raceSummary':
      add('lapTime');
      break;
  }
  for (const i of input.insights) add(...i.evidence);
  return e;
}

// The categories a moment is about, from its event and insights
export function momentCategories(eventType: string, insights: Insight[], phase: VocabPhase): VocabCategory[] {
  const byEvent: Record<string, VocabCategory[]> = {
    preRace: ['raceStart'],
    raceStart: ['raceStart'],
    overtake: ['overtaking', 'positionChange', 'racecraft'],
    positionGained: ['overtaking', 'positionChange'],
    positionLost: ['positionChange', 'defending'],
    leaderChange: ['leader', 'overtaking'],
    battle: ['developingBattle', 'attemptedOvertake', 'defending', 'racecraft'],
    pitStop: ['pitStops', 'strategy', 'undercutOvercut'],
    pitEntry: ['pitStops', 'strategy'],
    pitExit: ['pitStops', 'strategy'],
    offTrack: ['mistakes', 'trackLimits'],
    incident: ['incidents', 'mistakes'],
    fieldIncident: ['incidents', 'spins'],
    nearbyIncident: ['incidents', 'spins'],
    flag: ['yellowFlags', 'safetyCar', 'restarts'],
    weatherUpdate: ['weatherChange', 'wetDriving', 'trackEvolution'],
    lapComplete: ['personalBest', 'consistency'],
    sessionFastestLap: ['fastestLap'],
    finalLap: ['finalLaps'],
    raceWon: ['finish', 'postRace'],
    driverFinished: ['finish', 'postRace'],
    storyline: ['comeback', 'recoveries', 'developingBattle', 'leader'],
    statsUpdate: ['consistency', 'technical', 'tireManagement'],
    raceSummary: ['midfield', 'leader', 'strategy'],
  };
  const byInsight: Record<Insight['kind'], VocabCategory[]> = {
    closingFast: ['developingBattle', 'braking', 'cornerExit', 'slipstream'],
    pullingAway: ['developingBattle', 'traction', 'mechanicalGrip'],
    alongside: ['sideBySide'],
    train: ['midfield', 'developingBattle'],
    paceImproving: ['personalBest', 'trackEvolution'],
    paceFading: ['tireDegradation', 'tireManagement'],
    metronomic: ['consistency'],
    inconsistent: ['consistency', 'mistakes'],
    progression: ['comeback', 'positionChange'],
    fastestInClass: ['fastestLap', 'technical'],
    offsetStrategy: ['strategy', 'undercutOvercut'],
  };
  const cats = new Set<VocabCategory>(byEvent[eventType] ?? []);
  for (const i of insights) for (const c of byInsight[i.kind]) cats.add(c);
  if (phase === 'finalLaps' || phase === 'finalQuarter') cats.add('finalLaps');
  if (phase === 'qualifying') cats.add('qualifying');
  return [...cats];
}
