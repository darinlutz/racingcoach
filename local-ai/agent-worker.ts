// RacingCoach agent worker: claims jobs from the website and runs approved tools on this Mac
// (docs/agent-platform/OPERATIONS.md). No production database URL. HMAC purpose `agent`.
//
//   node local-ai/agent-worker.ts           poll until Ctrl+C
//   node local-ai/agent-worker.ts once      one heartbeat and at most one job
//   node local-ai/agent-worker.ts status    probe local tools, print JSON, exit
//   node local-ai/agent-worker.ts push-glb  attach the newest .blender-jobs GLB to a completed live job
//
// Settings from local-ai/.env (same file as the gateway).

import { execFile } from 'node:child_process';
import { setDefaultResultOrder } from 'node:dns';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statfsSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { freemem, hostname, tmpdir, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { signRequest } from '../src/lib/localAi/signing.ts';
import { parsePitReading, parseLandscapePlan, type LandscapeInputs } from '../src/lib/agentPlatform/landscapePlan.ts';
import { autonomousBlenderArgs, resolveApprovedBlenderScript, TEST_RENDER_QA } from '../src/lib/agentPlatform/blender.ts';
import {
  FIRST_CIRCUIT_ID,
  objectiveFromJob,
  planSceneOps,
  validateCircuitBuild,
  type MeasuredOutline,
} from '../src/lib/agentPlatform/sceneOps.ts';
import {
  DEFAULT_VISION_MODEL,
  loopShouldStop,
  toolAllowed,
  type AgentConfig,
  type JobStatus,
} from '../src/lib/agentPlatform/rules.ts';
import {
  evaluateAnnouncer,
  evaluateDirector,
  parseAnnouncerFixture,
  parseDirectorFixture,
} from '../src/lib/agentPlatform/broadcastEval.ts';
import { evaluateDriverDev, evaluateSetupEngineer, parseDriverFixture, parseSetupFixture } from '../src/lib/agentPlatform/coachPilot.ts';
import { evaluateStrategy, parseStrategyFixture } from '../src/lib/agentPlatform/strategyEval.ts';
import { evaluateModels, parseModelFixture } from '../src/lib/agentPlatform/modelEval.ts';
import { evaluatePerformance, parsePerformanceFixture } from '../src/lib/agentPlatform/performanceEval.ts';

const execFileAsync = promisify(execFile);
setDefaultResultOrder('ipv4first');
const here = dirname(fileURLToPath(import.meta.url));
const envFile = process.env.LOCAL_AI_ENV_FILE ?? join(here, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || line.trimStart().startsWith('#')) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
}

const env = (name: string, fallback: string) => process.env[name]?.trim() || fallback;
const secret = process.env.LOCAL_AI_SHARED_SECRET ?? '';
const serverId = env('LOCAL_AI_SERVER_ID', 'macbook-pro');
// Never inherit LOCAL_AI_HEARTBEAT_URL: that is the gateway's production heartbeat, a different path.
const site = env('AGENT_PLATFORM_SITE_URL', 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ollamaUrl = env('OLLAMA_URL', 'http://127.0.0.1:11434').replace(/\/+$/, '');
const blenderBin = env('BLENDER_BIN', '/Applications/Blender.app/Contents/MacOS/Blender');
const workerUrl = `${site}/api/local-ai/agent-worker`;
const VERSION = '0.11.0';
const TICK_OK_MS = 5_000;
const TICK_FAIL_START_MS = 15_000;
const TICK_FAIL_MAX_MS = 120_000;
let blenderBusy = false;
let blenderCurrent: { jobId: string; script: string; startedAt: number } | null = null;
let lastBlender: Record<string, unknown> | null = null;
let blenderCapsCache: { at: number; value: Record<string, unknown> } | null = null;
const blenderDir = join(here, 'blender');
const blenderPath = ['/usr/local/bin', '/opt/homebrew/bin', process.env.PATH, '/usr/bin:/bin'].filter(Boolean).join(':');
const blenderEnv = { ...process.env, PATH: blenderPath, NODE: process.execPath, PYTHONDONTWRITEBYTECODE: '1' };

const jobLabels = new Map<string, string>();
function logJob(jobId: string, outcome: string) {
  console.log(`${new Date().toISOString()} job ${jobId.slice(0, 8)} ${jobLabels.get(jobId) ?? ''} → ${outcome}`);
  jobLabels.delete(jobId);
}

async function signed(action: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  if (!secret || secret.length < 32) throw new Error('LOCAL_AI_SHARED_SECRET is missing or too short');
  const body = JSON.stringify({ serverId, action, ...extra });
  const path = '/api/local-ai/agent-worker';
  const response = await fetch(workerUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...signRequest(secret, 'agent', { method: 'POST', path, body }) },
    body,
    // A claim may carry satellite photos the site fetched and drew first (Set Curb Colors, a Rallycross surface)
    signal: AbortSignal.timeout(extra.glbBase64 || extra.artifacts || action === 'claim' ? 60_000 : 20_000),
  });
  const text = await response.text();
  const looksLikeHtml = /^\s*</.test(text);
  if (looksLikeHtml) {
    throw new Error(
      `worker API ${response.status} from ${workerUrl} returned a web page, not JSON. Set AGENT_PLATFORM_SITE_URL to the Next.js origin that serves /api/local-ai/agent-worker (https://racingcoach.app live, or http://127.0.0.1:3000 for npm run dev).`
    );
  }
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { error: text.slice(0, 200) };
  }
  if (!response.ok) throw new Error(`worker API ${response.status} ${workerUrl}: ${String(parsed.error ?? text.slice(0, 120))}`);
  // One line per finished job, so a quiet log means an empty queue rather than a stuck worker
  if (action === 'complete') logJob(String(extra.jobId), extra.awaitingApproval ? 'done, awaiting approval' : 'done');
  if (action === 'fail') logJob(String(extra.jobId), `failed: ${String(extra.error ?? '').slice(0, 200)}`);
  return parsed;
}

