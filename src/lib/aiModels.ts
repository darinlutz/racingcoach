import { ChatAnthropic } from '@langchain/anthropic';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatOpenAI } from '@langchain/openai';
import { query } from '@/lib/db';
import {
  AI_FEATURE_VALUES,
  AI_FEATURES,
  AI_MODEL_CATEGORIES,
  categoryDefault,
  currentAiModel,
  defaultAiModel,
  type AiFeature,
  type AiModel,
  type AiModelCategory,
  isAiFeature,
  isAiModel,
  isAiModelCategory,
  isAiModelFor,
  isClaudeModel,
  isDeepSeekModel,
  isOpenAIReasoningModel,
  RETIRED_AI_MODELS,
  SYSTEM_AI_MODEL_CATEGORY,
} from '@/lib/aiModelList';
import { currentAiModelCategory, tokenUsageCallbacks } from '@/lib/aiTokenUsage';
import { aiCallLimit, CLAUDE_MAX_OUTPUT_TOKENS, REASONING_OUTPUT_FACTOR } from '@/lib/aiCallLimits';
import { assertMeteredServicesOn } from '@/lib/meteredServices';
import { noteModelError, usableModel } from '@/lib/aiModelHealth';
import { ensureUserSchema } from '@/lib/users';
import type { CallbackHandlerMethods } from '@langchain/core/callbacks/base';
import { cloudEventCallbacks } from '@/lib/localAi/events';
import { createRoutedModel, localRouteFor } from '@/lib/localAi/router';

export * from '@/lib/aiModelList';

// Which OpenAI, Anthropic or DeepSeek model each AI feature uses for each category of caller (Admin, Gold, Silver, Bronze; see
// aiModelCategoryOf), chosen on the Admin page's AI Model Control section and kept in racingcoach."SiteSettings"
// (key ai_model:<category>:<feature>). A category with no row for a feature uses the feature's model from before
// models were set per category (key ai_model:<feature>), else its default (AI_FEATURES in src/lib/aiModelList.ts). A
// category's own default (categoryDefault, e.g. Bronze's Debrief Coach) comes before that older row.

const settingKey = (category: AiModelCategory, feature: AiFeature) => `ai_model:${category}:${feature}`;

export type AiModelsByCategory = Record<AiModelCategory, Record<AiFeature, AiModel>>;

// Rewrites saved choices of retired models (RETIRED_AI_MODELS) to their replacements, once per server start, so the
// Admin page shows what is really used. Reads map them too, so a failed rewrite changes nothing for the features.
let retiredReplaced: Promise<void> | null = null;

function replaceRetiredModels(): Promise<void> {
  retiredReplaced ??= (async () => {
    const retired = Object.keys(RETIRED_AI_MODELS);
    const rows = await query<{ key: string; value: string }>(
      `UPDATE racingcoach."SiteSettings" SET value = ($2::jsonb ->> value), updated_at = now()
       WHERE key LIKE 'ai_model:%' AND value = ANY($1) RETURNING key, value`,
      [retired, JSON.stringify(RETIRED_AI_MODELS)]
    );
    if (rows.length > 0) console.log(`AI models: replaced ${rows.length} saved choices of retired models`);
  })().catch((error) => {
    retiredReplaced = null;
    console.warn('AI models: replacing retired models failed:', error instanceof Error ? error.message : error);
  });
  return retiredReplaced;
}

