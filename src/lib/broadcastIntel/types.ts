// The Broadcast Intelligence Engine's shared vocabulary (docs/broadcast-intelligence.md): what a vocabulary entry is,
// and the closed lists its metadata is checked against. Pure, no imports, so node --test runs it directly.

export const VOCAB_LANGUAGES = ['en', 'pt', 'es', 'de', 'fr', 'it'] as const;
export type VocabLanguage = (typeof VOCAB_LANGUAGES)[number];

// A locale narrows a language: es-ES only for the Spain accent, es-419 only for Latin America; the plain language
// (e.g. 'es') is for both
export const VOCAB_LOCALES = ['en', 'pt-BR', 'es', 'es-ES', 'es-419', 'de-DE', 'fr-FR', 'it-IT'] as const;
export type VocabLocale = (typeof VOCAB_LOCALES)[number];

export const VOCAB_CATEGORIES = [
  'raceStart', 'overtaking', 'attemptedOvertake', 'defending', 'sideBySide', 'developingBattle', 'braking', 'trailBraking',
  'cornerEntry', 'midCorner', 'cornerExit', 'traction', 'acceleration', 'straightLineSpeed', 'slipstream', 'aerodynamics',
  'mechanicalGrip', 'tireManagement', 'tireDegradation', 'fuelManagement', 'strategy', 'pitStops', 'undercutOvercut',
  'traffic', 'multiclass', 'consistency', 'mistakes', 'trackLimits', 'incidents', 'spins', 'recoveries', 'yellowFlags',
  'safetyCar', 'restarts', 'weatherChange', 'wetDriving', 'trackEvolution', 'qualifying', 'fastestLap', 'personalBest',
  'leader', 'midfield', 'positionChange', 'comeback', 'finalLaps', 'finish', 'postRace', 'technical', 'racecraft',
  'championship', 'transitions',
] as const;
export type VocabCategory = (typeof VOCAB_CATEGORIES)[number];

// The facts an entry needs before it may be used: retrieval only offers it when every one is present in the moment
// (src/lib/broadcastIntel/capabilities.ts says which a simulator can ever give). 'none' is general language.
export const EVIDENCE = [
  'none', 'position', 'positionChange', 'gap', 'gapTrend', 'lapTime', 'lapTrend', 'consistency', 'pit', 'pitTime',
  'offTrack', 'incident', 'flag', 'caution', 'restart', 'weather', 'wet', 'tireCompound', 'multiclass', 'start',
  'finalLap', 'finish', 'storyline', 'leader', 'fastestLap', 'battle', 'qualifying', 'practice',
  // Two cars within a car length: a gap of a tenth or less (calculated, src/lib/broadcastIntel/intelligence.ts)
  'alongside',
  // Never in the live broadcast data today; entries needing them are kept for later and never retrieved
  'contact', 'damage', 'tireWear', 'fuel', 'sectors', 'driverInputs', 'championship',
] as const;
export type Evidence = (typeof EVIDENCE)[number];

export const VOCAB_ROLES = ['lead', 'color', 'both'] as const;
export type VocabRole = (typeof VOCAB_ROLES)[number];

export const VOCAB_PHASES = ['any', 'practice', 'qualifying', 'preRace', 'opening', 'middle', 'finalQuarter', 'finalLaps', 'finished'] as const;
export type VocabPhase = (typeof VOCAB_PHASES)[number];

// 'all', or the Car Data disciplines (src/lib/racingDisciplines.ts) it fits
export const VOCAB_DISCIPLINES = ['all', 'NASCAR', 'Sports Car', 'Prototype', 'Formula Car', 'Dirt Oval', 'Rallycross', 'Off-Road'] as const;
export type VocabDiscipline = (typeof VOCAB_DISCIPLINES)[number];

// How sure a line using it is: a fact, a calculation from the data, or an interpretation the announcer must hedge
export const CERTAINTIES = ['fact', 'calculated', 'interpretation', 'prediction'] as const;
export type Certainty = (typeof CERTAINTIES)[number];

export type VocabEntry = {
  id: string;
  language: VocabLanguage;
  locale: VocabLocale;
  category: VocabCategory;
  subcategory: string;
  phrase: string;
  definition: string;
  example: string;
  intent: string;
  eventTypes: string[];
  evidence: Evidence[];
  disciplines: VocabDiscipline[];
  role: VocabRole;
  minIntensity: number;
  maxIntensity: number;
  phases: VocabPhase[];
  certainty: Certainty;
  cooldownSeconds: number;
  weight: number;
  enabled: boolean;
  // Seeded rows keep their id and are refreshed when the seed's version rises; Admin rows are 'admin' or 'import'
  source: 'seed' | 'admin' | 'import';
  usageCount: number;
  lastUsedAt: number | null;
};

export const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
