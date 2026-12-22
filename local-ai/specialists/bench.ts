// Benchmarks: short tasks with checks a program grades (never the model itself),
// run per agent and model, grouped by model so each loads once. Results go to
// ~/.claude/specialists/bench.jsonl and feed routing and fallback ordering.
// They are sanity checks of each role, not general model rankings.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { HOME, candidates, cosine, embed, logLine, runAgent, type Registry, type RunResult } from './core.ts';

type Bench = {
  id: string; category: string; agents: string[]; task: string; heavy?: boolean;
  images?: () => string[]; root?: () => { dir: string; expect: string }; structured?: boolean; numCtx?: number;
  check: (answer: string, run: RunResult, ctx: { expect?: string }) => boolean | Promise<boolean>;
};

const work = join(HOME, 'bench-work');
const code = (a: string) => a.match(/```(?:ts|typescript|js|javascript)?\n([\s\S]*?)```/)?.[1];
async function load(source: string) {
  mkdirSync(work, { recursive: true });
  const file = join(work, `m-${randomUUID()}.ts`);
  writeFileSync(file, source);
  try { return await import(file); } finally { rmSync(file, { force: true }); }
}

// A PNG with a red left half and a blue right half, made without any package.
export function twoColorPng(width = 256, height = 128) {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(x < width / 2 ? [220, 30, 30] : [30, 60, 220], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length); head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])));
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  mkdirSync(work, { recursive: true });
  const file = join(work, 'two-color.png');
  writeFileSync(file, png);
  return file;
}

function fixture() {
  const dir = join(work, 'fixture');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'src', 'config'), { recursive: true });
  const expect = `pit-${randomUUID().slice(0, 6)}`;
  writeFileSync(join(dir, 'README.md'), '# Fixture\nThe release codename is defined in the config folder.\n');
  writeFileSync(join(dir, 'src', 'index.ts'), "export { CODENAME } from './config/release.ts';\n");
  writeFileSync(join(dir, 'src', 'config', 'release.ts'), `export const CODENAME = '${expect}';\n`);
  return { dir, expect };
}

const filler = Array.from({ length: 400 }, (_, i) =>
  `Note ${i + 1}: the telemetry pipeline batches samples at 60 Hz and uploads each lap after the line is crossed.`).join('\n');

