import type { Certainty, Evidence, VocabCategory, VocabDiscipline, VocabEntry, VocabLanguage, VocabLocale, VocabPhase, VocabRole } from '../types.ts';

// How the seed vocabulary is written (src/lib/broadcastIntel/vocabulary/*.ts): each language's files list entries by
// category as [phrase, definition, example, intent?, subcategory?] tuples, and the category's metadata (events,
// evidence, role, intensity, race phases, certainty, cooldown) comes from CATEGORY_DEFAULTS, the same for every
// language, so a category behaves alike whatever language it's said in. A tuple may override them with a sixth
// element. Pure, no I/O.

export type SeedOverrides = Partial<{
  role: VocabRole;
  evidence: Evidence[];
  eventTypes: string[];
  minIntensity: number;
  maxIntensity: number;
  phases: VocabPhase[];
  disciplines: VocabDiscipline[];
  certainty: Certainty;
  cooldownSeconds: number;
  weight: number;
  locale: VocabLocale;
}>;
export type SeedTuple = [phrase: string, definition: string, example: string, intent?: string, subcategory?: string, overrides?: SeedOverrides];
export type SeedByCategory = Partial<Record<VocabCategory, SeedTuple[]>>;

type Defaults = Required<Omit<SeedOverrides, 'weight' | 'disciplines' | 'locale'>> & { disciplines?: VocabDiscipline[] };

const OVERTAKE_EVENTS = ['overtake', 'positionGained', 'positionLost', 'leaderChange'];
const BATTLE_EVENTS = ['battle', 'storyline'];
const ANALYSIS_EVENTS = ['battle', 'storyline', 'statsUpdate', 'raceSummary', 'lapComplete'];
const INCIDENT_EVENTS = ['incident', 'fieldIncident', 'nearbyIncident', 'offTrack'];
const ALL_EVENTS = ['*'];

const d = (
  eventTypes: string[],
  evidence: Evidence[],
  role: VocabRole,
  [minIntensity, maxIntensity]: [number, number],
  phases: VocabPhase[],
  certainty: Certainty,
  cooldownSeconds = 300
): Defaults => ({ eventTypes, evidence, role, minIntensity, maxIntensity, phases, certainty, cooldownSeconds });

