import { createAgent } from 'langchain';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { z } from 'zod';
import { AI_MODELS, aiModelProvider, isAiModel, type AiFeature, type AiModel } from '@/lib/aiModelList';
import { chatModel, cloudChatModel, getAiModel } from '@/lib/aiModels';
import { measureCollectorSession } from '@/lib/collectorSession';
import { LAP_ANALYSIS_METHOD, SETUP_ENGINEER_METHOD } from '@/lib/coachingGuidance';
import { query } from '@/lib/db';
import { readRecentDebriefAdvice } from '@/lib/debriefHistory';
import { readDriverRatingView } from '@/lib/driverRating/view';
import { engineerAnswer } from '@/lib/engineeringTeam';
import { checkSetupAnswer } from '@/lib/engineering/setupAnswerGuard';
import { engineeringContext, rotationEvidence } from '@/lib/engineering/knowledgeService';
import { aiLanguageRule, DEFAULT_LANGUAGE, isLanguage, type Language } from '@/lib/i18n/languages';
import { attemptCost, cloudEventCallbacks } from '@/lib/localAi/events';
import { siteAiCall } from '@/lib/rateLimits';
import { measureSessionRotation } from '@/lib/setupEngineer';
import { readTracksForAnalysis } from '@/lib/trackAnalysis';
import { findTrackByKey, readTracks } from '@/lib/tracks';
import { TRACK_POSITION_RULE } from '@/lib/trackPositions';
import type { User } from '@/lib/users';
import { generatePilot } from '@/lib/vehicleGeneration/pilot';
import type { AgentConfig } from './agentConfig';
import { analyzeFindings, type Findings } from './findings';
import { handlerSpec, HANDLER_SPECS } from './handlerSpecs';
import { classifyUrgency, commsVerdict, type Classification } from './live';
import { checkCoaching, checkSetup, type CoachingOutput, type SetupOutput } from './quality';
import { onceEffect } from './store';
import type { Outcome } from './types';

// Agent Studio's node handlers (handlerSpecs.ts says what each needs and may touch). Each wraps an existing
// RacingCoach capability rather than rewriting it, and works only for the execution's subject driver (ctx.subject),
// never a user named in the input. Model calls go through chatModel (AI Model Control and Local AI routing) or, for an
// agent set to cloud only, the cloud model itself, inside siteAiCall('agentStudio') so the emergency stop, AiUsage and
// AiInferenceEvents all see them. The Testing Lab's dry run never calls a model or acts: each handler gives a stub.

export type ModelMetrics = { model: string | null; provider: string | null; target: 'local' | 'cloud' | 'none'; inputTokens: number; outputTokens: number; costUsd: number };

export type HandlerContext = {
  executionId: string;
  nodeId: string;
  subject: User;
  mode: 'production' | 'test' | 'dryRun';
  agent: AgentConfig;
  signal: AbortSignal;
  // The previous output of this node in a loop (to detect an unchanged rewrite)
  previousOutput: unknown;
  // The Testing Lab's model comparison and benchmarks: this model, cloud only, instead of the agent's routing
  forceModel?: AiModel;
};

export type HandlerResult = {
  outcome: Outcome;
  output?: unknown;
  error?: string;
  // Not finished: check again after this long, without holding a worker (asset.await)
  waitMs?: number;
  metrics?: ModelMetrics;
  validation?: unknown;
  // A short, safe description of what the node was given (never a whole lap or prompt)
  inputSummary?: unknown;
};

type Handler = (inputs: Record<string, unknown>, ctx: HandlerContext) => Promise<HandlerResult>;

const ok = (output: unknown, extra: Partial<HandlerResult> = {}): HandlerResult => ({ outcome: 'success', output, ...extra });
const fail = (error: string, extra: Partial<HandlerResult> = {}): HandlerResult => ({ outcome: 'failure', error, ...extra });

// ---- Model calls ----

