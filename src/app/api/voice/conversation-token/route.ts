import { NextResponse } from 'next/server';
import { getCoachVoice } from '@/lib/coachVoice';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { connectContext } from '@/lib/liveRadio/context';
import { checkAgent, conversationToken, liveRadioConfigured, LiveRadioUnavailableError, raceEngineerAgentId } from '@/lib/liveRadio/elevenLabsAgent';
import { HEARTBEAT_SECONDS, radioEntitlement, radioTier } from '@/lib/liveRadio/rules';
import { RADIO_MODES, type RadioMode } from '@/lib/liveRadio/settings';
import { readRadioSnapshot } from '@/lib/liveRadio/snapshot';
import { abandonSession, attachConversation, getLiveRadioSettings, settleSessions, startSession, usedSecondsThisMonth } from '@/lib/liveRadio/store';
import { markRadioActive } from '@/lib/liveRadio/presence';
import { CONSULT_TOOL, RADIO_TOOL_NAMES, VISUAL_COACHING_TOOL } from '@/lib/liveRadio/tools';
import { visualCoachingEntitlement } from '@/lib/visualCoaching/entitlements';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';
import { ownMemoriesForRadio } from '@/lib/memory/userMemory';
import { getCurrentUser } from '@/lib/session';
import { getInCarCoachInstructions } from '@/lib/users';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { getUnits } from '@/lib/unitsServer';

// POST /api/voice/conversation-token { mode }: one connection of RacingCoach Live Radio (docs/live-radio.md). Checks
// the signed-in account may use the radio and has minutes left this month, counts the connection against its AI limit
// (feature liveRadio), ends any other open radio session of the account, then asks ElevenLabs for a conversation token
// for the Race Engineer agent with the server's API key. The browser gets the single-use token (never the key), the
// session's ID for its heartbeats and tools, the longest the session may run, and the context to send the agent first.

const NO_STORE = { 'Cache-Control': 'no-store' };

// The agent's configuration (its client tools and longest conversation), read at most every 5 minutes: the context
// says whether to call the tools, and the tab renews a conversation the agent's own limit ends. A failed read means none.
const AGENT_CHECK_MS = 5 * 60_000;
type AgentFacts = { tools: string[]; maxSeconds: number | null };
const agentCache = globalThis as unknown as { liveRadioAgentFacts?: { at: number; facts: Promise<AgentFacts> } };

function agentFacts(): Promise<AgentFacts> {
  const now = Date.now();
  const cached = agentCache.liveRadioAgentFacts;
  if (cached && now - cached.at < AGENT_CHECK_MS) return cached.facts;
  const facts = checkAgent()
    .then((check) => ({ tools: check.clientTools, maxSeconds: check.maxDurationSeconds }))
    .catch((error) => {
      console.warn('Live Radio: could not read the agent’s configuration:', error instanceof Error ? error.message : error);
      return { tools: [] as string[], maxSeconds: null };
    });
  agentCache.liveRadioAgentFacts = { at: now, facts };
  return facts;
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  const language = await getLanguage(user);
  const text = getDictionary(language).liveRadio;
  if (!user) return NextResponse.json({ error: text.api.logIn }, { status: 401, headers: NO_STORE });

  let limit: AiRateLimit | null = null;
  let sessionId: string | null = null;
  try {
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => ({}));
    await settleSessions(user.id);
    const [settings, aiOn, used] = await Promise.all([getLiveRadioSettings(), getEnableAiFeatures(), usedSecondsThisMonth(user.id)]);
    const mode: RadioMode = RADIO_MODES.includes(body?.mode) ? body.mode : settings.defaultMode;
    const entitlement = radioEntitlement(user, settings, aiOn, used);
    if (!entitlement.allowed) {
      return NextResponse.json(
        { error: text.refusals[entitlement.reason], code: entitlement.reason, remainingSeconds: entitlement.remainingSeconds, monthlySeconds: entitlement.monthlySeconds },
        { status: 403, headers: NO_STORE }
      );
    }
    if (!liveRadioConfigured()) {
      return NextResponse.json({ error: text.refusals.notConfigured, code: 'notConfigured' }, { status: 503, headers: NO_STORE });
    }

    limit = await aiRateLimit(request, 'liveRadio', user);
    if (limit.response) return limit.response;

    sessionId = await startSession({
      userId: user.id,
      agentId: raceEngineerAgentId() ?? '',
      tier: radioTier(user.membershipLevel),
      mode,
      maxSeconds: entitlement.sessionSeconds,
    });
    const units = await getUnits(user);
    // The driver's own memories, coach instructions and pronunciations, by the session's user (never the request), so
    // the engineer knows and respects them; none of them may fail the connection
    const [token, agent, { engineer }, memories, instructions, pronunciations] = await Promise.all([
      conversationToken(sessionId),
      agentFacts(),
      readRadioSnapshot(user.id, units),
      ownMemoriesForRadio(user.id),
      getInCarCoachInstructions(user.id).catch(() => ''),
      getCoachVoice(user.id)
        .then((voice) => voice.pronunciations)
        .catch(() => []),
    ]);
    const tools = agent.tools;
    await attachConversation(user.id, sessionId, token.conversationId);
    const toolsAvailable = RADIO_TOOL_NAMES.some((name) => tools.includes(name));
    const consultAvailable = tools.includes(CONSULT_TOOL.name);
    // Visual Coaching is Admins only (docs/visual-coaching.md)
    const visualCoachingAvailable = tools.includes(VISUAL_COACHING_TOOL.name) && (await visualCoachingEntitlement(user)).entitlement.coach;
    // From now the collector's own voices (the In-Car AI Coach, the in-session debrief, weather alerts and Driver
    // Radio's engineer) hold while this radio is open, so the driver hears one engineer (src/lib/liveRadio/presence.ts)
    markRadioActive(user.id);
    return NextResponse.json(
      {
        sessionId,
        conversationToken: token.token,
        conversationId: token.conversationId,
        tokenMs: token.ms,
        mode,
        maxSeconds: entitlement.sessionSeconds,
        remainingSeconds: entitlement.remainingSeconds,
        monthlySeconds: entitlement.monthlySeconds,
        heartbeatSeconds: HEARTBEAT_SECONDS,
        contextIntervalSeconds: settings.contextIntervalSeconds,
        // Sent to ElevenLabs as the conversation's own maximum only when the agent's Security tab allows it
        maxDurationOverride: settings.durationOverrideEnabled ? entitlement.sessionSeconds : null,
        agentMaxSeconds: agent.maxSeconds,
        toolsAvailable,
        agentTools: tools.filter(
          (name) => RADIO_TOOL_NAMES.includes(name) || name === CONSULT_TOOL.name || (visualCoachingAvailable && name === VISUAL_COACHING_TOOL.name)
        ),
        consultAvailable,
        context: connectContext({
          firstName: user.userName.split(/\s+/)[0] || user.userName,
          language,
          units,
          engineer,
          toolsAvailable,
          consultAvailable,
          visualCoachingAvailable,
          renewal: body?.renewal === true,
          memories,
          instructions: instructions ?? '',
          pronunciations,
        }),
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    if (sessionId) await abandonSession(user.id, sessionId).catch(() => {});
    await limit?.refund();
    if (error instanceof LiveRadioUnavailableError) {
      console.error('Live Radio token error:', error.message);
      return NextResponse.json({ error: text.refusals[error.reason], code: error.reason }, { status: 503, headers: NO_STORE });
    }
    console.error('Live Radio token error:', error);
    return NextResponse.json({ error: text.refusals.failed, code: 'failed' }, { status: 502, headers: NO_STORE });
  }
}
