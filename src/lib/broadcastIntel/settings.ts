// The Broadcast Intelligence Engine's settings (Admin > Broadcast Intelligence; "SiteSettings" key
// broadcast_intelligence, read by src/lib/broadcastIntel/store.ts). Every field has a default, and anything unreadable
// is the default, so a bad save can't break the broadcast. rollout is the feature flag: 'off' keeps the existing
// Race Broadcast for everyone. Pure, no imports.

export const ROLLOUTS = ['off', 'admins', 'everyone'] as const;
export type Rollout = (typeof ROLLOUTS)[number];

export const EVENT_TYPES = [
  'preRace', 'raceStart', 'overtake', 'battle', 'pitStop', 'fieldIncident', 'finalLap', 'raceWon', 'driverFinished',
  'storyline', 'raceSummary', 'statsUpdate', 'weatherUpdate', 'lapComplete', 'pitEntry', 'pitExit', 'offTrack',
  'incident', 'positionGained', 'positionLost', 'flag', 'leaderChange', 'sessionFastestLap', 'nearbyIncident',
] as const;
export type BroadcastEventType = (typeof EVENT_TYPES)[number];

export type Personality = {
  // Added to the persona in the system prompt (the Admin's own words), at most 2000 characters
  extraPrompt: string;
  technicalDepth: number; // 1-5
  excitement: number; // 1-5
  humor: number; // 0-3
  style: 'conversational' | 'formal';
  sophistication: number; // 1-5
  averageWords: number; // 8-40
};

export type BroadcastIntelSettings = {
  rollout: Rollout;
  vocabulary: { min: number; max: number; maxInterpretive: number };
  repetition: {
    phraseCooldownS: number;
    factCooldownS: number;
    storylineCooldownS: number;
    transitionCooldownS: number;
    recentStatements: number;
    recentPhrases: number;
    similarityThreshold: number;
    maxDriverFocus: number;
    regenerations: number;
  };
  director: {
    // Overrides of the Commentary Director's priority (0 critical to 4 background) and freshness (seconds) by event type
    priorities: Partial<Record<BroadcastEventType, number>>;
    expirySeconds: Partial<Record<BroadcastEventType, number>>;
    // A storyline is offered to the announcers from this importance (1-10)
    storylineMinImportance: number;
    dynamicIntensity: boolean;
    // Which commentary may push less important lines out of the queue: only critical, or major too
    interruptQueued: 'critical' | 'major';
    // How long the announcers wait between speakers, ms
    speakerPauseMs: number;
  };
  // How often the Color answers a Lead line (0-1 of the Director's two-voice formats kept as two voices)
  interaction: number;
  personalities: { lead: Personality; color: Personality };
  // Cost estimates for the Overview: ElevenLabs dollars per thousand characters
  elevenLabsUsdPer1k: number;
};

const LEAD: Personality = { extraPrompt: '', technicalDepth: 2, excitement: 3, humor: 1, style: 'conversational', sophistication: 4, averageWords: 18 };
const COLOR: Personality = { extraPrompt: '', technicalDepth: 4, excitement: 2, humor: 1, style: 'conversational', sophistication: 4, averageWords: 24 };

export const DEFAULT_INTEL_SETTINGS: BroadcastIntelSettings = {
  rollout: 'off',
  vocabulary: { min: 10, max: 25, maxInterpretive: 4 },
  repetition: {
    phraseCooldownS: 300,
    factCooldownS: 120,
    storylineCooldownS: 60,
    transitionCooldownS: 600,
    recentStatements: 50,
    recentPhrases: 100,
    similarityThreshold: 0.6,
    maxDriverFocus: 3,
    regenerations: 1,
  },
  director: { priorities: {}, expirySeconds: {}, storylineMinImportance: 3, dynamicIntensity: true, interruptQueued: 'critical', speakerPauseMs: 350 },
  interaction: 0.7,
  personalities: { lead: LEAD, color: COLOR },
  elevenLabsUsdPer1k: 0.3,
};