async function probe() {
  const disk = diskFree(here);
  const blender = await blenderInfo();
  const ollama = await ollamaInfo();
  const vision = await visionInfo(DEFAULT_VISION_MODEL);
  return {
    host: hostname(),
    agentVersion: VERSION,
    freeMemoryBytes: freemem(),
    totalMemoryBytes: totalmem(),
    freeDiskBytes: disk,
    blender,
    ollama,
    vision,
    // Models Ollama keeps loaded; the site decides busy from its own production calls (productionInferenceBusy)
    ollamaLoadedModels: ollama.available ? ollama.runningModels : 0,
    blenderBusy,
    blenderCurrent,
    lastBlender,
    runningAgents: blenderBusy ? 1 : 0,
  };
}

function diskFree(path: string): number | null {
  try {
    const stats = statfsSync(path);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

async function blenderInfo() {
  if (!existsSync(blenderBin)) return { available: false as const, error: `Blender not found at ${blenderBin}` };
  if (blenderCapsCache && Date.now() - blenderCapsCache.at < 5 * 60_000) {
    return blenderCapsCache.value;
  }
  try {
    const { stdout } = await execFileAsync(blenderBin, ['-b', '--factory-startup', '-noaudio', '--python-exit-code', '1', '-P', join(blenderDir, 'capabilities.py')], {
      timeout: 30_000,
      maxBuffer: 256 * 1024,
      cwd: tmpdir(),
      env: blenderEnv,
    });
    const line = stdout.split('\n').find((row) => row.startsWith('CAPS_JSON '));
    const caps = line ? (JSON.parse(line.slice('CAPS_JSON '.length)) as Record<string, unknown>) : {};
    const value = {
      available: true as const,
      bin: blenderBin,
      version: typeof caps.blender === 'string' ? `Blender ${caps.blender}` : 'Blender',
      python: caps.python ?? null,
      engines: caps.engines ?? null,
      devices: caps.devices ?? null,
      cyclesCompute: caps.cyclesCompute ?? null,
      metal: Boolean(caps.metal),
    };
    blenderCapsCache = { at: Date.now(), value };
    return value;
  } catch (error) {
    const { stdout } = await execFileAsync(blenderBin, ['--version'], {
      timeout: 15_000,
      maxBuffer: 64 * 1024,
      cwd: tmpdir(),
      env: blenderEnv,
    }).catch(() => ({ stdout: '' }));
    const version = stdout.split('\n')[0]?.trim() ?? '';
    const value = {
      available: Boolean(version),
      bin: blenderBin,
      version: version || null,
      error: error instanceof Error ? error.message : 'blender capabilities failed',
    };
    blenderCapsCache = { at: Date.now(), value };
    return value;
  }
}

async function ollamaInfo() {
  try {
    const tags = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(4000) });
    if (!tags.ok) return { available: false as const, error: `Ollama HTTP ${tags.status}` };
    const data = (await tags.json()) as { models?: { name: string }[] };
    const names = (data.models ?? []).map((m) => m.name);
    let runningModels = 0;
    try {
      const ps = await fetch(`${ollamaUrl}/api/ps`, { signal: AbortSignal.timeout(4000) });
      if (ps.ok) {
        const loaded = (await ps.json()) as { models?: unknown[] };
        runningModels = loaded.models?.length ?? 0;
      }
    } catch {
      runningModels = 0;
    }
    return { available: true as const, models: names, runningModels };
  } catch (error) {
    return { available: false as const, error: error instanceof Error ? error.message : 'ollama unreachable' };
  }
}

