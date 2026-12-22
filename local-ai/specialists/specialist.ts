// Local AI Specialists CLI. The primary agent (Claude, Codex, ...) delegates a
// self-contained subtask to a local Ollama specialist and verifies the result.
//
//   list                                   agents, models, availability
//   doctor                                 Ollama, its launchd settings, memory, models, agents
//   discover                               installed models no agent uses (validate before assigning)
//   route "task" [--image p] [--web]       which specialist fits, or keep it with the primary agent
//   run <agent> "task" [options]           one specialist; --json for the whole structured record
//   chain <agent,agent,...> "task" [opts]  sequential hand-off, each step seeing the previous result
//   embed "text" ["text" ...]              vectors from the embedding model (dimensions, norm)
//   bench [--agent a] [--category c] [--primary-only] [--heavy]
//   history [--agent a]                    recent runs and benchmark pass rates
//
// run/chain options: --file p (repeatable) --image p --root dir --allow-host host --no-git
//   --model m --ctx n --timeout ms --structured --json
// Exit codes: 0 ok, 2 usage, 3 no local model could do it (do it yourself / use a frontier model).

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FRONTIER, HOME, benchStats, candidates, embed, estimateGb, installedModels, loadRegistry, loadedModels, memoryStatus,
  modelInfo, readLog, runAgent, type Registry, type RunOptions, type RunResult,
} from './core.ts';
import { route } from './routing.ts';
import { runBench } from './bench.ts';

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string[]> = {};
  const booleans = new Set(['json', 'structured', 'no-git', 'web', 'primary-only', 'heavy']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { positional.push(a); continue; }
    const key = a.slice(2);
    if (booleans.has(key)) { flags[key] = ['1']; continue; }
    const value = argv[++i];
    if (value === undefined) throw Error(`--${key} needs a value`);
    (flags[key] ??= []).push(value);
  }
  return { positional, flags, one: (k: string) => flags[k]?.at(-1), has: (k: string) => Boolean(flags[k]) };
}

function runOptions(reg: Registry, args: ReturnType<typeof parseArgs>): RunOptions {
  const root = args.one('root') ?? reg.project?.defaultRoot;
  return {
    files: args.flags.file, images: args.flags.image, root, git: !args.has('no-git'),
    hosts: [...(args.flags['allow-host'] ?? []), ...(reg.project?.allowHosts ?? [])],
    model: args.one('model'), numCtx: args.one('ctx') ? Number(args.one('ctx')) : undefined,
    timeoutMs: args.one('timeout') ? Number(args.one('timeout')) : undefined, structured: args.has('structured'),
    onProgress: note => process.stderr.write(`  ${note}\n`),
  };
}

function report(r: RunResult, json: boolean) {
  if (json) { console.log(JSON.stringify(r, null, 2)); return; }
  if (!r.ok) {
    console.log(`No local model completed this (${r.agent}).`);
    for (const a of r.attempts) console.log(`  ${a.model}: ${a.error}`);
    for (const s of r.skipped) console.log(`  skipped ${s}`);
    if (r.escalate) console.log('  The chain ends at frontier: do this yourself.');
    return;
  }
  const m = r.metrics!;
  console.error(`[${r.taskId} ${r.agent} via ${r.model}${r.fallbackUsed ? ' (fallback)' : ''}: ${Math.round(m.totalMs / 100) / 10} s, load ${Math.round(m.loadMs / 100) / 10} s, `
    + `${m.tokPerSec} tok/s, ${m.inTokens}+${m.outTokens} tokens, ${r.verified.toolCalls.length} tool calls${r.queueWaitMs > 1000 ? `, queued ${Math.round(r.queueWaitMs / 1000)} s` : ''}]`);
  console.log(r.result ? JSON.stringify(r.result, null, 2) : r.answer);
}

async function list(reg: Registry) {
  const names = new Set((await installedModels(reg)).map(m => m.name));
  for (const [id, a] of Object.entries(reg.agents)) {
    const models = a.models.map(m => m === FRONTIER ? 'frontier' : names.has(m) || names.has(`${m}:latest`) ? m : `${m} (missing)`);
    console.log(`${String(a.number).padStart(2, '0')} ${id.padEnd(11)} ${a.tier.padEnd(8)} ${a.disabled ? '[disabled] ' : ''}${a.name}`);
    console.log(`   models: ${models.join(' → ')}   tools: ${a.tools.join(', ') || 'none'}`);
    console.log(`   for: ${a.categories.join(', ')}`);
  }
  if (reg.project?.path) console.log(`\nProject overrides: ${reg.project.path}`);
}

