import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { AGENTS, settingsSchema } from '../../src/lib/carEnhancement/contracts.ts';
import { checkGlb } from '../../src/lib/carModels/glb.ts';
import { path, sign } from './auth.ts';
import { inspectImages, jsonResponse, models, pickModel, planEnhancement, refine } from './ai.ts';
import { artifacts, blender, capabilities, limits, modelPattern, readArtifact, validateSource, type Event } from './runner.ts';

const jobSchema = z.object({
  jobId: z.number().int().positive(), token: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  agents: z.array(z.enum(AGENTS)).min(1), settings: settingsSchema, matrix: z.array(z.number()).length(16),
  anchors: z.unknown(), iteration: z.number().int().min(0).max(5).default(0),
});
type Job = z.infer<typeof jobSchema>;
type Payload = Record<string, unknown>;

export function client(site: string, secret: string, workerId: string) {
  const url = new URL(path, site);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
    throw new Error('CAR_ENHANCEMENT_SITE_URL requires HTTPS outside loopback');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(workerId)) throw new Error('Invalid CAR_WORKER_ID');
  sign(Buffer.alloc(0), secret);
  return async (action: string, payload: Payload, signal: AbortSignal) => {
    signal.throwIfAborted();
    const body = Buffer.from(JSON.stringify({ ...payload, action, workerId }));
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', ...sign(body, secret) },
      body: new Uint8Array(body.buffer, body.byteOffset, body.length),
      signal: AbortSignal.any([signal, AbortSignal.timeout(['source','artifact'].includes(action) ? 120000 : 20000)]),
    });
    return jsonResponse(response, action === 'source' ? 56 << 20 : 2 << 20);
  };
}
type Client = ReturnType<typeof client>;

const prefix = 'rc-car-' + process.getuid?.() + '-';
export async function cleanupInterrupted(root: string) {
  for (const item of await readdir(root, { withFileTypes: true })) {
    if (!item.isDirectory() || !item.name.startsWith(prefix)) continue;
    const match = /^(\d+)-[a-zA-Z0-9]{6}$/.exec(item.name.slice(prefix.length));
    if (!match) continue;
    try { process.kill(Number(match[1]), 0); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') await rm(join(root, item.name), { recursive: true, force: true });
    }
  }
}

async function iteration(job: Job, send: Client, dir: string, signal: AbortSignal,
  machine: Payload, deadline: number, previous?: number) {
  const { agents, settings, matrix, anchors } = job;
  const start = Date.now();
  async function emit(event: Event) {
    if (agents.some(a => a === event.agent)) {
      console.log(job.jobId, event.agent, event.status, event.progress);
      if ((await send('progress', event, signal)).canceled) throw new Error('Job canceled');
    }
  }
  const status = (agent: string, state: Event['status'], message: string, output?: unknown) =>
    emit({ agent, status: state, progress: state === 'running' ? 0 : 100, message, output });
  await status('director', 'running', 'Verifying source and planning selected operations');
  const bytes = Buffer.from((await send('source', {}, signal)).data, 'base64');
  const source = validateSource(bytes, job.sha256);
  await writeFile(join(dir, 'source.glb'), bytes, { flag: 'wx', mode: 0o400 });

  const model = pickModel(settings.model);
  const advice = agents.includes('director') && model
    ? await planEnhancement(model, bytes, agents, signal).catch(() => undefined) : undefined;
  signal.throwIfAborted();
  const plan = { operations: agents, source, advice, planning: advice ? 'AI-assisted' : 'Deterministic plan. AI planning unavailable or disabled.' };
  await status('director', 'running', plan.planning, plan);
  const result = await blender(dir, {
    agents, settings, matrix, anchors, sha256: job.sha256,
    forceCPU: process.env.CAR_FORCE_CPU === '1',
  }, signal, emit);
  const names = await artifacts(dir);
  const validation = result.validation;
  for (const name of names) {
    const data = await readArtifact(dir, name);
    if (modelPattern.test(name) && !checkGlb(data).ok) {
      validation.passed = false;
      validation.errors.push(name + ' failed the site GLB compatibility check');
      continue;
    }
    await send('artifact', { name, data: data.toString('base64') }, signal);
  }
  let vision: Awaited<ReturnType<typeof inspectImages>> | undefined;
  if (agents.includes('vision')) {
    if (model && settings.vision) {
      await status('vision', 'running', 'Reviewing paired renders with ' + model.name);
      vision = await inspectImages(model, dir, names, settings, previous, signal).catch(() => undefined);
      signal.throwIfAborted();
    }
    if (vision) {
      vision.advance = vision.advance && validation.passed && !vision.critical;
      await status('vision', 'completed', 'Subjective visual score ' + vision.overall + '/100', vision);
    } else {
      const warning = !settings.vision ? 'Visual review disabled' : !model ? 'No allowed vision model configured'
        : 'Visual review unavailable. Check model availability, paired renders and structured output.';
      validation.warnings.push(warning);
      await status('vision', 'skipped', warning);
    }
  }
  const decision = refine(settings, agents, vision, validation.passed, job.iteration, previous, (deadline - Date.now()) / 1000);
  await status('refine', 'completed', decision.reason, decision);
  const summary = validation.passed ? decision.reason : 'Resolve validation errors before release';
  await status('director', 'completed', summary, { plan, summary });
  const report = { ...result, plan, vision, refinement: decision, summary, worker: machine,
    durationMs: Date.now() - start, iteration: job.iteration, sourceHash: job.sha256 };
  if (decision.settings) {
    const { job: next } = await send('next', { report, settings: decision.settings }, signal);
    if (next) return { job: jobSchema.parse(next), previous: vision!.overall };
  } else await send('finish', { report }, signal);
}