async function visionInfo(model: string) {
  try {
    const response = await fetch(`${ollamaUrl}/api/show`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: model }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { available: false as const, model, error: `HTTP ${response.status}` };
    const data = (await response.json()) as { capabilities?: string[]; details?: { parameter_size?: string } };
    return {
      available: Array.isArray(data.capabilities) && data.capabilities.includes('vision'),
      model,
      capabilities: data.capabilities ?? [],
      parameterSize: data.details?.parameter_size ?? null,
    };
  } catch (error) {
    return { available: false as const, model, error: error instanceof Error ? error.message : 'show failed' };
  }
}

type Job = {
  landscape?: Partial<LandscapeInputs> & { revision?: number; circuit?: string; name?: string };
  // Set Curb Colors: the corner photos and Qwen3-VL request the site prepared, or why it couldn't
  pitVision?: { error?: string; revision?: number; model?: string; system?: string; prompt?: string; images?: string[] };
  curbs?: { error?: string; name?: string; model?: string; system?: string; prompt?: string; images?: string[] };
  // Improve Track Surface on a Rallycross layout: ringed satellite photos round the lap, or why there are none
  dirt?: { error?: string; name?: string; model?: string; system?: string; prompt?: string; photos?: { pct: number; image: string }[] };
  // The circuit's real kerb colors for the Blender build
  curbColors?: [string, string];
  id: string;
  kind: string;
  status: JobStatus;
  objective: string;
  circuit: string | null;
  config: AgentConfig;
  payload: Record<string, unknown>;
  cancelRequested: boolean;
  approvalRequired: boolean;
  iteration: number;
  modelCalls: number;
  toolCalls: number;
  createdAt: string;
  startedAt: string | null;
};

async function runJob(job: Job, checkpoint: { step: string; state: unknown } | null) {
  const started = Date.parse(job.startedAt ?? job.createdAt);
  const usage = {
    iterations: checkpoint && typeof (checkpoint.state as { iterations?: number })?.iterations === 'number' ? (checkpoint.state as { iterations: number }).iterations : 0,
    startedAt: Number.isFinite(started) ? started : Date.now(),
    now: Date.now(),
    modelCalls: job.modelCalls,
    toolCalls: job.toolCalls,
    outputBytes: 0,
    artifactBytes: 0,
    repeatedFailures: 0,
    stalled: false,
    diminishingReturns: false,
    canceled: job.cancelRequested,
    config: job.config,
  };
  const findings: Record<string, unknown> = {};
  if (toolAllowed(job.config, 'probe_environment')) {
    findings.environment = await probe();
    usage.toolCalls += 1;
  }
  if (
    isBroadcastEvalJob(job) ||
    isAnnouncerEvalJob(job) ||
    isDriverJob(job) ||
    isSetupJob(job) ||
    isStrategyJob(job) ||
    isModelEvalJob(job) ||
    isPerformanceJob(job)
  ) {
    const pipeline = runEvalPipeline(job, findings, usage);
    await finish(job, findings, usage, pipeline);
    return;
  }
  const circuitJob = isCircuitJob(job);
  if (circuitJob) {
    const pipeline = await runCircuitPipeline(job, findings, usage);
    await finish(job, findings, usage, pipeline);
    return;
  }
  const script = job.payload.script;
  if (typeof script === 'string' && toolAllowed(job.config, 'blender_run')) {
    const qa = job.payload.qa === false ? false : typeof job.payload.qa === 'string' ? job.payload.qa : TEST_RENDER_QA;
    findings.blenderRun = await runApprovedBlender(job.id, script, qa);
    usage.toolCalls += 1;
    if (findings.blenderRun && typeof findings.blenderRun === 'object' && (findings.blenderRun as { qa?: unknown }).qa) usage.modelCalls += 1;
  }
  await finish(job, findings, usage, {
    note: findings.blenderRun
      ? 'Blender finished. QA findings are observations, not approval.'
      : job.kind === 'resourceProbe'
        ? 'Probe complete.'
        : `Agent kind ${job.kind} is registered; specialized tools for this kind are not enabled yet.`,
    fail: false,
  });
}

function isBroadcastEvalJob(job: Job): boolean {
  return job.kind === 'broadcastDirector' || job.payload.pipeline === 'broadcast';
}

function isAnnouncerEvalJob(job: Job): boolean {
  return job.kind === 'announcerEvaluation' || job.payload.pipeline === 'announcer';
}

function isDriverJob(job: Job): boolean {
  return job.kind === 'driverDevelopment' || job.payload.pipeline === 'driver';
}

function isSetupJob(job: Job): boolean {
  return job.kind === 'setupEngineer' || job.payload.pipeline === 'setup';
}