// Every category's model for every feature, saved or default
export async function getAiModels(): Promise<AiModelsByCategory> {
  await ensureUserSchema();
  await replaceRetiredModels();
  const rows = await query<{ key: string; value: string }>(
    `SELECT key, value FROM racingcoach."SiteSettings" WHERE key LIKE 'ai_model:%'`
  );
  const shared = { ...AI_FEATURES } as Record<AiFeature, AiModel>;
  const saved: Partial<Record<AiModelCategory, Partial<Record<AiFeature, AiModel>>>> = {};
  for (const row of rows) {
    const value = currentAiModel(row.value);
    if (!isAiModel(value)) continue;
    const parts = row.key.split(':');
    if (parts.length === 2 && isAiFeature(parts[1]) && isAiModelFor(parts[1], value)) shared[parts[1]] = value;
    if (parts.length === 3 && isAiModelCategory(parts[1]) && isAiFeature(parts[2]) && isAiModelFor(parts[2], value)) {
      (saved[parts[1]] ??= {})[parts[2]] = value;
    }
  }
  return Object.fromEntries(
    AI_MODEL_CATEGORIES.map((category) => [
      category,
      Object.fromEntries(
        AI_FEATURE_VALUES.map((feature) => [feature, saved[category]?.[feature] ?? categoryDefault(category, feature) ?? shared[feature]])
      ),
    ])
  ) as AiModelsByCategory;
}

export async function setAiModel(category: AiModelCategory, feature: AiFeature, model: AiModel, userId: number): Promise<void> {
  await ensureUserSchema();
  await query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [settingKey(category, feature), model, userId]
  );
}

// A feature's model for the caller in context (aiRateLimit's track(); the Admin category outside it). A failed
// read falls back to the default rather than failing the feature, and so does a picked model its provider says no
// longer exists (src/lib/aiModelHealth.ts), until it answers again
export async function getAiModel(feature: AiFeature): Promise<AiModel> {
  const context = currentAiModelCategory();
  const category = isAiModelCategory(context) ? context : SYSTEM_AI_MODEL_CATEGORY;
  const fallback = defaultAiModel(category, feature);
  try {
    await ensureUserSchema();
    const rows = await query<{ key: string; value: string }>(
      'SELECT key, value FROM racingcoach."SiteSettings" WHERE key = ANY($1)',
      [[settingKey(category, feature), `ai_model:${feature}`]]
    );
    void replaceRetiredModels();
    const own = currentAiModel(rows.find((row) => row.key === settingKey(category, feature))?.value);
    const shared = currentAiModel(rows.find((row) => row.key === `ai_model:${feature}`)?.value);
    if (isAiModelFor(feature, own)) return usableModel(own, fallback);
    const ownDefault = categoryDefault(category, feature);
    if (ownDefault) return ownDefault;
    return usableModel(isAiModelFor(feature, shared) ? shared : AI_FEATURES[feature], fallback);
  } catch (error) {
    console.error(`Failed to read the AI model for ${feature}:`, error);
    return fallback;
  }
}

// Runs an AI call on the feature's picked model, giving it pickedMs; when it fails, is too slow (DeepSeek can answer
// 503 "too busy" or take minutes) or gives no structured response, the caller's category's default model gets the
// rest of totalMs. The signal aborts the model calls too, so nothing is paid for after the time is up.
export async function withFallbackModel<T>(
  feature: AiFeature,
  times: { pickedMs: number; totalMs: number },
  run: (model: AiModel, signal: AbortSignal) => Promise<T>
): Promise<T> {
  const started = Date.now();
  const picked = await getAiModel(feature);
  const context = currentAiModelCategory();
  const fallback = defaultAiModel(isAiModelCategory(context) ? context : SYSTEM_AI_MODEL_CATEGORY, feature);
  if (picked === fallback) return run(picked, AbortSignal.timeout(times.totalMs));
  try {
    return await run(picked, AbortSignal.timeout(times.pickedMs));
  } catch (error) {
    console.warn(`${picked} failed for ${feature} after ${Date.now() - started} ms, trying ${fallback}:`, error);
    return run(fallback, AbortSignal.timeout(Math.max(5_000, times.totalMs - (Date.now() - started))));
  }
}

// createAgent leaves structuredResponse empty when the model never gives its answer in the response format
export function structured<T>(result: { structuredResponse?: T }): T {
  if (!result.structuredResponse) throw new Error('The model gave no structured response');
  return result.structuredResponse;
}

// gpt-5 and later (gpt-6-luna, ...) are reasoning models: OpenAI refuses any temperature but the default for them
const isReasoningModel = isOpenAIReasoningModel;

