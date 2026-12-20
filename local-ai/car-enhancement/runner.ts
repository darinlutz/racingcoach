import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { open, readdir, writeFile } from 'node:fs/promises';
import { availableParallelism, arch, platform, totalmem } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { checkGlb, GLB_LIMITS } from '../../src/lib/carModels/glb.ts';
import { createHash } from 'node:crypto';

const run = promisify(execFile);
export const here = import.meta.dirname;
export const limits = {
  binary: process.env.CAR_BLENDER_PATH || '/Applications/Blender.app/Contents/MacOS/Blender',
  python: process.env.CAR_PYTHON_PATH || '/usr/bin/python3',
  threads: setting('CAR_THREADS', 6, 1, 32),
  seconds: setting('CAR_BLENDER_SECONDS', 1800, 10, 7200),
  rssMB: setting('CAR_MEMORY_MB', 8192, 512, 65536),
  budget: setting('CAR_BUDGET_SECONDS', 3600, 30, 21600),
};

function setting(key: string, fallback: number, min: number, max: number) {
  const n = Number(process.env[key] ?? fallback);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Invalid ${key} (${min}–${max})`);
  return n;
}

const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', NODE_ENV: process.env.NODE_ENV };
export async function capabilities() {
  const opts = { env, timeout: 15000 };
  const { stdout } = await run(limits.binary, ['--version'], opts);
  if (!stdout.startsWith('Blender ')) throw new Error('Unable to identify Blender');
  const gpu = await run('/usr/sbin/system_profiler', ['SPDisplaysDataType', '-json'], opts)
    .then(({ stdout }) => JSON.parse(stdout).SPDisplaysDataType.map((d: Record<string, string>) => ({
      name: d.sppci_model, metal: d.spdisplays_metal || d.spdisplays_metal_family || d.spdisplays_mtlgpufamilysupport,
    }))).catch(() => []);
  const { threads, seconds, rssMB, budget } = limits;
  return { version: '1.0.0', blender: stdout.split('\n')[0], platform: platform(), arch: arch(),
    cores: availableParallelism(), memoryMB: Math.round(totalmem() / 1048576), gpu, threads, seconds, rssMB, budget };
}

export function validateSource(bytes: Buffer, digest: string) {
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Source SHA-256 mismatch');
  const result = checkGlb(bytes);
  if (!result.ok) throw new Error('Rejected source GLB: ' + result.problems[0].code);
  return result.info;
}

// Never follow a link from the untrusted directory, including links to a pipe or device.
export async function readOutput(dir: string, name: string, max: number) {
  if (!/^[a-zA-Z0-9_-]+\.(glb|png|json)$/.test(name)) throw new Error('Invalid output name');
  const handle = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > max || !stat.size) throw new Error('Invalid output: ' + name);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

export const imagePattern = /^(original|enhanced)-[\w-]{1,60}\.png$/;
export const modelPattern = /^(ultra|high|medium|low|minimal)\.glb$/;
export async function artifacts(dir: string) {
  const names = (await readdir(dir)).filter(name => imagePattern.test(name) || modelPattern.test(name)).sort();
  if (names.length > 100) throw new Error('Too many Blender outputs');
  return names;
}

export async function readArtifact(dir: string, name: string) {
  if (imagePattern.test(name)) {
    const image = await readOutput(dir, name, 12 << 20);
    if (image.length < 24 || image.readBigUInt64BE() !== BigInt('0x89504e470d0a1a0a')
      || image.readUInt32BE(16) > 4096 || image.readUInt32BE(20) > 4096) throw new Error('Invalid PNG: ' + name);
    return image;
  }
  if (!modelPattern.test(name)) throw new Error('Unexpected artifact');
  return readOutput(dir, name, GLB_LIMITS.bytes);
}

export type Event = { agent: string; status: 'running' | 'completed' | 'failed' | 'skipped'; progress: number; message: string; output?: unknown };
const stages = new Set(['inspect', 'geometry', 'rig', 'tires', 'paint', 'glass', 'lights', 'lod', 'render', 'validate']);

export async function blender(dir: string, job: object, signal: AbortSignal, emit: (event: Event) => Promise<void>) {
  signal.throwIfAborted();
  await writeFile(join(dir, 'job.json'), JSON.stringify(job), { flag: 'wx', mode: 0o600 });
  const child = spawn(limits.python, ['-I', join(here, 'launch.py'), limits.binary, String(limits.threads), String(limits.seconds)], {
    cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, HOME: dir, TMPDIR: dir + '/',
      OMP_NUM_THREADS: String(limits.threads), OPENBLAS_NUM_THREADS: '1', PYTHONUNBUFFERED: '1', CYCLES_METAL_DISABLE_BINARY_ARCHIVES: '1' },
  });
  let failure: Error | undefined;
  function stop(error: Error) {
    failure ??= error;
    child.kill('SIGKILL');
  }
  const cancel = () => stop(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  const timeout = setTimeout(() => stop(new Error('Blender exceeded time limit')), limits.seconds * 1000);
  let sampling = false;
  const monitor = setInterval(async () => {
    if (sampling || !child.pid || child.exitCode !== null) return;
    sampling = true;
    try {
      const { stdout } = await run('/bin/ps', ['-o', 'rss=', '-p', String(child.pid)], { env, timeout: 3000 });
      if (Number(stdout) > limits.rssMB * 1024) stop(new Error('Blender exceeded memory limit'));
    } catch {
      if (child.exitCode === null && child.signalCode === null) stop(new Error('Cannot monitor Blender'));
    } finally {
      sampling = false;
    }
  }, 1000);
  let pending = Promise.resolve();
  let partial = '', tail = '', count = 0;
  child.stderr.setEncoding('utf8').on('data', chunk => { tail = (tail + chunk).slice(-2000); });
  child.stdout.setEncoding('utf8').on('data', chunk => {
    const lines = (partial + chunk).split('\n');
    partial = lines.pop()!.slice(-8192);
    for (const line of lines) {
      if (!line.startsWith('RC_EVENT ')) continue;
      try {
        if (++count > 1000 || line.length > 8192) throw new Error();
        const { agent, status, progress, message } = JSON.parse(line.slice(9));
        if (!stages.has(agent) || !['running', 'completed', 'failed', 'skipped'].includes(status) ||
          !Number.isFinite(progress) || progress < 0 || progress > 100 || typeof message !== 'string') throw new Error();
        pending = pending.then(async () => {
          if (!failure) await emit({ agent, status, progress, message: message.slice(0, 500) });
        }).catch(stop);
      } catch { stop(new Error('Malformed Blender progress event')); }
    }
  });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    await pending;
    if (failure) throw failure;
    if (code !== 0) {
      console.error('Blender diagnostic', JSON.stringify(tail));
      throw new Error('Blender failed. Check worker diagnostics.');
    }
    const report = JSON.parse((await readOutput(dir, 'report.json', 5 << 20)).toString());
    const v = report?.validation;
    if (!report.inspection || typeof v?.passed !== 'boolean' || !Array.isArray(v.errors) || !Array.isArray(v.warnings))
      throw new Error('Incomplete Blender report');
    if (v.errors.length) v.passed = false;
    return report as { inspection: Record<string, unknown>; validation: { passed: boolean; errors: string[]; warnings: string[] } };
  } finally {
    clearTimeout(timeout);
    clearInterval(monitor);
    signal.removeEventListener('abort', cancel);
  }
}