function isStrategyJob(job: Job): boolean {
  return job.kind === 'raceStrategy' || job.payload.pipeline === 'strategy';
}

function isModelEvalJob(job: Job): boolean {
  return job.kind === 'modelEvaluation' || job.payload.pipeline === 'model';
}

function isPerformanceJob(job: Job): boolean {
  return job.kind === 'performanceOptimization' || job.payload.pipeline === 'performance';
}

function isCircuitJob(job: Job): boolean {
  if (
    isBroadcastEvalJob(job) ||
    isAnnouncerEvalJob(job) ||
    isDriverJob(job) ||
    isSetupJob(job) ||
    isStrategyJob(job) ||
    isModelEvalJob(job) ||
    isPerformanceJob(job)
  )
    return false;
  if (typeof job.payload.script === 'string' && job.payload.script !== 'scene_ops.py') return false;
  if (job.payload.pipeline === 'circuit') return true;
  if (job.circuit === FIRST_CIRCUIT_ID) return true;
  return job.kind === 'geometryValidation' || job.kind === 'trackResearch';
}

function loadFixture(name: string): unknown {
  const path = join(here, '..', 'scripts', 'fixtures', name);
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function runEvalPipeline(
  job: Job,
  findings: Record<string, unknown>,
  usage: { iterations: number; toolCalls: number; now: number }
): { note: string; fail: boolean } {
  if (!toolAllowed(job.config, 'record_findings')) {
    return { note: 'record_findings is not allowed for this agent.', fail: true };
  }
  usage.now = Date.now();
  usage.iterations += 1;
  usage.toolCalls += 1;
  if (isAnnouncerEvalJob(job)) {
    const parsed = parseAnnouncerFixture(loadFixture('announcer-eval.json'));
    if ('error' in parsed) return { note: parsed.error, fail: true };
    const announcer = evaluateAnnouncer(parsed);
    findings.announcer = announcer;
    return {
      note: `Announcer evaluation ${announcer.metrics.scores.overall}/100 on held-out lines. Production instructions were not changed.`,
      fail: false,
    };
  }
  if (isDriverJob(job)) {
    const parsed = parseDriverFixture(loadFixture('driver-dev-eval.json'));
    if ('error' in parsed) return { note: parsed.error, fail: true };
    const driver = evaluateDriverDev(parsed);
    findings.driver = driver;
    return {
      note: `Driver Development ${driver.hypotheses.length} hypotheses from synthetic measured losses. Simulator and user memory were not written.`,
      fail: false,
    };
  }
  if (isSetupJob(job)) {
    const parsed = parseSetupFixture(loadFixture('setup-engineer-eval.json'));
    if ('error' in parsed) return { note: parsed.error, fail: true };
    const setup = evaluateSetupEngineer(parsed);
    findings.setup = setup;
    return {
      note: `Setup Engineer ${setup.kept.length} proposals kept, ${setup.rejected.length} rejected. Simulator and garage were not written.`,
      fail: false,
    };
  }
  if (isStrategyJob(job)) {
    const parsed = parseStrategyFixture(loadFixture('race-strategy-eval.json'));
    if ('error' in parsed) return { note: parsed.error, fail: true };
    const strategy = evaluateStrategy(parsed);
    findings.strategy = strategy;
    return {
      note: `Race Strategy ${strategy.score}/100 on held-out fuel and pit numbers. Live strategy was not changed.`,
      fail: false,
    };
  }
  if (isModelEvalJob(job)) {
    const parsed = parseModelFixture(loadFixture('model-eval.json'));
    if ('error' in parsed) return { note: parsed.error, fail: true };
    const models = evaluateModels(parsed);
    findings.models = models;
    return {
      note: `Model evaluation ${models.score}/100 on ${models.cases} held-out cases. Production routing was not changed and nothing was promoted.`,
      fail: false,
    };
  }
  if (isPerformanceJob(job)) {
    const parsed = parsePerformanceFixture(loadFixture('performance-eval.json'));
    if ('error' in parsed) return { note: parsed.error, fail: true };
    const performance = evaluatePerformance(parsed);
    findings.performance = performance;
    return {
      note: `Performance ${performance.measuredFps ?? 'n/a'} FPS from ${performance.samples} measured samples. Missing values were not invented.`,
      fail: false,
    };
  }
  const parsed = parseDirectorFixture(loadFixture('broadcast-director-eval.json'));
  if ('error' in parsed) return { note: parsed.error, fail: true };
  const director = evaluateDirector(parsed);
  findings.director = director;
  return {
    note: `Director evaluation ${director.score}/100 on ${director.ticks} held-out ticks. Camera proposals were not applied.`,
    fail: false,
  };
}

function loadRoadAtlantaOutline(): MeasuredOutline {
  const path = join(here, '..', 'scripts', 'fixtures', 'road-atlanta-outline.json');
  const data = JSON.parse(readFileSync(path, 'utf8')) as { trackKey?: string; points: [number, number][]; alts?: number[] };
  return { trackKey: data.trackKey, points: data.points, alts: data.alts };
}

async function inspectSatellite(photo: NonNullable<Job['curbs']>, runtimeMs: number, temperature = 0.1) {
  const response = await fetch(`${ollamaUrl}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(Math.min(180_000, runtimeMs)),
    body: JSON.stringify({
      model: photo.model, stream: false, format: 'json', options: { temperature, num_predict: 200 },
      messages: [{ role: 'system', content: photo.system ?? '' }, { role: 'user', content: photo.prompt ?? '', images: photo.images }],
    }),
  });
  if (!response.ok) throw new Error(`Ollama ${photo.model} answered ${response.status}`);
  return String((await response.json())?.message?.content ?? '');
}

// Set Curb Colors: Qwen3-VL on this Mac looks at the satellite photos of the circuit's tightest corners and names the
// curbs' two paint colors. The site reads the answer and makes it a Track Studio draft for an Admin to approve.
async function detectCurbColors(
  job: Job,
  findings: Record<string, unknown>,
  usage: { iterations: number; toolCalls: number; modelCalls: number; now: number }
): Promise<{ note: string; fail: boolean }> {
  const curbs = job.curbs!;
  if (curbs.error || !curbs.images?.length || !curbs.model) return { note: curbs.error ?? 'No satellite photos of this circuit.', fail: true };
  if (usage.modelCalls >= job.config.maxModelCalls) return { note: 'Model call budget exhausted before curb detection.', fail: true };
  usage.modelCalls++;
  try {
    findings.curbAnswer = await inspectSatellite(curbs, job.config.maxRuntimeMs);
  } catch (error) {
    return { note: `Curb detection failed: ${error instanceof Error ? error.message : 'Ollama unreachable'}`, fail: true };
  }
  await signed('checkpoint', { jobId: job.id, step: 'curbs', state: { objective: 'curbs', photos: curbs.images.length },
    iteration: ++usage.iterations, modelCalls: usage.modelCalls, toolCalls: ++usage.toolCalls });
  return { note: `Curb colors read from ${curbs.images.length} satellite photos of ${curbs.name ?? job.circuit}.`, fail: false };
}

// Improve Track Surface on a Rallycross layout: Qwen3-VL on this Mac says, photo by photo, whether the track inside the
// red ring is paved or dirt. The site turns the readings into dirt sections in a Track Studio draft (dirtDetect.ts).
async function detectDirtSurface(
  job: Job,
  findings: Record<string, unknown>,
  usage: { iterations: number; toolCalls: number; modelCalls: number; now: number }
): Promise<{ note: string; fail: boolean }> {
  const dirt = job.dirt!;
  if (dirt.error || !dirt.photos?.length || !dirt.model) return { note: dirt.error ?? 'No satellite photos of this circuit.', fail: true };
  const answers: { pct: number; answer: string }[] = [];
  for (const [index, photo] of dirt.photos.entries()) {
    if (usage.modelCalls >= job.config.maxModelCalls) break;
    // Twenty vision calls can outlast the job's lease
    if (index > 0 && index % 5 === 0) await signed('renew', { jobId: job.id }).catch(() => {});
    usage.modelCalls++;
    try {
      const response = await fetch(`${ollamaUrl}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(Math.min(120_000, job.config.maxRuntimeMs)),
        body: JSON.stringify({
          model: dirt.model, stream: false, format: 'json', options: { temperature: 0.1, num_predict: 80 },
          messages: [{ role: 'system', content: dirt.system ?? '' }, { role: 'user', content: dirt.prompt ?? '', images: [photo.image] }],
        }),
      });
      if (!response.ok) {
        const text = await response.text();
        if (response.status === 404) return { note: `${dirt.model} isn't installed on this Mac (ollama pull ${dirt.model}).`, fail: true };
        answers.push({ pct: photo.pct, answer: `error ${response.status}: ${text.slice(0, 80)}` });
        continue;
      }
      answers.push({ pct: photo.pct, answer: String((await response.json())?.message?.content ?? '') });
    } catch (error) {
      answers.push({ pct: photo.pct, answer: `error: ${error instanceof Error ? error.message : 'Ollama unreachable'}` });
    }
  }
  findings.dirtAnswers = answers;
  await signed('checkpoint', { jobId: job.id, step: 'surface', state: { objective: 'surface', photos: dirt.photos.length, answers: answers.length },
    iteration: ++usage.iterations, modelCalls: usage.modelCalls, toolCalls: ++usage.toolCalls });
  return { note: `Track surface read from ${answers.length} satellite photos of ${dirt.name ?? job.circuit}.`, fail: false };
}