// LangChain's profiles say Claude models have no native structured output, so createAgent would force a tool call
// for responseFormat, which current Claude models refuse (400). They do support it (output_config.format), so say so
// and createAgent asks for JSON-schema output instead.
class ClaudeChatModel extends ChatAnthropic {
  get profile() {
    return { ...super.profile, structuredOutput: true };
  }
}

// LangChain only has profiles for the OpenAI models it knew when it was released, and without one createAgent falls
// back to a forced tool call for responseFormat, which leaves structuredResponse empty (seen with OpenAI's newer mini models).
// Every gpt-5 and gpt-6 model supports JSON-schema output, so say so.
class OpenAIReasoningChatModel extends ChatOpenAI {
  get profile() {
    return { ...super.profile, toolCalling: true, structuredOutput: true };
  }
}

// DeepSeek's API is OpenAI-compatible. Its models think by default, and then with tools every later request must
// send back the reasoning_content, which ChatOpenAI drops (400), so thinking is turned off; without it they take a
// temperature. DeepSeek has no JSON-schema response format, so createAgent's forced tool call gives responseFormat
// (DeepSeek supports tool_choice required).
const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

class DeepSeekChatModel extends ChatOpenAI {
  get profile() {
    return { ...super.profile, toolCalling: true, structuredOutput: false };
  }
}

// The chat model for a feature. OpenAI reasoning models get low effort instead of the temperature, since their
// reasoning is billed as output tokens. They go through the Responses API, as Chat Completions refuses tools
// with a reasoning effort for newer models (e.g. gpt-5.4), so read replies with .text, not .content. Claude models
// (claude-*) always think and refuse a temperature, so they get low effort too. DeepSeek models (deepseek-*) go to
// DeepSeek's API with thinking off. Inside an AI route's limit.track(), every call's tokens are added to its AiUsage
// row (src/lib/aiTokenUsage.ts). Pass model to use it instead of the feature's picked model (e.g. a fallback).
// Every model gets the feature's output cap, timeout and retries (src/lib/aiCallLimits.ts), and none is made while
// the Admin page's emergency stop is on (src/lib/meteredServices.ts).
//
// Local AI (docs/local-ai.md): while the Admin page's Local AI Server Mode is Automatic and the feature is mapped to
// a local model, the cloud model is wrapped in a router that sends each model call to a healthy local server with a
// free slot, else to this cloud model, falling back to it when the local attempt fails (src/lib/localAi/router.ts).
// In Cloud Only (the default) and Development modes the cloud model is returned as before. Either way every model
// call is recorded for AI Inference Monitoring (src/lib/localAi/events.ts).
export async function chatModel(feature: AiFeature, temperature: number, override?: AiModel): Promise<BaseChatModel> {
  await assertMeteredServicesOn();
  const model = override ?? (await getAiModel(feature));
  const context = { feature, category: currentAiModelCategory() ?? null, source: 'app' as const };
  const route = await localRouteFor(feature);
  if (route.kind === 'cloud') {
    return cloudChatModel(model, feature, temperature, cloudEventCallbacks(context, model, route.reason));
  }
  const { maxOutputTokens, timeoutMs } = aiCallLimit(feature);
  return createRoutedModel({
    context,
    temperature,
    cloud: cloudChatModel(model, feature, temperature, []),
    cloudModelName: model,
    maxOutputTokens,
    featureTimeoutMs: timeoutMs,
  });
}

// Notices a model its provider says doesn't exist (retired, renamed), so getAiModel uses the feature's default until
// it answers again. Logged as an error once each time, which the error monitor emails to the owner: the model needs
// changing in the Admin page's AI Model Control.
function modelGoneCallback(model: AiModel): CallbackHandlerMethods {
  return {
    handleLLMError: (error: unknown) => {
      if (noteModelError(model, error)) {
        console.error(`AI model ${model} is not available from its provider (404). Each feature set to it uses its default model meanwhile; pick another in the Admin page's AI Model Control.`);
      }
    },
  };
}