// Intensities are the engine's 1-10 scale (src/lib/broadcastIntel/intensity.ts)
export const CATEGORY_DEFAULTS: Record<VocabCategory, Defaults> = {
  raceStart: d(['raceStart', 'preRace'], ['start'], 'both', [5, 10], ['preRace', 'opening'], 'fact'),
  overtaking: d(OVERTAKE_EVENTS, ['positionChange'], 'both', [4, 10], ['any'], 'fact'),
  attemptedOvertake: d(BATTLE_EVENTS, ['battle', 'gap'], 'both', [5, 9], ['any'], 'interpretation'),
  defending: d([...BATTLE_EVENTS, 'positionLost'], ['battle', 'gap'], 'both', [4, 9], ['any'], 'interpretation'),
  sideBySide: d(BATTLE_EVENTS, ['battle', 'gap', 'alongside'], 'lead', [6, 10], ['any'], 'calculated'),
  developingBattle: d(BATTLE_EVENTS, ['battle', 'gapTrend'], 'both', [3, 8], ['any'], 'calculated'),
  braking: d(ANALYSIS_EVENTS, ['gapTrend'], 'color', [2, 7], ['any'], 'interpretation'),
  trailBraking: d(ANALYSIS_EVENTS, ['gapTrend'], 'color', [1, 6], ['any'], 'interpretation'),
  cornerEntry: d(ANALYSIS_EVENTS, ['gapTrend'], 'color', [2, 7], ['any'], 'interpretation'),
  midCorner: d(ANALYSIS_EVENTS, ['gapTrend'], 'color', [1, 6], ['any'], 'interpretation'),
  cornerExit: d(ANALYSIS_EVENTS, ['gapTrend'], 'color', [2, 7], ['any'], 'interpretation'),
  traction: d(ANALYSIS_EVENTS, ['gapTrend'], 'color', [1, 6], ['any'], 'interpretation'),
  acceleration: d(ANALYSIS_EVENTS, ['gapTrend'], 'color', [2, 7], ['any'], 'interpretation'),
  straightLineSpeed: d(ANALYSIS_EVENTS, ['gapTrend'], 'both', [2, 7], ['any'], 'interpretation'),
  slipstream: d(ANALYSIS_EVENTS, ['battle', 'gapTrend'], 'both', [3, 8], ['any'], 'interpretation'),
  aerodynamics: d(ANALYSIS_EVENTS, ['gapTrend'], 'color', [1, 6], ['any'], 'interpretation'),
  mechanicalGrip: d(ANALYSIS_EVENTS, ['lapTrend'], 'color', [1, 5], ['any'], 'interpretation'),
  tireManagement: d(ANALYSIS_EVENTS, ['lapTrend'], 'color', [1, 5], ['middle', 'finalQuarter', 'finalLaps'], 'interpretation'),
  tireDegradation: d(ANALYSIS_EVENTS, ['lapTrend'], 'color', [1, 6], ['middle', 'finalQuarter', 'finalLaps'], 'interpretation'),
  fuelManagement: d(ANALYSIS_EVENTS, ['fuel'], 'color', [1, 5], ['middle', 'finalQuarter', 'finalLaps'], 'interpretation'),
  strategy: d(['pitStop', 'pitEntry', 'pitExit', 'raceSummary', 'statsUpdate', 'storyline'], ['pit'], 'color', [1, 6], ['middle', 'finalQuarter', 'finalLaps'], 'calculated'),
  pitStops: d(['pitStop', 'pitEntry', 'pitExit'], ['pit'], 'both', [2, 7], ['any'], 'fact'),
  undercutOvercut: d(['pitStop', 'pitEntry', 'pitExit', 'storyline'], ['pit', 'gap'], 'color', [2, 6], ['middle', 'finalQuarter'], 'prediction'),
  traffic: d(['battle', 'storyline', 'leaderChange'], ['gap', 'multiclass'], 'both', [2, 7], ['any'], 'interpretation'),
  multiclass: d(['overtake', 'battle', 'storyline', 'raceSummary'], ['multiclass'], 'both', [2, 7], ['any'], 'fact'),
  consistency: d(['statsUpdate', 'raceSummary', 'lapComplete', 'storyline'], ['consistency'], 'color', [1, 5], ['any'], 'calculated'),
  mistakes: d(INCIDENT_EVENTS, ['offTrack'], 'both', [4, 8], ['any'], 'fact'),
  trackLimits: d(['offTrack', 'fieldIncident', 'nearbyIncident'], ['offTrack'], 'both', [3, 6], ['any'], 'fact'),
  incidents: d(INCIDENT_EVENTS, ['incident'], 'both', [5, 9], ['any'], 'fact'),
  spins: d(['fieldIncident', 'nearbyIncident'], ['incident'], 'both', [5, 9], ['any'], 'interpretation'),
  recoveries: d(['storyline', 'positionGained', 'overtake'], ['storyline'], 'both', [3, 7], ['any'], 'calculated'),
  yellowFlags: d(['flag'], ['caution'], 'lead', [4, 8], ['any'], 'fact'),
  safetyCar: d(['flag'], ['caution'], 'lead', [4, 8], ['any'], 'fact'),
  restarts: d(['flag'], ['restart'], 'lead', [6, 10], ['any'], 'fact'),
  weatherChange: d(['weatherUpdate'], ['weather'], 'both', [1, 6], ['any'], 'fact'),
  wetDriving: d(['weatherUpdate', 'battle', 'storyline', 'offTrack', 'fieldIncident'], ['wet'], 'color', [2, 7], ['any'], 'interpretation'),
  trackEvolution: d(['statsUpdate', 'raceSummary', 'lapComplete', 'sessionFastestLap'], ['lapTrend'], 'color', [1, 5], ['any'], 'interpretation'),
  qualifying: d(['lapComplete', 'sessionFastestLap', 'statsUpdate'], ['qualifying'], 'both', [2, 8], ['qualifying'], 'fact'),
  fastestLap: d(['sessionFastestLap', 'lapComplete'], ['fastestLap'], 'both', [3, 7], ['any'], 'fact'),
  personalBest: d(['lapComplete'], ['lapTime'], 'both', [2, 6], ['any'], 'fact'),
  leader: d(['leaderChange', 'battle', 'storyline', 'raceSummary'], ['leader'], 'both', [3, 9], ['any'], 'fact'),
  midfield: d(['battle', 'overtake', 'raceSummary', 'storyline'], ['position'], 'both', [2, 7], ['any'], 'fact'),
  positionChange: d(['positionGained', 'positionLost', 'overtake'], ['positionChange'], 'both', [3, 8], ['any'], 'fact'),
  comeback: d(['storyline', 'positionGained', 'overtake'], ['storyline'], 'both', [3, 8], ['middle', 'finalQuarter', 'finalLaps'], 'calculated'),
  finalLaps: d(['finalLap', 'battle', 'overtake', 'leaderChange'], ['finalLap'], 'both', [6, 10], ['finalQuarter', 'finalLaps'], 'fact'),
  finish: d(['raceWon', 'driverFinished'], ['finish'], 'both', [6, 10], ['finalLaps', 'finished'], 'fact'),
  postRace: d(['raceWon', 'driverFinished', 'raceSummary'], ['finish'], 'color', [1, 6], ['finished'], 'calculated'),
  technical: d(ANALYSIS_EVENTS, ['lapTrend'], 'color', [1, 5], ['any'], 'interpretation'),
  racecraft: d(BATTLE_EVENTS, ['battle'], 'color', [2, 7], ['any'], 'interpretation'),
  championship: d(['raceSummary'], ['championship'], 'color', [1, 6], ['any'], 'calculated'),
  transitions: d(ALL_EVENTS, ['none'], 'both', [1, 10], ['any'], 'fact', 600),
};