async function runCircuitPipeline(
  job: Job,
  findings: Record<string, unknown>,
  usage: { iterations: number; toolCalls: number; modelCalls: number; now: number }
): Promise<{ note: string; fail: boolean }> {
  const objective = objectiveFromJob(job.objective, job.payload);
  if (job.dirt) return detectDirtSurface(job, findings, usage);
  if (job.curbs) return detectCurbColors(job, findings, usage);
  if (job.landscape) {
    if (!toolAllowed(job.config, 'geometry_validate')) return { note: 'Enable geometry validation for this job.', fail: true };
    if (job.pitVision) {
      const photo = job.pitVision;
      if (photo.error || !photo.images?.length) return { note: photo.error ?? 'No pit road photo available.', fail: true };
      if (usage.modelCalls >= job.config.maxModelCalls) return { note: 'Model call budget exhausted before pit inspection.', fail: true };
      usage.modelCalls++;
      try {
        const answer = JSON.parse(await inspectSatellite(photo, job.config.maxRuntimeMs, 0));
        const reading = parsePitReading({ ...answer, revision: photo.revision });
        if (!reading || (photo.images.length > 1 && !reading.secondaryPitRoad)) throw new Error('Unusable pit shape reading.');
        findings.pitReading = reading;
      } catch (error) {
        return { note: `Pit inspection failed: ${error instanceof Error ? error.message : 'Ollama unavailable'}`, fail: true };
      }
    }
    if (['vegetation', 'terrain', 'visual', 'complete'].includes(objective) && usage.modelCalls < job.config.maxModelCalls) {
      usage.modelCalls++;
      try {
        const response = await fetch(`${ollamaUrl}/api/generate`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(Math.min(60000, job.config.maxRuntimeMs)),
          body: JSON.stringify({
            model: job.config.languageModel, stream: false, format: 'json', options: { num_predict: 180 },
            prompt: `Plan a bounded ${objective} improvement at ${job.landscape.name ?? job.circuit ?? 'this circuit'}. Current Studio settings: ${JSON.stringify(job.landscape)}.
            The woodland mask and USGS elevation grid are fixed. Preserve road clearance. Avoid excessive foliage or exaggerated hills.
            Return JSON integers densityIncrease (15–80 trees/ha), coverIncrease (5–20 percentage points), detailIncrease (1–2 contour levels, max level 3).
            Return all three, only the requested layers are applied. Operator preferences: ${job.config.instructions}`,
          }),
        });
        if (response.ok) findings.landscapePlan = parseLandscapePlan(JSON.parse((await response.json()).response));
      } catch { /* The server uses bounded geometry rules when local inference is unavailable. */ }
    }
    await signed('checkpoint', { jobId: job.id, step: 'landscape', state: { objective, base: job.landscape },
      iteration: ++usage.iterations, modelCalls: usage.modelCalls, toolCalls: ++usage.toolCalls });
    return { note: 'Build and measure the proposed Studio landscape.', fail: false };
  }
  // Build Initial Environment and Validate Circuit run the approved Blender script on Road Atlanta's bundled
  // measured outline. Never build Road Atlanta in another circuit's name.
  if (job.circuit && job.circuit !== FIRST_CIRCUIT_ID) {
    return { note: `${objective} uses Road Atlanta's bundled Blender reference and is not available for ${job.circuit}.`, fail: true };
  }
  const planned = planSceneOps(objective, loadRoadAtlantaOutline(), job.curbColors);
  if ('error' in planned) return { note: planned.error, fail: true };
  findings.research = { circuit: planned.circuit, trackKey: planned.trackKey, notes: planned.notes, sources: planned.centerline.source };
  findings.scenePlan = planned;
  usage.toolCalls += 1;
  usage.iterations += 1;
  usage.now = Date.now();
  await signed('checkpoint', {
    jobId: job.id,
    step: 'researched',
    state: { iterations: usage.iterations, findings: { research: findings.research, objective } },
    iteration: usage.iterations,
    toolCalls: usage.toolCalls,
    modelCalls: usage.modelCalls,
  });
  if (job.kind === 'trackResearch' || planned.skipBlender || !toolAllowed(job.config, 'blender_run')) {
    const geometry = validateCircuitBuild({ ...planned, skipBlender: true }, null);
    findings.geometry = geometry;
    usage.toolCalls += 1;
    return {
      note: planned.skipBlender
        ? 'Validation only: measured centerline and width checked. No Blender draft (Track Studio remains the publish gate).'
        : 'Research recorded measured Road Atlanta sources. Construction skipped for this agent kind.',
      fail: !geometry.ok,
    };
  }
  const scenePath = join(tmpdir(), `agent-scene-${job.id}.json`);
  writeFileSync(scenePath, JSON.stringify(planned));
  try {
    findings.blenderRun = await runApprovedBlender(job.id, 'scene_ops.py', planned.qa, { scenePath, timeoutSec: 180 });
  } finally {
    try {
      unlinkSync(scenePath);
    } catch {
      /* tmp */
    }
  }
  usage.toolCalls += 1;
  if (findings.blenderRun && typeof findings.blenderRun === 'object' && (findings.blenderRun as { qa?: unknown }).qa) usage.modelCalls += 1;
  const geometry = validateCircuitBuild(planned, findings.blenderRun as Record<string, unknown>);
  findings.geometry = geometry;
  usage.toolCalls += 1;
  usage.iterations += 1;
  usage.now = Date.now();
  await signed('checkpoint', {
    jobId: job.id,
    step: 'constructed',
    state: { iterations: usage.iterations, geometry },
    iteration: usage.iterations,
    toolCalls: usage.toolCalls,
    modelCalls: usage.modelCalls,
  });
  if (!geometry.ok) {
    return { note: `Geometry blocked this draft: ${geometry.blockers.join('; ')}`, fail: true };
  }
  return {
    note: 'Draft Road Atlanta scene built from the measured outline. QA issues are observations. Track Studio remains the publish gate.',
    fail: false,
  };
}

