// Agent platform against a local Postgres (docs/agent-platform/TESTING.md): enqueue, claim/lease, complete with a
// shared technical note, schedule tick. Skipped without AGENT_PLATFORM_TEST_DATABASE_URL. Drops and recreates the
// racingcoach schema, so it refuses any database that isn't on this computer.
//   createdb -h 127.0.0.1 racingcoach_agent_test
//   AGENT_PLATFORM_TEST_DATABASE_URL=postgres://127.0.0.1/racingcoach_agent_test npm run test:agent-platform

import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import { readFileSync } from 'node:fs';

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

  test('landscape approvals accumulate on Studio drafts and leave the published revision alone', async () => {
    const { readVersion, appendVersion, studioHistory } = await import('../src/lib/virtualCircuit/studioStore.ts');
    const { ROAD_ATLANTA: base } = await import('../src/lib/virtualCircuit/circuits/roadAtlanta.ts');
    const { studioConfig, checkStudioBuild } = await import('../src/lib/virtualCircuit/studio.ts');
    const outline = JSON.parse(readFileSync(new URL('./fixtures/road-atlanta-outline.json', import.meta.url), 'utf8'));
    const updated = await client.query(`UPDATE racingcoach."Tracks" SET track_outline = $1 WHERE lower(track_key) = $2`,
      [JSON.stringify({ ...outline, kind: 'latlon' }), base.trackKeys[0]]);
    assert.ok(updated.rowCount);
    const run = async objective => {
      const job = await store.enqueueJob({ agentId: 'circuit-supervisor', circuit: base.id, objective,
        payload: { pipeline: 'circuit', objective }, userId: adminId });
      assert.equal((await store.claimJob('mac', [5])).id, job.id);
      await store.completeJob(job.id, 'mac', { findings: {} }, false);
      const pending = await store.getJob(job.id);
      assert.equal(pending.status, 'awaiting_approval', pending.error);
      return pending;
    };
    const trees = await run('vegetation');
    const terrain = await run('terrain');
    assert.equal(await readVersion(base.id), null);
    assert.ok(trees.result.report.after.trees > trees.result.report.before.trees);
    assert.ok(terrain.result.report.changedTerrainVertices > 0);
    await store.decideJob(trees.id, adminId, 'approve');
    await assert.rejects(store.decideJob(trees.id, adminId, 'approve'), /badStatus/);
    const second = await store.decideJob(terrain.id, adminId, 'approve');
    assert.equal(second.result.revision, 2);
    assert.equal(second.result.report.before.trees, trees.result.report.after.trees);
    assert.equal(second.result.report.after.trees, trees.result.report.after.trees);
    assert.match((await studioHistory(base.id))[0].factory, /terrain/);
    assert.equal(await readVersion(base.id, true), null);
    const draft = await readVersion(base.id);
    const validated = studioConfig(base, draft);
    assert.equal(checkStudioBuild(validated, outline), null);
    assert.equal(validated.terrain.detail, 1);
    await appendVersion({ ...validated, status: 'validated' }, 2, adminId);
    await appendVersion({ ...studioConfig(base, await readVersion(base.id)), status: 'published' }, 3, adminId);
    const rejected = await run('terrain');
    await store.decideJob(rejected.id, adminId, 'reject');
    assert.equal((await readVersion(base.id)).version, 4);
    const next = await run('terrain');
    await store.decideJob(next.id, adminId, 'approve');
    assert.equal((await readVersion(base.id)).terrain.detail, 2);
    const published = await readVersion(base.id, true);
    assert.equal(published.terrain.detail, 1);
    assert.deepEqual(published.vegetation, draft.vegetation);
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