const LOCALE_OF: Record<VocabLanguage, VocabLocale> = { en: 'en', pt: 'pt-BR', es: 'es', de: 'de-DE', fr: 'fr-FR', it: 'it-IT' };

export const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'entry';

// Every entry of a language's seed files, with ids `<language>.<category>.<slug>` (a repeat slug gets -2, -3, ...)
export function buildEntries(language: VocabLanguage, sources: SeedByCategory[], locale: VocabLocale = LOCALE_OF[language]): VocabEntry[] {
  const out: VocabEntry[] = [];
  const ids = new Set<string>();
  for (const source of sources) {
    for (const [category, tuples] of Object.entries(source) as [VocabCategory, SeedTuple[]][]) {
      const def = CATEGORY_DEFAULTS[category];
      for (const [phrase, definition, example, intent, subcategory, o = {}] of tuples) {
        const tupleLocale = o.locale ?? locale;
        let id = `${language}.${category}.${slug(phrase)}`;
        for (let n = 2; ids.has(id); n++) id = `${language}.${category}.${slug(phrase)}-${n}`;
        ids.add(id);
        out.push({
          id,
          language,
          locale: tupleLocale,
          category,
          subcategory: subcategory ?? 'general',
          phrase,
          definition,
          example,
          intent: intent ?? category,
          eventTypes: o.eventTypes ?? def.eventTypes,
          evidence: o.evidence ?? def.evidence,
          disciplines: o.disciplines ?? def.disciplines ?? ['all'],
          role: o.role ?? def.role,
          minIntensity: o.minIntensity ?? def.minIntensity,
          maxIntensity: o.maxIntensity ?? def.maxIntensity,
          phases: o.phases ?? def.phases,
          certainty: o.certainty ?? def.certainty,
          cooldownSeconds: o.cooldownSeconds ?? def.cooldownSeconds,
          weight: o.weight ?? 1,
          enabled: true,
          source: 'seed',
          usageCount: 0,
          lastUsedAt: null,
        });
      }
    }
  }
  return out;
}
