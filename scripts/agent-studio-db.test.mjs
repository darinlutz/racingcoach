// Agent Studio against a real database (docs/agent-studio.md): templates seeded and published, executions run through
// the durable queue and the orchestrator in dry-run mode (no model calls), approvals pause and resume, cancel,
// idempotency keys, the subject fixed to the starting Admin, agent versions, and the account's erasure cascade.
//   createdb -h 127.0.0.1 racingcoach_agent_studio_test
//   AGENT_STUDIO_TEST_DATABASE_URL=postgres://127.0.0.1/racingcoach_agent_studio_test npm run test:agent-studio
// Skipped without AGENT_STUDIO_TEST_DATABASE_URL. It drops and recreates the racingcoach schema, so it refuses any
// database that isn't on this computer.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';

const url = process.env.AGENT_STUDIO_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
const skip = !url ? 'AGENT_STUDIO_TEST_DATABASE_URL is not set' : !local ? 'refusing a database that is not local' : false;

let client, users, store, service, queue;
const q = async (sql, params) => (await client.query(sql, params)).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function makeUser(role = 'Admin') {
  const [row] = await q(`INSERT INTO racingcoach."Users" (user_name, email_address, password, role) VALUES ('Tester', $1, 'x', $2) RETURNING id`, [
    `${randomUUID()}@example.test`,
    role,
  ]);
  return users.getUserById(Number(row.id));
}

// Drives the queue until the execution reaches one of the statuses
async function until(id, statuses, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    await queue.tick();
    const exec = await store.readExecution(id);
    if (statuses.includes(exec.status)) {
      const running = await q(`SELECT count(*)::int AS n FROM racingcoach."AgentStudioTasks" WHERE execution_id = $1 AND status = 'running'`, [id]);
      if (running[0].n === 0) return exec;
    }
    if (Date.now() > end) throw new Error(`Execution stayed ${exec.status}: ${exec.error ?? ''}`);
    await sleep(100);
  }
}