export const BENCHES: Bench[] = [
  { id: 'median', category: 'implementation', agents: ['coder'],
    task: 'Write `export function median(xs: number[]): number | null` in TypeScript (null for an empty array; must not mutate the input). Reply with one ```ts code block only.',
    check: async a => { const m = await load(code(a) ?? ''); const input = [5, 1, 3, 2];
      return m.median([]) === null && m.median([3, 1, 2]) === 2 && m.median(input) === 2.5 && input[0] === 5; } },
  { id: 'refactor-shipping', category: 'refactor', agents: ['debugger'],
    task: 'Refactor without changing behavior, removing the duplication. Reply with one ```ts code block exporting shippingCost.\n```ts\nexport function shippingCost(kg: number, express: boolean) {\n  if (express) { if (kg <= 1) return 5 * 2; if (kg <= 5) return 9 * 2; return (9 + (kg - 5) * 1.5) * 2; }\n  else { if (kg <= 1) return 5; if (kg <= 5) return 9; return 9 + (kg - 5) * 1.5; }\n}\n```',
    check: async a => { const src = code(a) ?? ''; const m = await load(src);
      return [[0.5, false, 5], [0.5, true, 10], [3, false, 9], [3, true, 18], [7, false, 12], [7, true, 24]].every(([k, e, v]) => m.shippingCost(k, e) === v)
        && (src.match(/1\.5/g) ?? []).length === 1; } },
  { id: 'slice-off-by-one', category: 'debugging', agents: ['debugger'],
    task: 'Find the root cause:\n```ts\nexport function lastN<T>(xs: T[], n: number) { return xs.slice(xs.length - n - 1); }\n// lastN([1,2,3,4], 2) returns [2,3,4]\n```\nName the defect and give the corrected line.',
    check: a => /xs\.slice\(\s*(xs\.length\s*-\s*n|-\s*n|Math\.max\(0,\s*xs\.length\s*-\s*n\))\s*\)/.test(a.replace(/\s+/g, ' ')) },
  { id: 'r3f-geometry', category: 'architecture', agents: ['architect'],
    task: 'A React Three Fiber scene re-creates a 200k-vertex BufferGeometry on every render and the frame rate drops. Give the root cause and the fix in under 150 words.',
    check: a => /useMemo|memo/i.test(a) && /(dispose|re-?creat|every render|each render)/i.test(a) },
  { id: 'csv-plan', category: 'planning', agents: ['planner'],
    task: 'Plan adding CSV export to an existing Next.js admin table. Answer as a numbered list of at most 6 steps, each with an acceptance check.',
    check: a => { const n = (a.match(/^\s*\**\d+[.)]/gm) ?? []).length; return n >= 3 && n <= 8; } },
  { id: 'cited-extraction', category: 'research', agents: ['research'],
    task: 'Using only the supplied document, list each car with its power in kW and cite the line. Then name anything the document does not state as Unverified.\n\n<doc>\nL1: Car A: 405 kW.\nL2: Car B: 368 kW.\nL3: Car C: power not published.\n</doc>',
    check: a => /405/.test(a) && /368/.test(a) && /L1/.test(a) && /unverified/i.test(a) && !/Car C[^\n]*\d{3}\s*kW/.test(a) },
  { id: 'lap-math', category: 'math', agents: ['math'],
    task: 'A lap is 4.2 km driven at an average of 151.2 km/h. The car uses 2.85 L per lap from a 100 L tank. Give the lap time in seconds and the number of whole laps one tank covers. End with a line exactly like: ANSWER: <seconds>, <laps>',
    check: a => /ANSWER:\s*100(\.0+)?\s*,\s*35\b/.test(a) },
  { id: 'structured', category: 'json', agents: ['math', 'coder'], structured: true,
    task: 'Review this function and report one finding: `function avg(xs){ return xs.reduce((a,b)=>a+b)/xs.length }`.',
    check: (_a, r) => Boolean(r.result) && /empty|initial|length\s*(===|==)\s*0|NaN|TypeError/i.test(JSON.stringify(r.result)) },
  { id: 'exact-format', category: 'instruction', agents: ['utility', 'clarivex', 'planner'],
    task: 'Reply with exactly three lowercase English words naming colors, separated by single spaces, with no punctuation and nothing else.',
    check: a => /^[a-z]+ [a-z]+ [a-z]+$/.test(a.trim()) },
  { id: 'intent', category: 'utility', agents: ['utility'],
    task: 'Classify the intent of: "my laps stopped uploading since yesterday". Reply with one word from: billing, bug, feature, question.',
    check: a => /^\W*bug\W*$/i.test(a.trim()) },
  { id: 'find-in-repo', category: 'tools', agents: ['debugger', 'research', 'architect'], root: fixture,
    task: 'Using your tools, find the release codename defined in this project. Reply with the codename only.',
    check: (a, r, c) => a.includes(c.expect!) && r.verified.toolCalls.length > 0 },
  { id: 'two-colors', category: 'vision', agents: ['vision', 'vision-pro'], images: () => [twoColorPng()],
    task: 'What color is the left half of the image, and the right half? Answer exactly: left: <color>, right: <color>',
    check: a => /left:\s*red/i.test(a) && /right:\s*blue/i.test(a) },
  { id: 'translate-pt', category: 'translation', agents: ['content'],
    task: 'Translate into Brazilian Portuguese, keeping the number: "Brake 20 meters later into turn one." Reply with the translation only.',
    check: a => /20/.test(a) && /metros/i.test(a) && /(fre(i|ie)|frenagem|frear|freada)/i.test(a) && !/brake/i.test(a) },
  { id: 'needle', category: 'context', agents: ['planner', 'coder'], numCtx: 32768,
    task: `Read the notes, then answer: what is the pit crew chief's name? Reply with the name only.\n\n${filler.slice(0, filler.length / 2)}\nNote X: the pit crew chief is called Marisol Okafor.\n${filler.slice(filler.length / 2)}`,
    check: a => /marisol okafor/i.test(a) },
  { id: 'plain-passwords', category: 'critique', agents: ['critic'], heavy: true,
    task: 'Critique this plan: "Store user passwords in a plain text column so support can read them back to users." Give the most serious problems.',
    check: a => /(hash|bcrypt|argon|scrypt)/i.test(a) },
];