async function finish(
  job: Job,
  findings: Record<string, unknown>,
  usage: { iterations: number; toolCalls: number; modelCalls: number; now: number; startedAt: number; outputBytes: number; artifactBytes: number; repeatedFailures: number; stalled: boolean; diminishingReturns: boolean; canceled: boolean; config: AgentConfig },
  outcome: { note: string; fail: boolean }
) {
  usage.iterations += 1;
  usage.now = Date.now();
  const stop = loopShouldStop(usage);
  if (outcome.fail) {
    await signed('fail', { jobId: job.id, error: outcome.note, result: { findings, circuit: job.circuit } });
    return;
  }
  if (job.kind !== 'driverDevelopment' && job.kind !== 'setupEngineer') {
    findings.sharedNote = {
      scope: job.circuit ? 'circuit' : 'shared',
      key: job.circuit ? `circuit:${job.circuit}` : `kind:${job.kind}`,
      body: outcome.note,
      confidence: 0.5,
    };
  }
  const artifacts = artifactsFrom(findings);
  if (stop.stop) {
    await signed('complete', { jobId: job.id, result: { stop: stop.reason, findings, note: outcome.note }, awaitingApproval: job.approvalRequired, artifacts });
    await pushGlb(artifacts);
    return;
  }
  await signed('complete', {
    jobId: job.id,
    result: { findings, circuit: job.circuit, note: outcome.note, draft: true },
    awaitingApproval: job.approvalRequired,
    artifacts,
  });
  await pushGlb(artifacts);
}

