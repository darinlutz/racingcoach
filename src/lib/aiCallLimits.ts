// What one model call of each AI feature may cost: the most output tokens it may write, how long it may take, and how
// many times it's retried when the provider fails. chatModel (src/lib/aiModels.ts) builds every model with them, so a
// runaway answer, a hung connection or a provider outage can't multiply the bill (LangChain otherwise retries 6
// times, and the OpenAI SDK waits 10 minutes). The live features get no retry: their moment has passed by then.
// The caps are about twice the most output any call of the feature wrote in production ("AiUsage", 2026-11-07), so
// they stop a runaway answer without cutting off a real one. No imports, so tests run it directly.

export type AiCallLimit = { maxOutputTokens: number; timeoutMs: number; maxRetries: number };

export const AI_CALL_LIMITS = {
  debriefCoach: { maxOutputTokens: 10000, timeoutMs: 90_000, maxRetries: 1 },
  inCarCoachPlan: { maxOutputTokens: 3000, timeoutMs: 60_000, maxRetries: 1 },
  inCarCoachCallouts: { maxOutputTokens: 3000, timeoutMs: 30_000, maxRetries: 0 },
  lapSummary: { maxOutputTokens: 7000, timeoutMs: 60_000, maxRetries: 1 },
  multiLapSummary: { maxOutputTokens: 7000, timeoutMs: 60_000, maxRetries: 1 },
  stintSummary: { maxOutputTokens: 7000, timeoutMs: 60_000, maxRetries: 1 },
  raceTrends: { maxOutputTokens: 4000, timeoutMs: 90_000, maxRetries: 1 },
  raceCoaching: { maxOutputTokens: 4000, timeoutMs: 90_000, maxRetries: 1 },
  collectorLogReview: { maxOutputTokens: 2500, timeoutMs: 60_000, maxRetries: 0 },
  // Once a day, so one retry; up to ten issues with their fixes
  collectorDigest: { maxOutputTokens: 5000, timeoutMs: 90_000, maxRetries: 1 },
  racecarAnalysis: { maxOutputTokens: 4000, timeoutMs: 60_000, maxRetries: 1 },
  raceAnnouncer: { maxOutputTokens: 7500, timeoutMs: 20_000, maxRetries: 0 },
  raceAnnouncerRoutine: { maxOutputTokens: 7500, timeoutMs: 20_000, maxRetries: 0 },
  raceReporter: { maxOutputTokens: 7500, timeoutMs: 20_000, maxRetries: 0 },
  // The Trackside Reporter tab's scenarios and phrase generation: an Admin waits, one call each
  reporterLab: { maxOutputTokens: 6000, timeoutMs: 60_000, maxRetries: 0 },
  raceEngineer: { maxOutputTokens: 2500, timeoutMs: 25_000, maxRetries: 0 },
  setupEngineer: { maxOutputTokens: 2000, timeoutMs: 25_000, maxRetries: 0 },
  raceStrategist: { maxOutputTokens: 2000, timeoutMs: 25_000, maxRetries: 0 },
  // A short assessment once per rating change; nobody waits on it
  driverRating: { maxOutputTokens: 1500, timeoutMs: 60_000, maxRetries: 1 },
  // A one-sentence verdict per Circuit Factory loop step; nobody waits on it
  circuitLoopReview: { maxOutputTokens: 1000, timeoutMs: 60_000, maxRetries: 1 },
  // One lesson's title, captions, notes and practice (at most one rewrite); generated in the background, nobody waits
  raceDirectorCommentary: { maxOutputTokens: 9000, timeoutMs: 75_000, maxRetries: 1 },
  raceDirectorReview: { maxOutputTokens: 4000, timeoutMs: 60_000, maxRetries: 1 },
  visualLessonGenerator: { maxOutputTokens: 6000, timeoutMs: 90_000, maxRetries: 1 },
  visualCoachingCoach: { maxOutputTokens: 1500, timeoutMs: 30_000, maxRetries: 1 },
  // Agent Studio's orchestrated agents: a few recommendations per pass; the workflow's own retries and budget apply
  agentStudio: { maxOutputTokens: 3000, timeoutMs: 90_000, maxRetries: 0 },
  // The Admin page's Local AI Test Console (not an AI feature: no AI Model Control row). Long, as a local model may
  // have to load first; no retry, so a test shows what happened
  localAiTest: { maxOutputTokens: 1500, timeoutMs: 120_000, maxRetries: 0 },
  // The AI Lab playground's cloud models (docs/AI_LAB_SETUP.md): the Admin's own max tokens, never above this;
  // no retry, so a benchmark measures one call
  aiLabPlayground: { maxOutputTokens: 8192, timeoutMs: 180_000, maxRetries: 0 },
  // The Memory Service's extraction, classification and conflict checks when they fall back to a frontier model
  memoryProcessing: { maxOutputTokens: 2000, timeoutMs: 60_000, maxRetries: 0 },
} as const satisfies Record<string, AiCallLimit>;

// For a feature without its own row
export const DEFAULT_AI_CALL_LIMIT: AiCallLimit = { maxOutputTokens: 4000, timeoutMs: 60_000, maxRetries: 1 };

// Reasoning models (gpt-5 and later) count their hidden reasoning as output, so they get this many times the room
export const REASONING_OUTPUT_FACTOR = 4;

// Claude models think too; the output cap they were tuned with
export const CLAUDE_MAX_OUTPUT_TOKENS = 16_000;

export function aiCallLimit(feature: string): AiCallLimit {
  return (AI_CALL_LIMITS as Record<string, AiCallLimit>)[feature] ?? DEFAULT_AI_CALL_LIMIT;
}
