// Optional integration test. A real sandboxed Blender worker and a loopback-only queue.
import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { verify, path } from '../auth.ts';
import { here, limits } from '../runner.ts';
import { AGENTS, DEFAULT_SETTINGS } from '../../../src/lib/carEnhancement/contracts.ts';

const dir = await mkdtemp(join(tmpdir(), 'car-worker-test-'));
const exec = promisify(execFile);
const file = join(dir, 'fixture.glb');
const secret = randomBytes(32).toString('hex');
const render = process.argv.includes('--render');
const agents = AGENTS.filter(a => render || !['render','vision','refine'].includes(a));
let report, claimed = false;
const artifacts = new Set();
try {
  await exec(limits.binary, ['-b', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1',
    '-P', join(here, 'tests/rig_fixture.py'), '--', 'separate', file]);
  const data = await readFile(file);
  const sha256 = createHash('sha256').update(data).digest('hex');
  const job = { jobId: 8, token: 'test-lease', agents, sha256, matrix: [1,0,0,0,0,0,1,0,0,-1,0,0,0,0,0,1],
    anchors: Object.fromEntries(['LF','RF','LR','RR'].map(c => [c, {
      x: c[1] === 'F' ? 1.35 : -1.35, y: c[0] === 'L' ? .82 : -.82, z: .34, verified: true,
    }])), settings: { ...DEFAULT_SETTINGS, renderSize: 256, maxIterations: 0 } };
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const body = Buffer.concat(parts);
    assert.equal(req.url, path);
    assert.equal(req.method, 'POST');
    assert.ok(verify(body, new Headers(req.headers), secret));
    const p = JSON.parse(body);
    if (!['heartbeat','claim'].includes(p.action)) {
      assert.equal(p.jobId, job.jobId);
      assert.equal(p.token, job.token);
    }
    if (p.action === 'claim') { assert.equal(claimed, false); claimed = true; }
    if (p.action === 'finish') report = p.report;
    if (p.action === 'artifact') artifacts.add(p.name);
    if (p.action === 'fail') console.error(p.message);
    res.end(JSON.stringify(p.action === 'source' ? { data: data.toString('base64') }
      : p.action === 'claim' ? { job } : { ok: true, canceled: false }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { stdout } = await exec(process.execPath, [join(here, 'worker.ts'), '--once'], {
      env: { ...process.env, CAR_ENHANCEMENT_SITE_URL: 'http://127.0.0.1:' + server.address().port,
        CAR_ENHANCEMENT_SECRET: secret, CAR_CLOUD_KEY: '', TMPDIR: dir },
    });
    console.log(stdout, report.validation, report.plan.advice, report.vision);
    assert.equal(report.validation.passed, true);
    assert.equal(report.inspection.rigged, true);
    assert.equal(report.sourceHash, sha256);
    for (const name of ['ultra','high','medium','low','minimal']) assert.ok(artifacts.has(name + '.glb'));
    if (render) {
      const before = [...artifacts].filter(name => name.startsWith('original-'));
      assert.ok(before.length >= 2);
      for (const name of before) assert.ok(artifacts.has(name.replace('original-', 'enhanced-')));
      if (process.env.CAR_OLLAMA_MODELS) assert.ok(report.vision?.subjective);
    }
    console.log(artifacts.size, 'artifacts verified');
  } finally { server.close(); }
} finally { await rm(dir, { recursive: true, force: true }); }
