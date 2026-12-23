import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { path, sign, verify } from '../auth.ts';
import { signRequest } from '../../../src/lib/localAi/signing.ts';
import { jsonResponse, refine, review } from '../ai.ts';
import { artifacts, readArtifact, validateSource } from '../runner.ts';
import { cleanupInterrupted, client, prepareModel, processJob } from '../worker.ts';
import { AGENTS, DEFAULT_SETTINGS } from '../../../src/lib/carEnhancement/contracts.ts';
import { testCarGlb } from '../../../scripts/testCarGlb.mjs';

const secret = randomBytes(32).toString('hex');
const source = Buffer.from(testCarGlb());
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const job = { jobId: 1, token: 'lease', sha256: hash(source), agents: ['inspect'],
  settings: DEFAULT_SETTINGS, matrix: Array(16).fill(1), anchors: {} };
async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'rc-worker-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('signed actions are fresh, one-use, body-bound and separated by purpose', () => {
  const body = Buffer.from('{"action":"claim","workerId":"test"}');
  const headers = new Headers(sign(body, secret));
  assert.throws(() => sign(body, ''));
  assert.equal(verify(body, headers, ''), false);
  assert.equal(verify(body, headers, secret + 'x'), false);
  assert.equal(verify(Buffer.from('{"action":"finish"}'), headers, secret), false);
  assert.equal(verify(body, headers, secret), true);
  assert.equal(verify(body, headers, secret), false);
  const parts = { method: 'POST', path, body: body.toString() };
  assert.equal(verify(body, new Headers(signRequest(secret, 'lab', parts)), secret), false);
  assert.equal(verify(body, new Headers(signRequest(secret, 'agent', parts, Date.now() - 61000)), secret), false);
  assert.throws(() => client('http://example.org', secret, 'test'));
});

test('rejects oversized streamed responses, hash mismatch and malformed GLBs', async () => {
  await assert.rejects(jsonResponse(new Response('{"hello":1}'), 3), /size/);
  assert.throws(() => validateSource(source, 'abc'), /mismatch/);
  const bad = Buffer.from('bad');
  assert.throws(() => validateSource(bad, hash(bad)), /Rejected/);
  assert.ok(validateSource(source, hash(source)).stats.triangles > 0);
});

test('unknown files and symlinks cannot escape an isolated job', async t => {
  const dir = await workspace(t);
  await writeFile(join(dir, 'source.glb'), source);
  await symlink('source.glb', join(dir, 'ultra.glb'));
  assert.deepEqual(await artifacts(dir), ['ultra.glb']);
  await assert.rejects(readArtifact(dir, 'ultra.glb'));
  await assert.rejects(readArtifact(dir, '../source.glb'));
});

test('cleanup preserves live and unrelated folders', async t => {
  if (!process.getuid) return t.skip();
  const dir = await workspace(t);
  const prefix = 'rc-car-' + process.getuid() + '-';
  const live = prefix + process.pid + '-XXXXXX';
  for (const name of ['other', live, prefix + '2147483647-ABC123']) await mkdir(join(dir, name));
  await cleanupInterrupted(dir);
  assert.deepEqual((await readdir(dir)).sort(), ['other', live].sort());
});

test('a canceled lease aborts an active transfer and never commits the revision', async t => {
  const dir = await workspace(t);
  const actions = [];
  await processJob(job, async (action, payload, signal) => {
    assert.equal(payload.token, job.token);
    actions.push(action);
    if (action === 'source') await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    return { canceled: true };
  }, {}, new AbortController().signal, dir, 20);
  assert.deepEqual(actions, ['source','pulse']);
  assert.deepEqual(await readdir(dir), []);
});

test('a bad source reports failure and removes the job workspace', async t => {
  const dir = await workspace(t);
  const actions = [];
  await assert.rejects(processJob(job, async action => {
    actions.push(action);
    return { data: 'AAAA' };
  }, {}, new AbortController().signal, dir), /mismatch/);
  assert.deepEqual(actions, ['source','fail']);
  assert.deepEqual(await readdir(dir), []);
});