describe('Agent Studio with a database', { skip }, () => {
  let admin, workflows;
  const byKey = (key) => workflows.find((w) => w.key === key);

  before(async () => {
    process.env.DATABASE_URL = url;
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    const src = new URL('../src/lib/', import.meta.url);
    users = await import(new URL('users.ts', src).href);
    await users.ensureUserSchema();
    store = await import(new URL('agentStudio/store.ts', src).href);
    service = await import(new URL('agentStudio/service.ts', src).href);
    queue = await import(new URL('agentStudio/queue.ts', src).href);
    admin = await makeUser();
    workflows = await store.listWorkflows();
  });
  after(async () => {
    await client?.end();
    await globalThis.pgPool?.end();
  });

  test('the templates are seeded, and every bound one is published as version 1', () => {
    for (const key of ['post-race-analysis', 'setup-engineering', 'live-race-engineering', '3d-asset-production']) {
      assert.equal(byKey(key)?.publishedVersion, 1, key);
    }
    assert.equal(byKey('visual-coaching')?.publishedVersion, null);
  });

  test('a Post-Race dry run goes through the queue to completion, with events, node runs and no cost', async () => {
    const started = await service.startExecution(admin, { workflowId: byKey('post-race-analysis').id, mode: 'dryRun', input: { userId: 999999 } });
    assert.equal(started.created, true);
    const exec = await until(started.id, ['completed', 'failed']);
    assert.equal(exec.status, 'completed', exec.error ?? '');
    // The subject is the Admin who started it, whatever the input said
    assert.equal(exec.subjectUserId, admin.id);
    assert.equal(exec.input.userId, admin.id);
    assert.equal(exec.costUsd, 0);
    const events = await store.readEvents(started.id);
    assert.ok(events.some((e) => e.type === 'execution.started'));
    assert.ok(events.some((e) => e.type === 'execution.completed'));
    const runs = await store.readNodeRuns(started.id);
    assert.ok(runs.some((r) => r.node_id === 'coach' && r.agent_id === 'driver-coach'));
    // A dry run never publishes
    const effects = await q(`SELECT * FROM racingcoach."AgentStudioEffects" WHERE execution_id = $1`, [started.id]);
    assert.equal(effects.length, 0);
  });

  test('an idempotency key starts one execution', async () => {
    const key = `test-${randomUUID()}`;
    const a = await service.startExecution(admin, { workflowId: byKey('live-race-engineering').id, mode: 'dryRun', input: { question: 'How is my pace?' }, idempotencyKey: key });
    const b = await service.startExecution(admin, { workflowId: byKey('live-race-engineering').id, mode: 'dryRun', input: { question: 'How is my pace?' }, idempotencyKey: key });
    assert.equal(a.id, b.id);
    assert.equal(b.created, false);
    await until(a.id, ['completed', 'failed']);
  });

  test('an approval pauses the execution without a worker, and approving finishes it', async () => {
    const started = await service.startExecution(admin, { workflowId: byKey('setup-engineering').id, mode: 'dryRun', input: { symptom: 'Understeer in slow corners' } });
    const paused = await until(started.id, ['awaitingApproval', 'failed', 'completed']);
    assert.equal(paused.status, 'awaitingApproval', paused.error ?? '');
    const tasks = await q(`SELECT count(*)::int AS n FROM racingcoach."AgentStudioTasks" WHERE execution_id = $1 AND status IN ('queued','running')`, [started.id]);
    assert.equal(tasks[0].n, 0);
    await service.decide(admin, started.id, 'approve', true, 'Looks right');
    await assert.rejects(service.decide(admin, started.id, 'approve', true, 'again'), /isn’t waiting/);
    const done = await until(started.id, ['completed', 'failed']);
    assert.equal(done.status, 'completed', done.error ?? '');
    assert.equal(done.runState.nodes.approve.outcome, 'approved');
  });

  test('cancel stops a paused execution and closes its approval', async () => {
    const started = await service.startExecution(admin, { workflowId: byKey('setup-engineering').id, mode: 'dryRun', input: { symptom: 'Oversteer on exit' } });
    await until(started.id, ['awaitingApproval']);
    await service.cancel(started.id);
    const done = await until(started.id, ['canceled']);
    assert.equal(done.status, 'canceled');
    const approvals = await q(`SELECT status FROM racingcoach."AgentStudioApprovals" WHERE execution_id = $1`, [started.id]);
    assert.deepEqual(approvals.map((a) => a.status), ['canceled']);
    await assert.rejects(service.cancel(started.id), /already finished/);
  });

  test('unknown inputs are refused, and the draft runs only outside production', async () => {
    await assert.rejects(service.startExecution(admin, { workflowId: byKey('post-race-analysis').id, mode: 'dryRun', input: { nope: 1 } }), /no input named nope/);
    await assert.rejects(service.startExecution(admin, { workflowId: byKey('post-race-analysis').id, mode: 'production', useDraft: true }), /only in test or dry-run/);
    await assert.rejects(service.startExecution(admin, { workflowId: byKey('visual-coaching').id, mode: 'test' }), /no published version/);
  });

  test('an agent configuration save is a new version, clamped, and executions keep the version they started with', async () => {
    const first = await store.saveAgentConfig('driver-coach', { timeoutMs: 999_999_999, maxRetries: 9, primaryModel: 'not-a-model' }, 'test', admin.id);
    assert.equal(first.config.timeoutMs, 15 * 60_000);
    assert.equal(first.config.maxRetries, 5);
    assert.equal(first.config.primaryModel, null);
    const started = await service.startExecution(admin, { workflowId: byKey('live-race-engineering').id, mode: 'dryRun', input: { question: 'Box?' } });
    const second = await store.saveAgentConfig('driver-coach', { timeoutMs: 30_000 }, 'test 2', admin.id);
    assert.equal(second.version, first.version + 1);
    const exec = await store.readExecution(started.id);
    assert.equal(exec.agentVersions['driver-coach'], first.version);
    await until(started.id, ['completed', 'failed']);
  });

  test('deleting the account deletes its executions and everything under them', async () => {
    const other = await makeUser();
    const started = await service.startExecution(other, { workflowId: byKey('post-race-analysis').id, mode: 'dryRun' });
    await until(started.id, ['completed', 'failed']);
    await q(`DELETE FROM racingcoach."Users" WHERE id = $1`, [other.id]);
    for (const table of ['AgentStudioExecutions', 'AgentStudioEvents', 'AgentStudioNodeRuns', 'AgentStudioTasks']) {
      const column = table === 'AgentStudioExecutions' ? 'id' : 'execution_id';
      const rows = await q(`SELECT 1 FROM racingcoach."${table}" WHERE ${column} = $1`, [started.id]);
      assert.equal(rows.length, 0, table);
    }
  });
});
