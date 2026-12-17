import { AI_MODELS, aiModelProvider } from './aiModelList';
import { getAiModels } from './aiModels';
import { OPENAI_SPEECH_MODEL } from './coachVoice';
import { TRANSCRIBE_MODEL } from './driverRadio';
import { configuredEmbeddingModel } from './engineering/embeddings';
import { noticesFor, parseAnthropicDeprecations, parseOpenAIDeprecations, type ModelNotice } from './modelDeprecationRules';

// The daily Collector Status email's AI MODEL DEPRECATIONS section (src/lib/collectorDigest.ts): every model the site
// offers or uses that its provider has deprecated (still working until a shutdown date) or retired, from the
// providers' own published deprecation pages and model lists, fetched once a day when the email is built. No AI
// call: the pages' tables are read by src/lib/modelDeprecationRules.ts. A source that can't be read is named in the
// email rather than failing it.

const OPENAI_DEPRECATIONS = 'https://developers.openai.com/api/docs/deprecations.md';
const ANTHROPIC_DEPRECATIONS = 'https://platform.claude.com/docs/en/about-claude/model-deprecations.md';
const FETCH_MS = 15_000;

export type ModelDeprecationReport = {
  notices: (ModelNotice & { inUse: boolean })[];
  // Sources that couldn't be read, e.g. "OpenAI deprecations page (HTTP 503)"
  failed: string[];
};

async function fetchText(url: string, headers: Record<string, string> = {}): Promise<string> {
  const response = await fetch(url, { headers: { 'User-Agent': 'RacingCoach model check', ...headers }, signal: AbortSignal.timeout(FETCH_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

// The IDs a provider's model list answers, or null without a key
async function listedModels(provider: ModelNotice['provider']): Promise<Set<string> | null> {
  const key =
    provider === 'OpenAI' ? process.env.OPENAI_API_KEY : provider === 'Anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.DEEPSEEK_API_KEY;
  if (!key) return null;
  const [url, headers] =
    provider === 'OpenAI'
      ? ['https://api.openai.com/v1/models', { Authorization: `Bearer ${key}` }]
      : provider === 'Anthropic'
        ? ['https://api.anthropic.com/v1/models?limit=1000', { 'x-api-key': key, 'anthropic-version': '2023-06-01' }]
        : ['https://api.deepseek.com/models', { Authorization: `Bearer ${key}` }];
  const body = JSON.parse(await fetchText(url, headers)) as { data?: { id?: unknown }[] };
  if (!Array.isArray(body.data)) throw new Error('no model list');
  return new Set(body.data.map((m) => m.id).filter((id): id is string => typeof id === 'string'));
}

export async function checkModelDeprecations(now = new Date()): Promise<ModelDeprecationReport> {
  const today = now.toISOString().slice(0, 10);
  const failed: string[] = [];
  const note = (source: string) => (error: unknown) => {
    failed.push(`${source} (${error instanceof Error ? error.message : String(error)})`);
    return null;
  };

  // In use: what AI Model Control picks for any category (defaults included), and the fixed speech, transcription and
  // embedding models. Offered: everything the Admin page lists
  const picked = await getAiModels().catch(note('AI Model Control settings'));
  const fixed = [OPENAI_SPEECH_MODEL, TRANSCRIBE_MODEL, configuredEmbeddingModel()];
  const inUse = new Set<string>([...fixed, ...(picked ? Object.values(picked).flatMap((byFeature) => Object.values(byFeature)) : [])]);
  const watched = [...new Set<string>([...AI_MODELS, ...inUse])];

  const [openai, anthropic, ...lists] = await Promise.all([
    fetchText(OPENAI_DEPRECATIONS).then((md) => parseOpenAIDeprecations(md, today)).catch(note('OpenAI deprecations page')),
    fetchText(ANTHROPIC_DEPRECATIONS).then((md) => parseAnthropicDeprecations(md, today)).catch(note('Anthropic deprecations page')),
    ...(['OpenAI', 'Anthropic', 'DeepSeek'] as const).map((provider) =>
      listedModels(provider).then((ids) => ({ provider, ids })).catch(note(`${provider} model list`))
    ),
  ]);

  const unavailable: ModelNotice[] = [];
  for (const list of lists) {
    if (!list?.ids) continue;
    for (const model of watched) {
      // Fixed models are OpenAI's (speech, transcription, embeddings)
      const provider = fixed.includes(model) ? 'OpenAI' : aiModelProvider(model);
      if (provider === list.provider && !list.ids.has(model)) {
        unavailable.push({ model, provider, state: 'unavailable', shutdownDate: null, replacement: null });
      }
    }
  }

  const notices = noticesFor(watched, [...(openai ?? []), ...(anthropic ?? []), ...unavailable]);
  return { notices: notices.map((n) => ({ ...n, inUse: inUse.has(n.model) })), failed };
}

// The email section's lines
export function formatModelDeprecations(report: ModelDeprecationReport | null, today: string): string[] {
  const out = ['AI MODEL DEPRECATIONS'];
  if (!report) return [...out, 'The check failed, so nothing is known today.', ''];
  if (report.notices.length === 0) out.push('None of the models the site offers or uses is deprecated or retired.');
  for (const n of report.notices) {
    const days = n.shutdownDate ? Math.round((Date.parse(n.shutdownDate) - Date.parse(today)) / 86_400_000) : null;
    const what =
      n.state === 'unavailable'
        ? `not in ${n.provider}'s model list: retired, renamed or not open to the site's key`
        : n.state === 'retired'
          ? `retired by ${n.provider} on ${n.shutdownDate}`
          : `deprecated by ${n.provider}, shuts down ${n.shutdownDate}${days !== null ? ` (in ${days} days)` : ''}`;
    out.push(`- ${n.inUse ? '[IN USE] ' : ''}${n.model}: ${what}${n.replacement ? `; replacement ${n.replacement}` : ''}`);
  }
  if (report.notices.some((n) => n.inUse)) out.push('Models marked IN USE are picked in AI Model Control (Admin page) or used by the site\'s code; change them before they shut down.');
  if (report.failed.length > 0) out.push(`Couldn't check: ${report.failed.join('; ')}`);
  out.push('');
  return out;
}
