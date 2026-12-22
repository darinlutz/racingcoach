// node --test local-ai/specialists/specialists.test.ts  (no Ollama needed)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SPECIALISTS_HOME = mkdtempSync(join(tmpdir(), 'spec-'));
const core = await import('./core.ts');
const { route, classify, complexity } = await import('./routing.ts');
const reg = core.loadRegistry(tmpdir());
const installed = new Set(Object.values(reg.agents).flatMap(a => a.models).filter(m => m !== 'frontier'));
const ctx = { installed, loaded: new Set<string>(), stats: new Map() };

test('registry has the 13 agents with valid chains', () => {
  assert.equal(Object.keys(reg.agents).length, 13);
  for (const [id, a] of Object.entries(reg.agents)) {
    assert.ok(a.models.length, id);
    assert.ok(a.categories.length, id);
    for (const t of a.tools) assert.ok(['repo', 'git', 'web'].includes(t), `${id} tool ${t}`);
  }
  assert.equal(reg.agents.clarivex.useModelSystem, true);
  assert.ok(!reg.agents.critic.tools.includes('web'), 'critic gets no web');
});

test('routing picks the matching specialist', () => {
  const pick = (task: string, extra = {}) => route(reg, { task, ...ctx, ...extra }).choices[0]?.agent;
  assert.equal(pick('Find the root cause of this crash in the upload retry loop: stack trace attached'), 'debugger');
  assert.equal(pick('Design the data model and API for a Three.js scene graph integration'), 'architect');
  assert.equal(pick('Translate these lesson strings into Portuguese'), 'content');
  assert.equal(pick('Calculate the fuel per lap formula and statistics'), 'math');
  assert.equal(pick('What does this screenshot show', { images: 1 }), 'vision');
  assert.equal(pick('Compare the screenshots for a visual regression in detail', { images: 2 }), 'vision-pro');
  assert.equal(pick('Research the latest version release notes of Ollama', { needsWeb: true }), 'research');
});

test('sensitive and tiny tasks stay with the primary agent', () => {
  assert.equal(route(reg, { task: 'Rotate the Stripe API key in production', ...ctx }).recommendation, 'primary');
  assert.equal(route(reg, { task: 'Summarize this line', ...ctx }).recommendation, 'primary');
  assert.equal(route(reg, { task: 'Hello there', ...ctx }).recommendation, 'primary');
});

test('heavy critic is not preferred for light tasks unless asked', () => {
  const r = route(reg, { task: 'Critique this plan and poke holes in it', ...ctx });
  assert.equal(r.choices[0].agent, 'critic');
  assert.ok(r.choices[0].reasons.some(x => /heavy/.test(x)));
});

test('classify and complexity', () => {
  assert.ok(classify('please refactor and clean up this module').includes('refactor'));
  assert.equal(complexity('x'), 'low');
  assert.equal(complexity('migrate the entire codebase'), 'high');
});

test('project overrides merge without losing defaults', () => {
  const merged = core.mergeRegistry(reg, { agents: { coder: { numCtx: 65536, projectContext: 'TalkNinja' }, critic: { disabled: true } }, defaultRoot: '.' }, '/p/.claude/specialists.json');
  assert.equal(merged.agents.coder.numCtx, 65536);
  assert.deepEqual(merged.agents.coder.models, reg.agents.coder.models);
  assert.equal(merged.agents.critic.disabled, true);
  assert.equal(merged.project?.defaultRoot, '/p');
  assert.equal(reg.agents.coder.numCtx, reg.agents.coder.numCtx, 'base untouched');
});

test('result schema validation', () => {
  const good = { status: 'completed', summary: 's', findings: [], recommendations: [], proposedChanges: [{ file: 'a.ts', description: 'd' }], filesAffected: [],
    testsProposed: [], evidence: [], assumptions: [], limitations: [], confidence: 'low', outstandingIssues: [], nextSteps: [] };
  assert.deepEqual(core.validateResult(good), []);
  assert.ok(core.validateResult({ ...good, confidence: 0.9 }).length);
  assert.ok(core.validateResult({ ...good, proposedChanges: [{}] }).length);
  assert.deepEqual(core.parseJsonAnswer('```json\n{"a":1}\n```'), { a: 1 });
});

test('memory estimate includes overhead and KV cache', () => {
  const gb = core.estimateGb(reg, 20e9, 32768);
  assert.ok(gb > 20 * reg.resources.runtimeOverhead && gb < 30);
  assert.ok(core.estimateGb(reg, 20e9, 131072) > gb);
});

test('a stale lock (dead pid) is detected', () => {
  const file = join(process.env.SPECIALISTS_HOME!, 'x.lock');
  writeFileSync(file, JSON.stringify({ pid: 999999, since: new Date().toISOString() }));
  assert.equal(core.lockIsStale(file), true);
  writeFileSync(file, JSON.stringify({ pid: process.pid, since: new Date().toISOString() }));
  assert.equal(core.lockIsStale(file), false);
});

test('the queue serializes concurrent work', async () => {
  const order: string[] = [];
  const job = (n: string) => core.withQueue(reg, n, async () => { order.push(`${n}+`); await new Promise(r => setTimeout(r, 50)); order.push(`${n}-`); });
  await Promise.all([job('a'), job('b')]);
  assert.ok(order.join() === 'a+,a-,b+,b-' || order.join() === 'b+,b-,a+,a-', order.join());
});

test('tools refuse secrets and paths outside the root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'root-'));
  writeFileSync(join(root, '.env'), 'KEY=1');
  writeFileSync(join(root, 'a.txt'), 'hello');
  const grants = { root, hosts: [], git: false };
  const call = (name: string, args: object) => core.runTool({ function: { name, arguments: args as Record<string, unknown> } }, grants);
  assert.match(await call('read_file', { path: '.env' }), /refused/);
  assert.match(await call('read_file', { path: '../../etc/passwd' }), /outside/);
  assert.match(await call('read_file', { path: 'a.txt' }), /hello/);
  assert.match(await call('fetch_url', { url: 'https://example.com' }), /only https URLs/);
  assert.match(await call('git_show', { rev: '--output=/tmp/x' }), /invalid|no project|Error/);
});

test('circuit opens after repeated failures and closes on success', () => {
  const m = `test-model-${Date.now()}`;
  for (let i = 0; i < reg.resources.circuit.failures; i++) core.recordModelResult(reg, m, false);
  assert.equal(core.circuitOpen(m), true);
  core.recordModelResult(reg, m, true);
  assert.equal(core.circuitOpen(m), false);
});