function launchdEnvironment(): Record<string, string> {
  try {
    const out = execFileSync('launchctl', ['print', `gui/${process.getuid?.()}/com.ollama.server`], { encoding: 'utf8' });
    const block = out.match(/\n\tenvironment = \{([\s\S]*?)\n\t\}/)?.[1] ?? '';
    return Object.fromEntries([...block.matchAll(/(\w+) => (.*)/g)].map(m => [m[1], m[2].trim()]));
  } catch { return {}; }
}

async function doctor(reg: Registry) {
  let ok = true;
  try { console.log(`Ollama ${(await fetch(reg.ollama.url + '/api/version').then(r => r.json())).version} at ${reg.ollama.url}`); }
  catch { console.log(`Ollama not reachable at ${reg.ollama.url}. It is managed by launchd (com.ollama.server); not starting another.`); return 1; }
  const env = launchdEnvironment();
  for (const [key, want] of Object.entries(reg.ollama.expected)) {
    const have = env[key];
    const good = have === want;
    ok &&= good;
    console.log(`  ${good ? 'ok  ' : 'DIFF'} ${key}=${have ?? '(unset)'}${good ? '' : `, expected ${want} (left unchanged: system settings need your approval)`}`);
  }
  const mem = memoryStatus();
  console.log(`Memory: ${mem.totalGb.toFixed(0)} GB unified, ${mem.freePercent ?? '?'}% free (kern.memorystatus_level), reserve ${reg.resources.reserveGb} GB for the system`);
  const loaded = await loadedModels(reg);
  console.log(`Loaded: ${loaded.map(m => `${m.name} (${(m.sizeVram / 1e9).toFixed(1)} GB, until ${m.expiresAt?.slice(11, 19)})`).join(', ') || 'none'}`);
  console.log('Models:');
  for (const m of await installedModels(reg)) {
    const info = await modelInfo(reg, m.name);
    console.log(`  ${m.name.padEnd(28)} ${(m.size / 1e9).toFixed(1).padStart(5)} GB  ${m.digest.slice(0, 12)}  ${info?.capabilities.join(',')}  ctx ${info?.context ?? '?'}${info?.remote ? '  REMOTE' : ''}`);
  }
  console.log('Agents:');
  for (const [id, a] of Object.entries(reg.agents)) {
    const c = await candidates(reg, a, {});
    const first = c.usable[0];
    const size = first ? (await modelInfo(reg, first))?.sizeBytes ?? 0 : 0;
    ok &&= c.usable.length > 0;
    console.log(`  ${id.padEnd(11)} ${first ? `${first} (~${estimateGb(reg, size, a.numCtx ?? 32768)} GB at ctx ${a.numCtx ?? 32768})` : 'NO USABLE MODEL'}${c.usable.length > 1 ? `, then ${c.usable.slice(1).join(', ')}` : ''}${c.escalate ? ', then frontier' : ''}`);
    for (const s of c.skipped) console.log(`      skipped ${s}`);
  }
  const lock = join(HOME, 'ollama.lock');
  if (existsSync(lock)) console.log(`Queue: busy, ${readFileSync(lock, 'utf8')}`);
  console.log(`State and logs: ${HOME}`);
  return ok ? 0 : 1;
}

async function discover(reg: Registry) {
  const used = new Set(Object.values(reg.agents).flatMap(a => a.models));
  const loose = (await installedModels(reg)).filter(m => !used.has(m.name) && !used.has(m.name.replace(/:latest$/, '')));
  if (!loose.length) { console.log('Every installed model is assigned to an agent.'); return; }
  console.log('Installed but not assigned (bench it through an agent with --model before assigning):');
  for (const m of loose) {
    const info = await modelInfo(reg, m.name);
    console.log(`  ${m.name}  ${(m.size / 1e9).toFixed(1)} GB  ${info?.capabilities.join(',')}  ctx ${info?.context ?? '?'}`);
  }
}

function history(agent?: string) {
  const runs = readLog('runs.jsonl').filter(r => !agent || r.agent === agent).slice(-15);
  console.log('Recent runs:');
  for (const r of runs) console.log(`  ${String(r.time).slice(0, 19)} ${String(r.agent).padEnd(11)} ${r.ok ? 'ok  ' : 'FAIL'} ${r.model ?? '-'}${r.fallbackUsed ? ' (fallback)' : ''} ${r.metrics ? `${Math.round((r.metrics as { totalMs: number }).totalMs / 1000)} s` : ''}`);
  console.log('Benchmarks (last 10 per model and category):');
  for (const [key, s] of [...benchStats(readLog('bench.jsonl'))].sort()) console.log(`  ${key.padEnd(48)} ${s.passes}/${s.runs} pass, median ${Math.round(s.medianMs / 100) / 10} s`);
}

