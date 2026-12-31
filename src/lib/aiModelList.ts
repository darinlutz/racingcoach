// The AI features and the OpenAI, Anthropic and DeepSeek models the Admin page's AI Model Control section offers. No
// imports, so the section's client component can use it; src/lib/aiModels.ts reads and saves the choices.

// Each feature's default model: gpt-6-luna, OpenAI's cheapest current model (gpt-4o and gpt-4o-mini, the earlier
// defaults, shut down on 2027-01-14)
export const AI_FEATURES = {
  debriefCoach: 'gpt-6-luna',
  inCarCoachPlan: 'gpt-6-luna',
  inCarCoachCallouts: 'gpt-6-luna',
  lapSummary: 'gpt-6-luna',
  multiLapSummary: 'gpt-6-luna',
  stintSummary: 'gpt-6-luna',
  raceTrends: 'gpt-6-luna',
  raceCoaching: 'gpt-6-luna',
  collectorLogReview: 'gpt-6-luna',
  // The daily Collector Status email (src/lib/collectorDigest.ts): one call a day
  collectorDigest: 'gpt-6-luna',
  racecarAnalysis: 'gpt-6-luna',
  raceAnnouncer: 'gpt-6-luna',
  // The Race Announcers' less important moments (P2-P4, src/lib/broadcastDirector.ts): short lines
  raceAnnouncerRoutine: 'gpt-6-luna',
  // The Trackside & Pit Lane Reporter's segments (src/lib/reporter/); its own settings may pick another model
  raceReporter: 'gpt-6-luna',
  raceEngineer: 'gpt-6-luna',
  setupEngineer: 'gpt-6-luna',
  // Driver Radio's Race Strategist (src/lib/raceStrategist.ts): pit strategy and fuel, the Setup Engineer's default
  raceStrategist: 'gpt-6-luna',
  // My Dashboard's Driver Rating: the Coach's Assessment of a rating that changed (src/lib/driverRating/coach.ts)
  driverRating: 'gpt-6-luna',
  // Circuit Factory's automatic loop reviewer (src/lib/agentPlatform/loopReview.ts): approves or rejects each step's draft
  circuitLoopReview: 'gpt-6-luna',
  // Visual Coaching's Visual Lesson Generator (src/lib/visualCoaching/generator.ts): picks a corner's lesson and writes its words
  visualLessonGenerator: 'gpt-6-luna',
  // Visual Coaching's Coach (src/lib/visualCoaching/coach.ts): answers the driver about a lesson and picks player commands
  visualCoachingCoach: 'gpt-6-luna',
  // AI Race Director's commentary for highlight videos (src/lib/raceDirector/commentaryWriter.ts)
  raceDirectorCommentary: 'gpt-6-luna',
  // Its assessment of an incident (src/lib/raceDirector/incidentWriter.ts)
  raceDirectorReview: 'gpt-6-luna',
  // Agent Studio's orchestrated LLM agents (src/lib/agentStudio/handlers.ts), e.g. the Driver Coach's synthesis
  agentStudio: 'gpt-6-luna',
} as const satisfies Record<string, AiModel>;

export type AiFeature = keyof typeof AI_FEATURES;
export const AI_FEATURE_VALUES = Object.keys(AI_FEATURES) as AiFeature[];

// The models the Admin page offers; only these can be saved. Add new OpenAI, Anthropic (claude-*) or DeepSeek
// (deepseek-*) chat models here.
// Not claude-haiku-5-5: given tools and a response format together, it often answers without calling the tools.
// deepseek-v4-pro is DeepSeek-V4-Pro and deepseek-flash DeepSeek-V4.1-Flash, DeepSeek's latest.
export const AI_MODELS = [
  'gpt-5.1',
  'gpt-5.2',
  'gpt-5.4',
  'gpt-6-luna',
  'gpt-6.1-terra',
  'gpt-6.2-sol',
  'claude-sonnet-5-5',
  'claude-opus-5-5',
  'deepseek-flash',
  'deepseek-v4-pro',
] as const;

export type AiModel = (typeof AI_MODELS)[number];

// Models the providers have retired or are about to (OpenAI shut gpt-5, gpt-5-mini and gpt-5-nano down on 2026-12-11,
// and shuts gpt-4o, gpt-4o-mini, gpt-4.1 and gpt-4.1-mini down on 2027-01-14), each with the model that takes its
// place wherever it was picked: a saved choice is read as its replacement, and aiModels.ts rewrites the saved rows
// once per server start. gpt-5-nano's picks became deepseek-flash rather than OpenAI's own replacement, gpt-6-luna,
// which is still offered.
export const RETIRED_AI_MODELS: Readonly<Record<string, AiModel>> = {
  'gpt-5-nano': 'deepseek-flash',
  'gpt-5-mini': 'gpt-6.1-terra',
  'gpt-5': 'gpt-6.2-sol',
  'gpt-4o-mini': 'gpt-6-luna',
  'gpt-4o': 'gpt-6-luna',
  'gpt-4.1-mini': 'gpt-6-luna',
  'gpt-4.1': 'gpt-6-luna',
};