const num = (v: unknown, min: number, max: number, fallback: number, int = true) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  const c = Math.min(max, Math.max(min, v));
  return int ? Math.round(c) : c;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function personality(v: unknown, d: Personality): Personality {
  const p = obj(v);
  return {
    extraPrompt: typeof p.extraPrompt === 'string' ? p.extraPrompt.slice(0, 2000) : d.extraPrompt,
    technicalDepth: num(p.technicalDepth, 1, 5, d.technicalDepth),
    excitement: num(p.excitement, 1, 5, d.excitement),
    humor: num(p.humor, 0, 3, d.humor),
    style: p.style === 'formal' || p.style === 'conversational' ? p.style : d.style,
    sophistication: num(p.sophistication, 1, 5, d.sophistication),
    averageWords: num(p.averageWords, 8, 40, d.averageWords),
  };
}

function byEvent(v: unknown, min: number, max: number): Partial<Record<BroadcastEventType, number>> {
  const out: Partial<Record<BroadcastEventType, number>> = {};
  for (const [k, n] of Object.entries(obj(v))) {
    if ((EVENT_TYPES as readonly string[]).includes(k) && typeof n === 'number' && Number.isFinite(n)) out[k as BroadcastEventType] = num(n, min, max, min);
  }
  return out;
}

export function parseIntelSettings(raw: unknown): BroadcastIntelSettings {
  const s = obj(raw);
  const d = DEFAULT_INTEL_SETTINGS;
  const v = obj(s.vocabulary);
  const r = obj(s.repetition);
  const dir = obj(s.director);
  const p = obj(s.personalities);
  const min = num(v.min, 0, 25, d.vocabulary.min);
  return {
    rollout: (ROLLOUTS as readonly unknown[]).includes(s.rollout) ? (s.rollout as Rollout) : d.rollout,
    vocabulary: { min, max: Math.max(min, num(v.max, 1, 40, d.vocabulary.max)), maxInterpretive: num(v.maxInterpretive, 0, 10, d.vocabulary.maxInterpretive) },
    repetition: {
      phraseCooldownS: num(r.phraseCooldownS, 0, 3600, d.repetition.phraseCooldownS),
      factCooldownS: num(r.factCooldownS, 0, 1800, d.repetition.factCooldownS),
      storylineCooldownS: num(r.storylineCooldownS, 0, 1800, d.repetition.storylineCooldownS),
      transitionCooldownS: num(r.transitionCooldownS, 0, 3600, d.repetition.transitionCooldownS),
      recentStatements: num(r.recentStatements, 5, 200, d.repetition.recentStatements),
      recentPhrases: num(r.recentPhrases, 10, 500, d.repetition.recentPhrases),
      similarityThreshold: num(r.similarityThreshold, 0.4, 0.99, d.repetition.similarityThreshold, false),
      maxDriverFocus: num(r.maxDriverFocus, 1, 10, d.repetition.maxDriverFocus),
      regenerations: num(r.regenerations, 0, 2, d.repetition.regenerations),
    },
    director: {
      priorities: byEvent(dir.priorities, 0, 4),
      expirySeconds: byEvent(dir.expirySeconds, 3, 300),
      storylineMinImportance: num(dir.storylineMinImportance, 1, 10, d.director.storylineMinImportance),
      dynamicIntensity: typeof dir.dynamicIntensity === 'boolean' ? dir.dynamicIntensity : d.director.dynamicIntensity,
      interruptQueued: dir.interruptQueued === 'major' || dir.interruptQueued === 'critical' ? dir.interruptQueued : d.director.interruptQueued,
      speakerPauseMs: num(dir.speakerPauseMs, 0, 3000, d.director.speakerPauseMs),
    },
    interaction: num(s.interaction, 0, 1, d.interaction, false),
    personalities: { lead: personality(p.lead, d.personalities.lead), color: personality(p.color, d.personalities.color) },
    elevenLabsUsdPer1k: num(s.elevenLabsUsdPer1k, 0, 10, d.elevenLabsUsdPer1k, false),
  };
}

// Whether this listener gets the engine: off for everyone, Admins only while it's tested, or everyone
export const intelFor = (rollout: Rollout, isAdmin: boolean) => rollout === 'everyone' || (rollout === 'admins' && isAdmin);
