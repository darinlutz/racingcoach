// Agent platform against a local Postgres (docs/agent-platform/TESTING.md): enqueue, claim/lease, complete with a
// shared technical note, schedule tick. Skipped without AGENT_PLATFORM_TEST_DATABASE_URL. Drops and recreates the
// racingcoach schema, so it refuses any database that isn't on this computer.
//   createdb -h 127.0.0.1 racingcoach_agent_test
//   AGENT_PLATFORM_TEST_DATABASE_URL=postgres://127.0.0.1/racingcoach_agent_test npm run test:agent-platform

import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';

const url = process.env.AGENT_PLATFORM_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
const skip = !url ? 'AGENT_PLATFORM_TEST_DATABASE_URL is not set' : !local ? 'refusing a database that is not local' : false;

describe('agent platform with a database', { skip }, () => {
  let client;
  let store;
  let adminId;

  before(async () => {
    process.env.DATABASE_URL = url;
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    store = await import(new URL('../src/lib/agentPlatform/store.ts', import.meta.url).href);
    await store.ensureAgentPlatformSchema();
    const [{ id }] = (await client.query(`INSERT INTO racingcoach."Users" (user_name, email_address, password, role) VALUES ('Admin', 'agent-admin@example.test', 'x', 'Admin') RETURNING id`)).rows;
    adminId = Number(id);
  });

  after(async () => {
    await client?.end();
  });

  test('enqueue, claim, complete records an unapproved shared note; schedules skip circuit agents', async () => {
    await store.saveAgent('resource-probe', { enabled: true }, adminId);
    const job = await store.enqueueJob({ agentId: 'resource-probe', objective: 'Probe once', userId: adminId });
    assert.equal(job.status, 'queued');
    const claimed = await store.claimJob('macbook-pro', [3, 4, 5, 6]);
    assert.equal(claimed?.id, job.id);
    await store.completeJob(job.id, 'macbook-pro', {
      findings: { sharedNote: { scope: 'shared', key: 'kind:resourceProbe', body: 'Probe complete.', confidence: 0.5 } },
      note: 'Probe complete.',
    }, false);
    const memories = await store.listMemories();
    assert.equal(memories[0]?.key, 'kind:resourceProbe');
    assert.equal(memories[0]?.approved, false);
    const approved = await store.approveMemory(memories[0].id, adminId);
    assert.equal(approved.approved, true);

    await assert.rejects(() => store.createSchedule({ agentId: 'circuit-supervisor', cron: '0 7 * * *' }, adminId), /notSchedulable/);
    const now = new Date();
    const cron = `${now.getUTCMinutes()} ${now.getUTCHours()} * * *`;
    const schedule = await store.createSchedule({ agentId: 'resource-probe', cron, enabled: true }, adminId);
    const first = await store.tickSchedules(now);
    assert.ok(first.enqueued.length >= 1);
    const second = await store.tickSchedules(now);
    assert.equal(second.enqueued.length, 0);
    assert.equal(typeof schedule.id, 'number');
  });
});