// A saved model name as an offered model: itself, its replacement when retired, else unchanged (and not offered)
export const currentAiModel = (value: unknown): unknown =>
  typeof value === 'string' && Object.hasOwn(RETIRED_AI_MODELS, value) ? RETIRED_AI_MODELS[value] : value;

// OpenAI's reasoning models, gpt-5 and later (gpt-6-luna, gpt-6.1-terra, ...): they refuse any temperature but the
// default, and take a reasoning effort instead
export const isOpenAIReasoningModel = (model: string) => /^gpt-([5-9]|\d{2,})(\.|-|$)/.test(model);

export const isClaudeModel = (model: string) => model.startsWith('claude-');
export const isDeepSeekModel = (model: string) => model.startsWith('deepseek-');

export type AiModelProvider = 'OpenAI' | 'Anthropic' | 'DeepSeek';
export const AI_MODEL_PROVIDERS: readonly AiModelProvider[] = ['OpenAI', 'Anthropic', 'DeepSeek'];

export function aiModelProvider(model: string): AiModelProvider {
  return isClaudeModel(model) ? 'Anthropic' : isDeepSeekModel(model) ? 'DeepSeek' : 'OpenAI';
}

// Features that can't use Anthropic models: the In-Car AI Coach stays on OpenAI or DeepSeek, alongside its OpenAI voice
const OPENAI_ONLY_FEATURES: readonly AiFeature[] = ['inCarCoachPlan', 'inCarCoachCallouts'];

// The models the Admin page offers for a feature
export function aiModelsFor(feature: AiFeature): readonly AiModel[] {
  return OPENAI_ONLY_FEATURES.includes(feature) ? AI_MODELS.filter((model) => !isClaudeModel(model)) : AI_MODELS;
}

export function isAiModelFor(feature: AiFeature, value: unknown): value is AiModel {
  return isAiModel(value) && aiModelsFor(feature).includes(value);
}

// Each feature's model is set separately for each category of caller: the Admin role, else their membership level.
// Coaches and Users go by their level; visitors who aren't signed in count as Bronze.
export const AI_MODEL_CATEGORIES = ['Admin', 'Gold', 'Silver', 'Bronze'] as const;
export type AiModelCategory = (typeof AI_MODEL_CATEGORIES)[number];

// A category's own defaults, ahead of AI_FEATURES and of a feature's model from before models were set per category.
// None now that every feature defaults to gpt-6-luna (Bronze, visitors included, had the cheaper gpt-4o-mini for the
// Debrief Coach)
const CATEGORY_DEFAULTS: Partial<Record<AiModelCategory, Partial<Record<AiFeature, AiModel>>>> = {};

export const categoryDefault = (category: AiModelCategory, feature: AiFeature): AiModel | undefined =>
  CATEGORY_DEFAULTS[category]?.[feature];

// The model a category uses for a feature when the Admin page hasn't picked one
export const defaultAiModel = (category: AiModelCategory, feature: AiFeature): AiModel =>
  categoryDefault(category, feature) ?? AI_FEATURES[feature];

// AI calls made for no user (e.g. the collector log review) use the Admin category's models
export const SYSTEM_AI_MODEL_CATEGORY: AiModelCategory = 'Admin';

// role 'Admin' is ROLES.admin (src/lib/roles.ts), written out so this file keeps no imports
export function aiModelCategoryOf(user: { role: string; membershipLevel: string } | null): AiModelCategory {
  if (!user) return 'Bronze';
  if (user.role === 'Admin') return 'Admin';
  return user.membershipLevel === 'Gold' || user.membershipLevel === 'Silver' ? user.membershipLevel : 'Bronze';
}

export function isAiModelCategory(value: unknown): value is AiModelCategory {
  return typeof value === 'string' && (AI_MODEL_CATEGORIES as readonly string[]).includes(value);
}

export function isAiFeature(value: unknown): value is AiFeature {
  return typeof value === 'string' && Object.hasOwn(AI_FEATURES, value);
}

export function isAiModel(value: unknown): value is AiModel {
  return typeof value === 'string' && (AI_MODELS as readonly string[]).includes(value);
}