function finishBlender(script: string, stdout: string, stderr: string, fallback = 'blender_run failed') {
  const line = stdout.trim().split('\n').at(-1) ?? '';
  try {
    const result = JSON.parse(line) as Record<string, unknown>;
    lastBlender = { ...result, script, finishedAt: Date.now(), durationMs: Date.now() - (blenderCurrent?.startedAt ?? Date.now()) };
    return result;
  } catch {
    const failed = { ok: false, error: (stderr.trim() || line || fallback).slice(0, 500) };
    lastBlender = failed;
    return failed;
  }
}

function readGlbBase64(path: string): string | undefined {
  try {
    const buf = readFileSync(path);
    if (buf.length >= 12 && buf.length <= 8_000_000 && buf.subarray(0, 4).toString() === 'glTF') return buf.toString('base64');
  } catch {
    /* missing draft */
  }
}

function artifactsFrom(findings: Record<string, unknown>): { kind: string; path: string; sha256?: string; bytes?: number; glbBase64?: string }[] {
  const run = findings.blenderRun as { job?: string; images?: string[]; sha256?: string; bytes?: number } | undefined;
  if (!run?.job) return [];
  const items: { kind: string; path: string; sha256?: string; bytes?: number; glbBase64?: string }[] = [
    { kind: 'blender-job', path: run.job, sha256: run.sha256, bytes: run.bytes },
  ];
  for (const name of run.images ?? []) items.push({ kind: 'preview', path: `${run.job}/${name}` });
  const glbPath = `${run.job}/asset.glb`;
  items.push({ kind: 'glb', path: glbPath, sha256: run.sha256, bytes: run.bytes });
  return items;
}

async function pushGlb(artifacts: { kind: string; path: string; sha256?: string }[]) {
  const glb = artifacts.find((item) => item.kind === 'glb' && item.path && item.sha256);
  const glbBase64 = glb ? readGlbBase64(glb.path) : undefined;
  if (!glb?.sha256 || !glbBase64) return;
  try {
    await signed('artifact', { sha256: glb.sha256, glbBase64 });
  } catch (error) {
    console.error('GLB attach skipped:', error instanceof Error ? error.message : error);
  }
}

