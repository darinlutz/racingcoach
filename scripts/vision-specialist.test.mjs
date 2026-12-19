import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runVision } from '../local-ai/vision-specialist/analyze.ts';

test('Vision Specialist keeps ordered images local, validates output and logs metadata', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'vision-'));
  const home = process.env.HOME;
  process.env.HOME = dir;
  t.after(() => {
    process.env.HOME = home;
    rmSync(dir, { recursive: true, force: true });
  });
  const endpoint = 'http://127.0.0.1:11434';
  const images = ['89504e470d0a1a0a', 'ffd8ff', '524946460000000057454250'].map(hex => Buffer.from(hex, 'hex'));
  const files = images.map((data, i) => {
    const file = join(dir, String(i));
    writeFileSync(file, data);
    return file;
  });
  let content = JSON.stringify({ observations: ['ok'], issues: [], uncertainty: [] });
  const request = t.mock.method(globalThis, 'fetch', async url => Response.json(
    url.endsWith('/api/show') ? { capabilities: ['vision'] } : { done: true, eval_count: 7, message: { content } }
  ));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const args = ['private review', ...files];
  assert.equal(await runVision(args, 'https://example.org'), 1);
  assert.equal(request.mock.callCount(), 0);
  assert.equal(await runVision(args, endpoint), 0);
  const [url, init] = request.mock.calls[1].arguments;
  assert.equal(url, endpoint + '/api/chat');
  assert.equal(init.redirect, 'error');
  const body = JSON.parse(init.body);
  assert.equal(body.keep_alive, 0);
  assert.deepEqual(body.messages[1].images, images.map(data => data.toString('base64')));
  content = '{}';
  assert.equal(await runVision(args, endpoint), 1);
  const log = readFileSync(join(dir, '.claude/vision.jsonl'), 'utf8');
  assert.ok(!log.includes(args[0]));
  const rows = log.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row.success), [false, true, false]);
  assert.equal(rows[1].outputTokens, 7);
});