export async function processJob(raw: unknown, api: Client, machine: Payload, stop: AbortSignal,
  root = tmpdir(), pulseMs = 5000) {
  let job = jobSchema.parse(raw);
  const deadline = Date.now() + limits.budget * 1000;
  const budget = AbortSignal.timeout(limits.budget * 1000);
  let previous: number | undefined;
  for (;;) {
    const { jobId, token } = job;
    const send: Client = (action, payload, signal) => api(action, { ...payload, jobId, token }, signal);
    const lease = new AbortController();
    const signal = AbortSignal.any([lease.signal, stop, budget]);
    let polling = false;
    const pulse = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        if ((await send('pulse', {}, signal)).canceled) lease.abort(new Error('Job canceled'));
      } catch { lease.abort(new Error('Worker lease unavailable')); }
      finally { polling = false; }
    }, pulseMs);
    const dir = await mkdtemp(join(await realpath(root), prefix + process.pid + '-'));
    try {
      const next = await iteration(job, send, dir, signal, machine, deadline, previous);
      if (!next) return;
      if (next.job.sha256 !== job.sha256 || job.iteration >= job.settings.maxIterations)
        throw new Error('Invalid refinement chain');
      job = { ...next.job, iteration: job.iteration + 1 };
      previous = next.previous;
    } catch (error) {
      // Leave interrupted or lost leases to server-side recovery. Never replay a claim or next.
      if (stop.aborted || lease.signal.aborted) return;
      const message = budget.aborted ? 'Processing budget exceeded' :
        error instanceof Error ? error.message.slice(0, 400) : 'Processing failed';
      await send('fail', { message }, stop).catch(() => {});
      throw error;
    } finally {
      clearInterval(pulse);
      lease.abort();
      await rm(dir, { recursive: true, force: true });
    }
  }
}

async function main() {
  process.umask(0o077);
  const api = client(process.env.CAR_ENHANCEMENT_SITE_URL ?? '', process.env.CAR_ENHANCEMENT_SECRET ?? '',
    process.env.CAR_WORKER_ID || 'mac-pro');
  const machine = { ...await capabilities(), models: models().map(m => m.name) };
  await cleanupInterrupted(tmpdir());
  const stop = new AbortController();
  process.once('SIGTERM', () => stop.abort());
  process.once('SIGINT', () => stop.abort());
  const once = process.argv.includes('--once');
  const heartbeat = () => api('heartbeat', { capabilities: machine }, stop.signal);
  const timer = setInterval(() => heartbeat().catch(() => console.warn('Heartbeat failed')), 15000);
  try {
    while (!stop.signal.aborted) {
      try {
        await heartbeat();
        const { job } = await api('claim', {}, stop.signal);
        if (job) await processJob(job, api, machine, stop.signal);
      } catch (error) {
        if (stop.signal.aborted) break;
        if (once) throw error;
        console.error('Worker request failed', error instanceof Error ? error.message.slice(0, 400) : 'unknown');
      }
      if (once) return;
      await sleep(5000, undefined, { signal: stop.signal }).catch(() => {});
    }
  } finally {
    clearInterval(timer);
    stop.abort();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message.slice(0, 400) : 'Worker failed');
    process.exitCode = 1;
  });
}