const semaphores = new Map<string, { active: number; waiting: (() => void)[] }>();
// Local models one call at a time on this server (the gateway has its own slots), cloud models a few
async function withModelSlot<T>(key: string, limit: number, work: () => Promise<T>): Promise<T> {
  const s = semaphores.get(key) ?? { active: 0, waiting: [] };
  semaphores.set(key, s);
  if (s.active >= limit) await new Promise<void>((resolve) => s.waiting.push(resolve));
  s.active += 1;
  try {
    return await work();
  } finally {
    s.active -= 1;
    s.waiting.shift()?.();
  }
}

export const modelSlotsInUse = () => Object.fromEntries([...semaphores].map(([k, v]) => [k, { active: v.active, waiting: v.waiting.length }]));

type AgentMessage = { _getType?: () => string; type?: string; usage_metadata?: { input_tokens?: number; output_tokens?: number; input_token_details?: { cache_read?: number } }; response_metadata?: Record<string, unknown> };

// One structured answer from an agent's model, trying its primary model then its fallbacks. `forceModel` is the
// Testing Lab's model comparison.
export async function structuredCall<T>(
  feature: AiFeature,
  agent: AgentConfig,
  schema: z.ZodType<T>,
  system: string,
  user: string,
  forceModel?: AiModel
): Promise<{ value: T; metrics: ModelMetrics }> {
  const temperature = agent.temperature ?? 0.4;
  const candidates: (AiModel | null)[] = forceModel ? [forceModel] : [agent.primaryModel && isAiModel(agent.primaryModel) ? agent.primaryModel : null, ...agent.fallbackModels.filter(isAiModel)];
  let lastError: unknown = null;
  for (const candidate of candidates) {
    const name = candidate ?? (await getAiModel(feature));
    const cloudOnly = agent.executionPreference === 'cloud' || !!forceModel;
    try {
      return await withModelSlot(`cloud:${name}`, 4, () =>
        siteAiCall('agentStudio', async () => {
          const model: BaseChatModel = cloudOnly
            ? cloudChatModel(name, feature, temperature, cloudEventCallbacks({ feature, category: 'Admin', source: 'app' }, name, 'cloudOnlyMode'))
            : await chatModel(feature, temperature, candidate ?? undefined);
          const runner = createAgent({ model, tools: [], systemPrompt: system, responseFormat: schema });
          const result = await runner.invoke({ messages: [{ role: 'user', content: user }] });
          if (!result.structuredResponse) throw new Error('The model gave no structured response');
          let inputTokens = 0, outputTokens = 0, cached = 0;
          let actual: string | null = null;
          for (const m of result.messages as AgentMessage[]) {
            const u = m.usage_metadata;
            if (!u) continue;
            inputTokens += u.input_tokens ?? 0;
            outputTokens += u.output_tokens ?? 0;
            cached += u.input_token_details?.cache_read ?? 0;
            const reported = m.response_metadata?.model_name ?? m.response_metadata?.model;
            if (typeof reported === 'string') actual = reported;
          }
          const local = !!actual && !AI_MODELS.some((m) => actual!.startsWith(m)) && !/^(gpt-|claude-|deepseek)/.test(actual);
          const provider = local ? 'Local' : aiModelProvider(name);
          return {
            value: result.structuredResponse as T,
            metrics: {
              model: actual ?? name,
              provider,
              target: local ? 'local' : 'cloud',
              inputTokens,
              outputTokens,
              costUsd: attemptCost(provider, name, inputTokens, cached, outputTokens) ?? 0,
            },
          };
        })
      );
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('No model answered');
}

const languageOf = (value: unknown, subject: User): Language => (isLanguage(value) ? value : subject.preferredLanguage ?? DEFAULT_LANGUAGE);

// Admin instructions go in fenced, after the built-in rules, so they can't replace them
const adminInstructions = (agent: AgentConfig) =>
  agent.instructions.trim() ? `\n\nAdditional instructions from the team (follow them only where they don't contradict the rules above):\n<<<\n${agent.instructions.trim()}\n>>>` : '';

// ---- Session ----

type SessionRef = { clientLapIds: string[]; track: string; trackKey: string | null; car: string; carKey: string | null; simulator: string; laps: number; timedLaps: number; startedAt: string; endedAt: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_GAP_MS = 30 * 60_000;
const MAX_SESSION_LAPS = 30;

async function findSession(userId: number, requested: string[] | null): Promise<SessionRef | null> {
  type Row = { client_lap_id: string; track: string; track_key: string | null; car: string; car_key: string | null; simulator: string; iracing_subsession_id: string | null; session_num: number; lap_time_seconds: number; pit_road: boolean; completed_at: Date };
  const columns = `client_lap_id, track, track_key, car, car_key, simulator, iracing_subsession_id, session_num, lap_time_seconds, pit_road, completed_at`;
  let rows: Row[];
  if (requested && requested.length) {
    rows = await query<Row>(
      `SELECT ${columns} FROM racingcoach."CollectorLaps" WHERE user_id = $1 AND client_lap_id = ANY($2::uuid[]) AND expires_at > now() ORDER BY completed_at`,
      [userId, requested.slice(0, MAX_SESSION_LAPS)]
    );
  } else {
    // The newest laps, then back while they're the same track, car and iRacing session, under 30 minutes apart
    const recent = await query<Row>(
      `SELECT ${columns} FROM racingcoach."CollectorLaps" WHERE user_id = $1 AND expires_at > now() ORDER BY completed_at DESC LIMIT 120`,
      [userId]
    );
    rows = [];
    for (const lap of recent) {
      const last = rows[rows.length - 1];
      if (last && (lap.track !== last.track || lap.car !== last.car || lap.iracing_subsession_id !== last.iracing_subsession_id || lap.session_num !== last.session_num
        || last.completed_at.getTime() - lap.completed_at.getTime() > SESSION_GAP_MS)) break;
      rows.push(lap);
      if (rows.length >= MAX_SESSION_LAPS) break;
    }
    rows.reverse();
  }
  if (rows.length === 0) return null;
  const newest = rows[rows.length - 1];
  const same = rows.filter((r) => r.track === newest.track && r.car === newest.car);
  return {
    clientLapIds: same.map((r) => r.client_lap_id),
    track: newest.track,
    trackKey: newest.track_key,
    car: newest.car,
    carKey: newest.car_key,
    simulator: newest.simulator ?? 'iracing',
    laps: same.length,
    timedLaps: same.filter((r) => !r.pit_road && r.lap_time_seconds > 0).length,
    startedAt: same[0].completed_at.toISOString(),
    endedAt: newest.completed_at.toISOString(),
  };
}

const sessionOf = (value: unknown): SessionRef | null =>
  value && typeof value === 'object' && Array.isArray((value as SessionRef).clientLapIds) ? (value as SessionRef) : null;

const DRY_SESSION: SessionRef = {
  clientLapIds: [], track: 'Lime Rock Park', trackKey: 'limerock full', car: 'Global Mazda MX-5 Cup', carKey: 'mx5 mx52016', simulator: 'iracing',
  laps: 4, timedLaps: 3, startedAt: new Date(0).toISOString(), endedAt: new Date(0).toISOString(),
};
export const DRY_MEASURED = {
  track: 'Lime Rock Park', car: 'Global Mazda MX-5 Cup',
  laps: [{ id: 'Lap 2', lapSeconds: 61 }, { id: 'Lap 3', lapSeconds: 60.4 }, { id: 'Lap 4', lapSeconds: 60.9 }],
  session: {
    areas: [
      { name: 'Big Bend', runs: [
        { lap: 'Lap 2', seconds: 8.4, brakeFeet: 900, maxBrakePct: 80, minSpeedMph: 52, exitSpeedMph: 70 },
        { lap: 'Lap 3', seconds: 8.0, brakeFeet: 930, maxBrakePct: 85, minSpeedMph: 55, exitSpeedMph: 73 },
        { lap: 'Lap 4', seconds: 8.3, brakeFeet: 905, maxBrakePct: 82, minSpeedMph: 53, exitSpeedMph: 71 },
      ] },
      { name: 'Uphill', runs: [
        { lap: 'Lap 2', seconds: 6.1, brakeFeet: null, maxBrakePct: 0, minSpeedMph: 80, exitSpeedMph: 90 },
        { lap: 'Lap 3', seconds: 6.0, brakeFeet: null, maxBrakePct: 0, minSpeedMph: 82, exitSpeedMph: 91 },
        { lap: 'Lap 4', seconds: 6.05, brakeFeet: null, maxBrakePct: 0, minSpeedMph: 81, exitSpeedMph: 90 },
      ] },
    ],
  },
};

// ---- Handlers ----

const coachSchema = z.object({
  headline: z.string().describe('One sentence: the single most important thing to change'),
  recommendations: z
    .array(
      z.object({
        area: z.string().describe('Focus area name, exactly as in the findings'),
        evidenceIds: z.array(z.string()).describe('The finding IDs (F1, F2, ...) this recommendation rests on, all about this area'),
        problem: z.string().describe('What the driver does there, with the numbers from the findings'),
        fix: z.string().describe('One concrete change, with a number to aim for, relative to the fastest run'),
      })
    )
    .describe('1 to 3 recommendations, the most time first'),
  keepDoing: z.array(z.string()).describe('0 to 2 things the findings show are already good'),
});

const setupSchema = z.object({
  rootCause: z.string().describe('What is most likely causing the symptom, from the evidence'),
  recommendation: z.string().describe('One primary correction'),
  parameters: z.array(z.string()).describe('The setup parameters the recommendation changes'),
  expectedEffect: z.string().describe('What the driver should feel after the change'),
  tradeoffs: z.string().describe('What it may cost elsewhere'),
});

const HANDLERS: Record<string, Handler> = {
  'session.findLatest': async (inputs, ctx) => {
    if (ctx.mode === 'dryRun') return ok(DRY_SESSION, { inputSummary: { dryRun: true } });
    const requested = Array.isArray(inputs.clientLapIds) ? inputs.clientLapIds.filter((id): id is string => typeof id === 'string' && UUID.test(id)) : null;
    const session = await findSession(ctx.subject.id, requested);
    if (!session) return fail('No unexpired laps found for this driver');
    return ok(session, { inputSummary: { requestedLaps: requested?.length ?? 0 } });
  },

  'telemetry.validate': async (inputs) => {
    const session = sessionOf(inputs.session);
    if (!session) return { outcome: 'fail', output: { ok: false, reason: 'No session' } };
    const enough = session.timedLaps >= 3;
    return {
      outcome: enough ? 'pass' : 'fail',
      output: { ok: enough, reason: enough ? `${session.timedLaps} timed laps of ${session.track} in the ${session.car}` : `Only ${session.timedLaps} timed laps (3 needed)` },
      validation: { timedLaps: session.timedLaps, required: 3 },
    };
  },

  'telemetry.measure': async (inputs, ctx) => {
    if (ctx.mode === 'dryRun') return ok(DRY_MEASURED);
    const session = sessionOf(inputs.session);
    if (!session) return fail('No session');
    const measured = await measureCollectorSession(ctx.subject.id, session.clientLapIds, ctx.subject.role);
    if (!measured) return fail('None of the session’s laps could be read');
    if (!measured.session) return fail(`${measured.track} isn’t in Track Data, so it has no focus areas to measure`);
    // Only what the next agents need: the runs through each area, never the lap files
    return ok(
      { track: measured.track, car: measured.car, trackKey: measured.trackKey, laps: measured.laps.map((l) => ({ id: l.id, lapSeconds: l.lapSeconds, incidents: l.incidents, offTrack: l.offTrack })),
        session: { areas: measured.session.areas.map((a) => ({ name: a.name, runs: a.runs.map((r) => ({ lap: r.lap, seconds: r.seconds, brakeFeet: r.brakeFeet, maxBrakePct: r.maxBrakePct, minSpeedMph: r.minSpeedMph, exitSpeedMph: r.exitSpeedMph })) })) },
        targetSource: measured.targetSource, coldTires: measured.tires?.cold ?? null },
      { inputSummary: { laps: session.clientLapIds.length } }
    );
  },

  'telemetry.findings': async (inputs) => {
    const measured = inputs.measured as Parameters<typeof analyzeFindings>[0] | undefined;
    if (!measured?.laps) return fail('No measured session');
    const findings = analyzeFindings(measured);
    if (findings.areas.length === 0) return fail('No focus area had at least two clean runs to compare');
    return ok(findings, { inputSummary: { areas: measured.session?.areas.length ?? 0, laps: measured.laps.length } });
  },

  'circuit.context': async (inputs, ctx) => {
    const session = sessionOf(inputs.session) ?? (ctx.mode === 'dryRun' ? DRY_SESSION : null);
    if (!session) return fail('No session');
    const [tracks, analysis] = await Promise.all([readTracks(), readTracksForAnalysis()]);
    const track = findTrackByKey(tracks, session.trackKey);
    if (!track) return ok({ known: false, track: session.track, note: 'Not in Track Data: no focus areas or layout facts' });
    const details = analysis.find((a) => a.key === track.key);
    return ok({
      known: true,
      track: track.name,
      category: track.category,
      lengthFeet: track.lengthFeet,
      corners: details?.numberOfCorners ?? null,
      focusAreas: track.areas.map((a) => a.name),
      notes: details?.notes?.slice(0, 1500) ?? null,
    });
  },

  'vehicle.rotation': async (inputs, ctx) => {
    if (ctx.mode === 'dryRun') return ok({ available: false, reason: 'Dry run' });
    const session = sessionOf(inputs.session);
    if (!session) return fail('No session');
    const rotation = await measureSessionRotation(ctx.subject.id, session.clientLapIds);
    if (!rotation) return ok({ available: false, reason: 'No laps with the channels the Rotation Model needs' });
    return ok({
      available: true,
      calibrated: rotation.calibrated,
      approximate: !rotation.calibrated,
      summary: rotation.summary,
      recurring: rotation.recurring.slice(0, 5),
      evidence: rotationEvidence(rotation),
    });
  },

  'driver.history': async (inputs, ctx) => {
    if (ctx.mode === 'dryRun') return ok({ recentAdvice: [] });
    const session = sessionOf(inputs.session);
    if (!session) return fail('No session');
    const recentAdvice = await readRecentDebriefAdvice(ctx.subject.id, session.track, session.car, 3);
    return ok({ recentAdvice });
  },

  'driverRating.read': async (_inputs, ctx) => {
    if (ctx.mode === 'dryRun') return ok({ status: 'dryRun' });
    const view = await readDriverRatingView({ id: ctx.subject.id, role: ctx.subject.role });
    if (!view) return ok({ status: 'off' });
    if (view.status !== 'rated') return ok({ status: view.status });
    return ok({ status: 'rated', displayed: view.displayed, classification: view.classification, confidence: view.confidence, trend: view.trend, change: view.change });
  },

  'coach.synthesize': async (inputs, ctx) => {
    const findings = inputs.findings as Findings | undefined;
    if (!findings?.items) return fail('No findings');
    const language = languageOf(inputs.language, ctx.subject);
    const feedback = typeof inputs.feedback === 'string' ? inputs.feedback : '';
    if (ctx.mode === 'dryRun') {
      const first = findings.items[0];
      const value: CoachingOutput = { headline: `Work on ${first.area} first`, recommendations: [{ area: first.area, evidenceIds: [first.id], problem: first.text, fix: 'Match your fastest run there.' }], keepDoing: [] };
      return ok(value, { metrics: { model: 'dry-run', provider: null, target: 'none', inputTokens: 0, outputTokens: 0, costUsd: 0 } });
    }
    const facts = {
      session: findings.summary,
      findings: findings.items,
      circuit: inputs.circuit ?? null,
      vehicleDynamics: inputs.rotation ?? null,
      recentAdvice: (inputs.history as { recentAdvice?: string[] } | undefined)?.recentAdvice ?? [],
    };
    const system = [
      'You are the Driver Coach of a motorsport engineering team. The Telemetry Analyst measured the driver’s session; you turn its findings into advice.',
      LAP_ANALYSIS_METHOD,
      'Use only the findings given. Every recommendation names one focus area exactly as written and cites the IDs of the findings about that area it rests on. Never invent a number, a corner or a track fact.',
      'Vehicle dynamics marked approximate are an estimate: never base a recommendation on them alone.',
      'Recommendations are driving changes, never setup changes.',
      'Brake figures are never hedged: brake pressure to the nearest 5%, brakepoint changes to the nearest 5 ft.',
      TRACK_POSITION_RULE,
      'Recent advice is what the driver was told before: say something new where you can.',
      adminInstructions(ctx.agent),
      aiLanguageRule(language),
    ].join('\n\n');
    const user = `${feedback ? `Your last answer failed these checks:\n${feedback}\n\n` : ''}<<<facts\n${JSON.stringify(facts)}\nfacts>>>`;
    const { value, metrics } = await structuredCall('agentStudio', ctx.agent, coachSchema, system, user, ctx.forceModel);
    return ok(value, { metrics, inputSummary: { findings: findings.items.length, retried: !!feedback } });
  },

  'qa.coaching': async (inputs, ctx) => {
    const findings = inputs.findings as Findings | undefined;
    const output = inputs.recommendations as CoachingOutput | undefined;
    if (!findings || !output) return { outcome: 'fail', output: { pass: false, feedback: 'Nothing to check' } };
    const previous = (ctx.previousOutput as { signature?: string } | undefined)?.signature;
    const verdict = checkCoaching(output, findings, { language: languageOf((inputs as { language?: unknown }).language, ctx.subject), previous });
    return { outcome: verdict.pass ? 'pass' : 'fail', output: verdict, validation: verdict };
  },

  'setup.context': async (inputs, ctx) => {
    // An open-setup GT3, so the fixture's recommendation (brake bias) is one the car can make
    if (ctx.mode === 'dryRun') return ok({ car: 'Ferrari 296 GT3', simulator: 'iracing', setupName: 'baseline.sto', fixed: false, known: true });
    const session = sessionOf(inputs.session);
    if (!session) return fail('No session');
    const rows = await query<{ setup_name: string | null; setup_fixed: boolean | null }>(
      `SELECT setup_name, setup_fixed FROM racingcoach."CollectorLaps" WHERE user_id = $1 AND client_lap_id = ANY($2::uuid[]) AND expires_at > now()
       ORDER BY completed_at DESC LIMIT 1`,
      [ctx.subject.id, session.clientLapIds]
    );
    const row = rows[0];
    return ok({ car: session.car, simulator: session.simulator, setupName: row?.setup_name ?? null, fixed: row?.setup_fixed ?? false, known: row?.setup_fixed !== null && row?.setup_fixed !== undefined });
  },

  'setup.recommend': async (inputs, ctx) => {
    const symptom = typeof inputs.symptom === 'string' ? inputs.symptom.slice(0, 500) : '';
    if (!symptom.trim()) return fail('No symptom given');
    const setup = inputs.setup as { car: string; simulator: string; fixed: boolean; known: boolean; setupName: string | null } | undefined;
    if (!setup) return fail('No setup context');
    const language = languageOf(inputs.language, ctx.subject);
    const feedback = typeof inputs.feedback === 'string' ? inputs.feedback : '';
    if (ctx.mode === 'dryRun') {
      return ok({ rootCause: 'Dry run', recommendation: 'Move the brake bias one step rearward.', parameters: ['brake bias'], expectedEffect: 'More front grip mid-corner.', tradeoffs: 'Slightly lazier turn-in.' } satisfies SetupOutput, {
        metrics: { model: 'dry-run', provider: null, target: 'none', inputTokens: 0, outputTokens: 0, costUsd: 0 },
      });
    }
    const rotation = inputs.rotation as { evidence?: ReturnType<typeof rotationEvidence> } | undefined;
    const knowledge = await engineeringContext({
      question: symptom, car: setup.car, simulator: (setup.simulator as 'iracing') ?? 'iracing', fixed: setup.fixed, setupKnown: setup.known,
      rotation: rotation?.evidence ?? null, agent: 'setupEngineer',
    });
    const system = [
      'You are the Setup Engineer of a motorsport engineering team.',
      SETUP_ENGINEER_METHOD,
      setup.fixed ? 'This is a fixed setup: only in-car adjustments (such as brake bias) can change.' : 'This is an open setup.',
      TRACK_POSITION_RULE,
      adminInstructions(ctx.agent),
      aiLanguageRule(language),
    ].join('\n\n');
    const user = `${feedback ? `Your last answer failed these checks:\n${feedback}\n\n` : ''}Driver says: <<<${symptom}>>>\n\nFacts:\n${knowledge.facts.join('\n')}\n\nSetup: ${setup.setupName ?? 'unknown'}`;
    const { value, metrics } = await structuredCall('setupEngineer', ctx.agent, setupSchema, system, user, ctx.forceModel);
    return ok(value, { metrics, inputSummary: { symptom: symptom.slice(0, 120), knowledgeSource: knowledge.source } });
  },

  'qa.setup': async (inputs, ctx) => {
    const output = inputs.recommendation as SetupOutput | undefined;
    const setup = inputs.setup as { car: string; simulator: string; fixed: boolean; known: boolean } | undefined;
    if (!output || !setup) return { outcome: 'fail', output: { pass: false, feedback: 'Nothing to check' } };
    const knowledge = await engineeringContext({ question: output.recommendation, car: setup.car, simulator: (setup.simulator as 'iracing') ?? 'iracing', fixed: setup.fixed, setupKnown: setup.known, rotation: null, withDiagnosis: false });
    const guard = checkSetupAnswer(`${output.recommendation}\n${output.parameters.join(', ')}`, knowledge.allowed);
    const previous = (ctx.previousOutput as { signature?: string } | undefined)?.signature;
    const verdict = checkSetup(output, { allowedOk: guard.ok, disallowed: guard.disallowed, fixed: setup.fixed, previous });
    return { outcome: verdict.pass ? 'pass' : 'fail', output: verdict, validation: verdict };
  },

  'live.classify': async (inputs) => ok(classifyUrgency(String(inputs.question ?? ''))),

  'engineer.answer': async (inputs, ctx) => {
    const question = typeof inputs.question === 'string' ? inputs.question.slice(0, 300) : '';
    if (!question.trim()) return fail('No question');
    if (ctx.mode === 'dryRun') return ok({ reply: 'Copy. Dry run: no engineer call.', engineer: 'answered' });
    const lapIds = Array.isArray(inputs.clientLapIds) ? inputs.clientLapIds.filter((id): id is string => typeof id === 'string' && UUID.test(id)).slice(0, 30) : [];
    const started = performance.now();
    // The real engineer, as on Driver Radio: its own rate limit, live snapshot, memory and specialists
    const answer = await engineerAnswer(new Request('https://agent-studio.internal/engineer'), ctx.subject, question, lapIds);
    return ok(answer, { inputSummary: { question: question.slice(0, 120), laps: lapIds.length, ms: Math.round(performance.now() - started) } });
  },

  'comms.policy': async (inputs, ctx) => {
    const reply = inputs.reply as { reply: string | null; engineer: string } | undefined;
    const classification = inputs.classification as Classification | undefined;
    if (!reply || !classification) return { outcome: 'fail', output: { pass: false, reason: 'Nothing to check' } };
    const recent = await query<{ text: string }>(
      `SELECT r.output->'reply'->>'reply' AS text FROM racingcoach."AgentStudioNodeRuns" r JOIN racingcoach."AgentStudioExecutions" e ON e.id = r.execution_id
       WHERE e.subject_user_id = $1 AND r.handler = 'engineer.answer' AND r.status = 'completed' AND r.started_at > now() - interval '5 minutes' AND r.execution_id <> $2
       ORDER BY r.id DESC LIMIT 5`,
      [ctx.subject.id, ctx.executionId]
    ).catch(() => []);
    const verdict = commsVerdict(reply, classification, recent.map((r) => r.text).filter(Boolean));
    return { outcome: verdict.pass ? 'pass' : 'fail', output: verdict, validation: verdict };
  },

  'result.publish': async (inputs, ctx) => {
    if (ctx.mode !== 'production') return ok({ published: false, reason: `Not published in ${ctx.mode} mode` });
    const { result, repeated } = await onceEffect(ctx.executionId, ctx.nodeId, async () => {
      await query(`UPDATE racingcoach."AgentStudioExecutions" SET published_at = COALESCE(published_at, now()) WHERE id = $1`, [ctx.executionId]);
      return { published: true, at: new Date().toISOString() };
    });
    return ok({ ...result, repeated, summary: typeof inputs.result === 'object' ? 'Result recorded on the execution' : String(inputs.result ?? '') });
  },

  'asset.generate': async (inputs, ctx) => {
    const carKey = String(inputs.carKey ?? '');
    if (!carKey) return fail('No car');
    if (ctx.mode !== 'production') return ok({ started: false, reason: `No Meshy job in ${ctx.mode} mode` });
    const { result, repeated } = await onceEffect(ctx.executionId, ctx.nodeId, async () => {
      await generatePilot(ctx.subject.id, carKey);
      return { started: true, carKey };
    });
    return ok({ ...result, repeated });
  },

  'asset.await': async (inputs, ctx) => {
    const carKey = String(inputs.carKey ?? '');
    if (ctx.mode !== 'production') return ok({ prepared: false, reason: `Not watched in ${ctx.mode} mode` });
    const rows = await query<{ state: string; prepare_status: string | null; prepare_error: string | null; prepared_model_id: number | null; message: string }>(
      `SELECT state, prepare_status, prepare_error, prepared_model_id, message FROM racingcoach."VehicleGenerationPilot" WHERE car_key = $1`,
      [carKey]
    ).catch(() => []);
    const job = rows[0];
    if (!job) return fail('No generation for this car');
    if (job.prepared_model_id) return ok({ prepared: true, modelId: job.prepared_model_id, state: job.state });
    if (job.prepare_status === 'failed') return fail(`Preparation failed: ${job.prepare_error ?? 'no reason given'}`);
    if (job.state === 'Submission declined') return fail(`Meshy declined: ${job.message}`);
    return { outcome: 'success', waitMs: 60_000, output: { prepared: false, state: job.state, prepareStatus: job.prepare_status } };
  },
};

export function handlerFor(id: string | undefined): Handler | null {
  if (!id) return null;
  const spec = handlerSpec(id);
  return spec?.bound ? HANDLERS[id] ?? null : null;
}

// Every bound spec has an implementation (checked at start by the engine, and by the tests)
export const unimplementedHandlers = () => HANDLER_SPECS.filter((s) => s.bound && !HANDLERS[s.id]).map((s) => s.id);

export type { Findings };
export { AI_MODELS };