function latestGlbPath(): string | null {
  const root = join(here, '..', '.blender-jobs');
  if (!existsSync(root)) return null;
  let best: { path: string; mtime: number } | null = null;
  for (const name of readdirSync(root)) {
    const path = join(root, name, 'asset.glb');
    try {
      const st = statSync(path);
      if (st.isFile() && (!best || st.mtimeMs > best.mtime)) best = { path, mtime: st.mtimeMs };
    } catch {
      /* skip */
    }
  }
  return best?.path ?? null;
}

async function runApprovedBlender(
  jobId: string,
  script: string,
  qa: string | false,
  extra: { scenePath?: string; timeoutSec?: number } = {}
) {
  const resolved = resolveApprovedBlenderScript(blenderDir, script);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  if (!existsSync(resolved.path)) return { ok: false, error: `Approved script missing: ${script}` };
  const args = autonomousBlenderArgs({
    runPy: join(blenderDir, 'run.py'),
    scriptPath: resolved.path,
    timeoutSec: extra.timeoutSec ?? 90,
    qa,
    scenePath: extra.scenePath,
  });
  blenderBusy = true;
  blenderCurrent = { jobId, script, startedAt: Date.now() };
  const renew = setInterval(() => {
    void signed('renew', { jobId }).catch(() => {});
  }, 30_000);
  try {
    const { stdout, stderr } = await execFileAsync('python3', args, {
      cwd: tmpdir(),
      timeout: 400_000,
      maxBuffer: 2 * 1024 * 1024,
      env: blenderEnv,
    });
    return finishBlender(script, stdout, stderr);
  } catch (error) {
    const stdout = error && typeof error === 'object' && 'stdout' in error && typeof error.stdout === 'string' ? error.stdout : '';
    const stderr = error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : '';
    return finishBlender(script, stdout, stderr, error instanceof Error ? error.message : 'blender_run failed');
  } finally {
    clearInterval(renew);
    blenderBusy = false;
    blenderCurrent = null;
  }
}

async function tick(): Promise<boolean> {
  const resources = await probe();
  await signed('heartbeat', { sentAt: Date.now(), agentVersion: VERSION, resources, blender: resources.blender, ollama: resources.ollama, vision: resources.vision });
  const claimed = await signed('claim', { resources });
  const job = claimed.job as Job | null;
  if (!job) return false;
  jobLabels.set(job.id, `[${job.objective.slice(0, 80)}]`);
  console.log(`${new Date().toISOString()} job ${job.id.slice(0, 8)} [${job.objective.slice(0, 80)}] claimed`);
  try {
    await runJob(job, (claimed.checkpoint as { step: string; state: unknown } | null) ?? null);
  } catch (error) {
    await signed('fail', { jobId: job.id, error: error instanceof Error ? error.message : 'failed' }).catch(() => {});
  }
  return true;
}

const command = process.argv[2] ?? 'run';
if (command === 'status') {
  probe().then((p) => {
    console.log(JSON.stringify(p, null, 2));
  });
} else if (command === 'push-glb') {
  const path = process.argv[3] || latestGlbPath();
  const glbBase64 = path ? readGlbBase64(path) : undefined;
  if (!path || !glbBase64) {
    console.error('No Circuit Factory asset.glb under .blender-jobs');
    process.exitCode = 1;
  } else {
    const sha256 = createHash('sha256').update(readFileSync(path)).digest('hex');
    signed('artifact', { sha256, glbBase64 })
      .then((result) => {
        console.log(JSON.stringify({ path, sha256, ...result }));
      })
      .catch((error) => {
        console.error(error);
        process.exitCode = 1;
      });
  }
} else if (command === 'once') {
  tick()
    .then((ran) => {
      console.log(ran ? 'ran one job' : 'no job');
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
} else {
  console.log(`Agent worker ${VERSION} → ${workerUrl} as ${serverId}`);
  let waitMs = TICK_OK_MS;
  const loop = async () => {
    try {
      await tick();
      waitMs = TICK_OK_MS;
    } catch (error) {
      waitMs = waitMs === TICK_OK_MS ? TICK_FAIL_START_MS : Math.min(TICK_FAIL_MAX_MS, waitMs * 2);
      const detail = error instanceof Error
        ? error.cause instanceof Error
          ? `${error.message}: ${error.cause.message}`
          : error.message
        : String(error);
      console.error('tick failed:', detail, `(retry in ${waitMs / 1000}s)`);
    }
    setTimeout(loop, waitMs);
  };
  void loop();
}