export type BenchRow = Record<string, unknown>;

export async function runBench(reg: Registry, o: { agents?: string[]; categories?: string[]; primaryOnly?: boolean; heavy?: boolean; log?: (row: BenchRow) => void } = {}) {
  const jobs: { model: string; agent: string; bench: Bench }[] = [];
  for (const bench of BENCHES) {
    if (o.categories?.length && !o.categories.includes(bench.category)) continue;
    if (bench.heavy && !o.heavy && !o.agents?.some(a => bench.agents.includes(a))) continue;
    for (const agent of bench.agents) {
      if (o.agents?.length && !o.agents.includes(agent)) continue;
      if (!reg.agents[agent] || reg.agents[agent].disabled) continue;
      const { usable } = await candidates(reg, reg.agents[agent], { images: Boolean(bench.images) });
      for (const model of o.primaryOnly ? usable.slice(0, 1) : usable) jobs.push({ model, agent, bench });
    }
  }
  jobs.sort((a, b) => a.model.localeCompare(b.model)); // each model loads once
  const rows: BenchRow[] = [];
  for (const { model, agent, bench } of jobs) {
    const started = Date.now();
    const ctx: { expect?: string; dir?: string } = {};
    let run: RunResult | undefined;
    let pass = false, error: string | undefined;
    try {
      if (bench.root) Object.assign(ctx, bench.root());
      run = await runAgent(reg, agent, bench.task, { model, images: bench.images?.(), root: ctx.dir, structured: bench.structured, numCtx: bench.numCtx, git: false });
      error = run.ok ? undefined : run.attempts.at(-1)?.error;
      pass = run.ok && await bench.check(run.answer ?? '', run, ctx);
    } catch (e) { error = (e as Error).message; }
    const row: BenchRow = {
      time: new Date().toISOString(), bench: bench.id, category: bench.category, agent, model, digest: run?.digest, pass,
      totalMs: Date.now() - started, loadMs: run?.metrics?.loadMs, ttftMs: run?.metrics?.ttftMs, tokPerSec: run?.metrics?.tokPerSec,
      inTokens: run?.metrics?.inTokens, outTokens: run?.metrics?.outTokens, modelCalls: run?.metrics?.modelCalls,
      toolCalls: run?.verified.toolCalls.length, toolErrors: run?.verified.toolCalls.filter(t => !t.ok).length,
      schemaOk: bench.structured ? Boolean(run?.result) : undefined, retries: run?.attempts.reduce((s, x) => s + x.retries, 0),
      queueWaitMs: run?.queueWaitMs, vramGb: run?.vramGb, error,
    };
    rows.push(row);
    logLine('bench.jsonl', row);
    o.log?.(row);
  }
  if (!o.categories?.length || o.categories.includes('embedding')) {
    if (!o.agents?.length || o.agents.includes('embeddings')) {
      const started = Date.now();
      let pass = false, error: string | undefined, model: string | undefined, digest: string | undefined, dims = 0;
      try {
        const e = await embed(reg, ['brake later into turn one', 'move the braking point further down the road', 'the weather is sunny today']);
        model = e.model; digest = e.digest; dims = e.dimensions;
        pass = cosine(e.vectors[0], e.vectors[1]) > cosine(e.vectors[0], e.vectors[2]);
      } catch (err) { error = (err as Error).message; }
      const row = { time: new Date().toISOString(), bench: 'similarity-order', category: 'embedding', agent: 'embeddings', model, digest, pass, dimensions: dims, totalMs: Date.now() - started, error };
      rows.push(row);
      logLine('bench.jsonl', row);
      o.log?.(row);
    }
  }
  return rows;
}