// The cloud chat model itself, with the feature's limits (limitsFeature: an AI feature, or another key of
// AI_CALL_LIMITS such as the test console's). extraCallbacks are added to the token usage ones.
export function cloudChatModel(
  model: AiModel,
  limitsFeature: string,
  temperature: number,
  extraCallbacks: CallbackHandlerMethods[]
): BaseChatModel {
  const callbacks = [...tokenUsageCallbacks(model), modelGoneCallback(model), ...extraCallbacks];
  const { maxOutputTokens, timeoutMs: timeout, maxRetries } = aiCallLimit(limitsFeature);
  if (isClaudeModel(model)) {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not configured');
    return new ClaudeChatModel({
      model,
      maxTokens: CLAUDE_MAX_OUTPUT_TOKENS,
      outputConfig: { effort: 'low' },
      maxRetries,
      clientOptions: { timeout },
      callbacks,
    });
  }
  if (isDeepSeekModel(model)) {
    if (!process.env.DEEPSEEK_API_KEY) throw new Error('DEEPSEEK_API_KEY is not configured');
    return new DeepSeekChatModel({
      model,
      temperature,
      maxTokens: maxOutputTokens,
      maxRetries,
      timeout,
      apiKey: process.env.DEEPSEEK_API_KEY,
      configuration: { baseURL: DEEPSEEK_BASE_URL },
      modelKwargs: { thinking: { type: 'disabled' } },
      callbacks,
    });
  }
  return isReasoningModel(model)
    ? new OpenAIReasoningChatModel({
        model,
        reasoning: { effort: 'low' },
        useResponsesApi: true,
        maxTokens: maxOutputTokens * REASONING_OUTPUT_FACTOR,
        maxRetries,
        timeout,
        callbacks,
      })
    : new ChatOpenAI({ model, temperature, maxTokens: maxOutputTokens, maxRetries, timeout, callbacks });
}

// The AI Lab playground's cloud model (docs/AI_LAB_SETUP.md): exactly the model asked for, with only the parameters
// that provider takes (supportedParams in src/lib/aiLab/rules.ts, cleaned before they get here), no retries and
// never a fallback, so a benchmark measures that model. The emergency stop applies; the call is the site's own
// (siteAiCall('aiLabPlayground')), so its tokens are in AiUsage and the spend monitor.
export async function labCloudModel(
  model: AiModel,
  params: { temperature?: number; topP?: number; maxTokens?: number; seed?: number }
): Promise<BaseChatModel> {
  await assertMeteredServicesOn();
  const { maxOutputTokens, timeoutMs: timeout } = aiCallLimit('aiLabPlayground');
  const maxTokens = Math.min(params.maxTokens ?? maxOutputTokens, maxOutputTokens);
  const callbacks = [...tokenUsageCallbacks(model)];
  if (isClaudeModel(model)) {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not configured');
    return new ClaudeChatModel({ model, maxTokens, outputConfig: { effort: 'low' }, maxRetries: 0, clientOptions: { timeout }, callbacks });
  }
  if (isDeepSeekModel(model)) {
    if (!process.env.DEEPSEEK_API_KEY) throw new Error('DEEPSEEK_API_KEY is not configured');
    return new DeepSeekChatModel({
      model,
      temperature: params.temperature,
      topP: params.topP,
      maxTokens,
      maxRetries: 0,
      timeout,
      apiKey: process.env.DEEPSEEK_API_KEY,
      configuration: { baseURL: DEEPSEEK_BASE_URL },
      modelKwargs: { thinking: { type: 'disabled' } },
      callbacks,
    });
  }
  if (isReasoningModel(model)) {
    return new OpenAIReasoningChatModel({ model, reasoning: { effort: 'low' }, useResponsesApi: true, maxTokens, maxRetries: 0, timeout, callbacks });
  }
  return new ChatOpenAI({
    model,
    temperature: params.temperature,
    topP: params.topP,
    maxTokens,
    maxRetries: 0,
    timeout,
    callbacks,
    streamUsage: true,
    ...(params.seed !== undefined ? { modelKwargs: { seed: params.seed } } : {}),
  });
}