const assessment = {
  overall: 85, confidence: .8, critical: false, advance: true, assessment: 'Paint appears too glossy',
  issues: [], corrections: [], scores: Object.fromEntries(Object.keys(review.shape.scores.shape).map(key => [key, 80])),
  deltas: { roughness: .05, tint: -.02, metallic: 0, clearcoat: 0, carbon: 0, tireWear: 0 },
};
test('subjective review cannot override validation, stop rules, or enabled operations', () => {
  const vision = review.parse(assessment);
  const decide = (override = {}, valid = true, iteration = 0, previous, remaining = 120) =>
    refine(DEFAULT_SETTINGS, AGENTS, { ...vision, ...override }, valid, iteration, previous, remaining);
  assert.equal(decide().settings.roughness, .34);
  assert.equal(decide({}, false).settings, undefined);
  assert.equal(decide({ critical: true }).settings, undefined);
  assert.equal(decide({ confidence: .3 }).settings, undefined);
  assert.equal(decide({}, true, 3).settings, undefined);
  assert.equal(decide({}, true, 1, 84).settings, undefined);
  assert.equal(decide({}, true, 1, 70, 4).settings, undefined);
  assert.equal(refine(DEFAULT_SETTINGS, ['refine'], vision, true, 0, undefined, 50).settings, undefined);
  for (const change of [{ script: 'bad' }, { scores: {} }, { overall: 102 },
    { deltas: { ...vision.deltas, tint: .9 } }, { deltas: { ...vision.deltas, pivots: {} } }])
    assert.equal(review.safeParse({ ...vision, ...change }).success, false);
});

test('generated models are claimed, prepared with Car Data\'s scale and sent back, or reported failed', async t => {
  const dir = await workspace(t);
  const calls = [];
  const lease = { carKey: 'kiaoptima', token: 'a'.repeat(64), modelId: 9, sha256: hash(source), scale: { wheelbase: 2.805 } };
  let waiting = [lease, lease];
  const api = async (action, payload) => {
    calls.push({ action, payload });
    if (action === 'prepareClaim') return { prepare: waiting.shift() ?? null };
    if (action === 'prepareSource') return { data: source.toString('base64') };
    return { ok: true, modelId: 10 };
  };
  let args;
  const run = async (given) => {
    args = given;
    const at = name => given[given.indexOf(name) + 1];
    await writeFile(at('--out'), source);
    await writeFile(at('--report'), JSON.stringify({ ok: true, normalization: { up: '+z' }, anchors: {}, warnings: [] }));
  };
  assert.equal(await prepareModel(api, new AbortController().signal, dir, run), true);
  assert.deepEqual(args.slice(-3), ['--wheelbase', '2.8050', '--prior-forward=-x']);
  const finish = calls.find(c => c.action === 'prepareFinish');
  assert.equal(finish.payload.carKey, 'kiaoptima');
  assert.equal(finish.payload.token, lease.token);
  assert.deepEqual(Buffer.from(finish.payload.data, 'base64'), source);
  assert.deepEqual(finish.payload.report.normalization, { up: '+z' });
  waiting = [{ ...lease, swapFront: true }];
  assert.equal(await prepareModel(api, new AbortController().signal, dir, run), true);
  assert.equal(args.at(-1), '--swap-front');
  waiting = [lease];
  calls.length = 0;

  calls.length = 0;
  const broken = async (given) => {
    await writeFile(given[given.indexOf('--report') + 1], JSON.stringify({ ok: false, error: 'No wheels found' }));
    throw new Error('Blender exited 1');
  };
  assert.equal(await prepareModel(api, new AbortController().signal, dir, broken), true);
  assert.deepEqual(calls.find(c => c.action === 'prepareFail').payload.message, 'No wheels found');
  assert.equal(calls.some(c => c.action === 'prepareFinish'), false);
  assert.equal(await prepareModel(api, new AbortController().signal, dir, run), false, 'nothing waiting');
  assert.deepEqual(await readdir(dir), [], 'work folders removed');
});