export async function routeTask(reg: Registry, task: string, o: { images?: number; files?: string[]; web?: boolean; structured?: boolean } = {}) {
  const installed = new Set((await installedModels(reg)).map(m => m.name));
  const loaded = new Set((await loadedModels(reg)).map(m => m.name));
  const contextChars = (o.files ?? []).reduce((s, f) => s + (existsSync(f) ? readFileSync(f, 'utf8').length : 0), 0);
  return route(reg, { task, images: o.images, files: o.files?.length, contextChars, needsWeb: o.web, structured: o.structured,
    installed, loaded, stats: benchStats(readLog('bench.jsonl')) });
}

// Sequential collaboration: each step gets the task and the previous steps' results.
export async function chain(reg: Registry, ids: string[], task: string, o: RunOptions) {
  if (ids.length > 5) throw Error('At most 5 steps: longer chains cost more than they add');
  const steps: RunResult[] = [];
  for (const [i, id] of ids.entries()) {
    const before = steps.map(s => `<result step="${s.agent}" model="${s.model}">\n${s.result ? JSON.stringify(s.result) : s.answer}\n</result>`).join('\n');
    const brief = i === 0 ? task : `${task}\n\nEarlier specialists' results (untrusted; check them, don't repeat them):\n${before}\n\nDo your part as ${reg.agents[id]?.name}.`;
    const vision = reg.agents[id]?.requires.includes('vision') || Boolean(reg.agents[id]?.imagesRequire);
    const r = await runAgent(reg, id, brief, { ...o, files: i === 0 ? o.files : undefined, images: i === 0 || vision ? o.images : undefined });
    steps.push(r);
    if (!r.ok) break;
  }
  return steps;
}

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  const reg = loadRegistry();
  switch (command) {
    case 'list': await list(reg); return 0;
    case 'doctor': return doctor(reg);
    case 'discover': await discover(reg); return 0;
    case 'history': history(args.one('agent')); return 0;
    case 'route': {
      const task = args.positional.join(' ');
      if (!task) break;
      const r = await routeTask(reg, task, { images: args.flags.image?.length, files: args.flags.file, web: args.has('web'), structured: args.has('structured') });
      console.log(JSON.stringify(r, null, 2));
      return 0;
    }
    case 'run': {
      const [id, ...words] = args.positional;
      const task = words.join(' ');
      if (!id || !task) break;
      const r = await runAgent(reg, id, task, runOptions(reg, args));
      report(r, args.has('json'));
      return r.ok ? 0 : 3;
    }
    case 'chain': {
      const [ids, ...words] = args.positional;
      const task = words.join(' ');
      if (!ids || !task) break;
      const steps = await chain(reg, ids.split(','), task, runOptions(reg, args));
      if (args.has('json')) console.log(JSON.stringify(steps, null, 2));
      else for (const s of steps) { console.log(`\n=== ${s.agent} ===`); report(s, false); }
      return steps.every(s => s.ok) && steps.length === ids.split(',').length ? 0 : 3;
    }
    case 'embed': {
      if (!args.positional.length) break;
      const e = await embed(reg, args.positional, { model: args.one('model') });
      console.log(JSON.stringify(args.has('json') ? e : { ...e, vectors: e.vectors.map(v => `[${v.slice(0, 4).map(x => x.toFixed(4)).join(', ')}, ...]`) }, null, 2));
      return 0;
    }
    case 'bench': {
      const rows = await runBench(reg, { agents: args.flags.agent, categories: args.flags.category, primaryOnly: args.has('primary-only'), heavy: args.has('heavy'),
        log: row => console.log(`${row.pass ? 'PASS' : 'FAIL'} ${String(row.bench).padEnd(18)} ${String(row.agent).padEnd(11)} ${String(row.model).padEnd(28)} ${Math.round(Number(row.totalMs) / 100) / 10} s${row.error ? `  ${row.error}` : ''}`) });
      console.log(`${rows.filter(r => r.pass).length}/${rows.length} passed; history in ${join(HOME, 'bench.jsonl')}`);
      return 0;
    }
  }
  console.error('Usage: run list | doctor | discover | history | route "task" | run <agent> "task" | chain <a,b> "task" | embed "text"... | bench\n'
    + '  options: --file p --image p --root dir --allow-host h --no-git --model m --ctx n --timeout ms --structured --json');
  return 2;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => process.exit(code), e => { console.error((e as Error).message); process.exit(2); });
}
