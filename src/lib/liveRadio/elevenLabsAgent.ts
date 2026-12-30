import { elevenLabsApiKey } from '../elevenLabs';
import { assertMeteredServicesOn } from '../meteredServices';

// The ElevenLabs Agents Platform calls Live Radio makes from the server (docs/live-radio.md), with the site's ElevenLabs
// API key, which never reaches a browser:
// - a conversation token for one WebRTC conversation with the Race Engineer agent
//   (GET /v1/convai/conversation/token; its answer also names the conversation, so the server ties it to the account
//   before the browser ever connects),
// - the agent's configuration, read only, for the Admin page's checks (GET /v1/convai/agents/{id}),
// - a finished conversation's own duration and cost, to reconcile usage (GET /v1/convai/conversations/{id}).
// Nothing here changes the agent: its settings are the owner's to change in the ElevenLabs dashboard.

const API = 'https://api.elevenlabs.io/v1/convai';
const TIMEOUT_MS = 8_000;

export class LiveRadioUnavailableError extends Error {
  constructor(readonly reason: 'notConfigured' | 'provider', message: string) {
    super(message);
    this.name = 'LiveRadioUnavailableError';
  }
}

// The agent to talk to: ELEVENLABS_RACE_ENGINEER_AGENT_ID
export function raceEngineerAgentId(): string | null {
  const id = process.env.ELEVENLABS_RACE_ENGINEER_AGENT_ID?.trim();
  return id && /^agent_[A-Za-z0-9]{10,64}$/.test(id) ? id : null;
}

export const liveRadioConfigured = () => Boolean(raceEngineerAgentId() && elevenLabsApiKey());

function credentials(): { agentId: string; key: string } {
  const agentId = raceEngineerAgentId();
  const key = elevenLabsApiKey();
  if (!agentId || !key) throw new LiveRadioUnavailableError('notConfigured', 'ELEVENLABS_RACE_ENGINEER_AGENT_ID or the ElevenLabs API key is not set');
  return { agentId, key };
}

async function call(path: string, key: string): Promise<Response> {
  return fetch(`${API}${path}`, { headers: { 'xi-api-key': key }, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
}

// The conversation a token is for, from the room it names (as ElevenLabs' own client reads it), when the answer doesn't
// say: without it a session's usage could never be checked with ElevenLabs
export function conversationInToken(token: string): string | null {
  try {
    const claims = Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8');
    return claims.match(/conv_[A-Za-z0-9]{8,64}/)?.[0] ?? null;
  } catch {
    return null;
  }
}

// One conversation's token. participant_name is the session's own ID, never the driver's name or email address
export async function conversationToken(sessionId: string): Promise<{ token: string; conversationId: string | null; agentId: string; ms: number }> {
  await assertMeteredServicesOn();
  const { agentId, key } = credentials();
  const started = Date.now();
  const params = new URLSearchParams({ agent_id: agentId, participant_name: `rc-${sessionId.slice(0, 8)}` });
  const response = await call(`/conversation/token?${params}`, key);
  if (!response.ok) {
    // The body can name the agent or the account, never the key; it's logged without the request's headers
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw new LiveRadioUnavailableError('provider', `ElevenLabs conversation token: HTTP ${response.status} ${detail}`);
  }
  const body = (await response.json()) as { token?: unknown; conversation_id?: unknown };
  if (typeof body.token !== 'string' || !body.token) throw new LiveRadioUnavailableError('provider', 'ElevenLabs conversation token: no token in the answer');
  return {
    token: body.token,
    conversationId: typeof body.conversation_id === 'string' ? body.conversation_id : conversationInToken(body.token),
    agentId,
    ms: Date.now() - started,
  };
}

// state: done (its duration and cost are final), running (still open), processing (over, not written up yet), or
// notFound (never connected)
export type ConversationUsage = { state: 'done' | 'running' | 'processing' | 'notFound'; seconds: number | null; cost: number | null };

// A conversation's state, duration and cost as ElevenLabs recorded them; null when it can't be read
export async function conversationUsage(conversationId: string): Promise<ConversationUsage | null> {
  const key = elevenLabsApiKey();
  if (!key || !/^conv_[A-Za-z0-9]{8,64}$/.test(conversationId)) return null;
  const response = await call(`/conversations/${encodeURIComponent(conversationId)}`, key);
  if (response.status === 404) return { state: 'notFound', seconds: null, cost: null };
  if (!response.ok) return null;
  const body = (await response.json()) as { status?: unknown; metadata?: { call_duration_secs?: unknown; cost?: unknown } };
  const status = body.status;
  const state = status === 'done' || status === 'failed' ? 'done' : status === 'initiated' || status === 'in-progress' ? 'running' : 'processing';
  const seconds = body.metadata?.call_duration_secs;
  const cost = body.metadata?.cost;
  return { state, seconds: typeof seconds === 'number' ? seconds : null, cost: typeof cost === 'number' ? cost : null };
}

// What the Admin page checks about the agent: the settings Live Radio depends on, nothing else (docs/live-radio.md,
// Required ElevenLabs agent settings)
export type AgentCheck = {
  agentId: string;
  name: string | null;
  language: string | null;
  llm: string | null;
  ttsModel: string | null;
  authEnabled: boolean;
  maxDurationSeconds: number | null;
  recordsVoice: boolean | null;
  retentionDays: number | null;
  clientTools: string[];
  durationOverrideAllowed: boolean;
};

export async function checkAgent(): Promise<AgentCheck> {
  const { agentId, key } = credentials();
  const response = await call(`/agents/${encodeURIComponent(agentId)}`, key);
  if (!response.ok) throw new LiveRadioUnavailableError('provider', `ElevenLabs agent: HTTP ${response.status}`);
  // The answer's shape is ElevenLabs'; every field is read defensively
  const a = (await response.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const config = a.conversation_config ?? {};
  const prompt = config.agent?.prompt ?? {};
  const platform = a.platform_settings ?? {};
  const tools: unknown[] = Array.isArray(prompt.tools) ? prompt.tools : [];
  return {
    agentId,
    name: typeof a.name === 'string' ? a.name : null,
    language: config.agent?.language ?? null,
    llm: prompt.custom_llm ? 'custom' : (prompt.llm ?? null),
    ttsModel: config.tts?.model_id ?? null,
    authEnabled: platform.auth?.enable_auth === true,
    maxDurationSeconds: typeof config.conversation?.max_duration_seconds === 'number' ? config.conversation.max_duration_seconds : null,
    recordsVoice: typeof platform.privacy?.record_voice === 'boolean' ? platform.privacy.record_voice : null,
    retentionDays: typeof platform.privacy?.retention_days === 'number' ? platform.privacy.retention_days : null,
    clientTools: tools
      .filter((t): t is { type: string; name: string } => typeof t === 'object' && t !== null && (t as { type?: unknown }).type === 'client')
      .map((t) => t.name),
    durationOverrideAllowed: platform.overrides?.conversation_config_override?.conversation?.max_duration_seconds === true,
  };
}
