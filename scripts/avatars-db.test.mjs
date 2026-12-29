// AI avatars' sessions against a real database, with Runway's and LiveKit's APIs stood in for (docs/ai-avatars.md):
// npm run test:avatars
//
//   createdb -h 127.0.0.1 rc_avatars_test
//   AVATARS_TEST_DATABASE_URL=postgres://127.0.0.1:5432/rc_avatars_test npm run test:avatars
// Skipped without AVATARS_TEST_DATABASE_URL. It drops and recreates the racingcoach schema, so it refuses any database
// that isn't on this computer.

import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import pg from 'pg';

const url = process.env.AVATARS_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
const skip = !url ? 'AVATARS_TEST_DATABASE_URL is not set' : !local ? 'refusing a database that is not local' : false;

let store, rules, users, erasure, client;
let runway; // what the stand-in was asked, and whether it's down
const q = async (sql, params) => (await client.query(sql, params)).rows;
const claims = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

async function driver(membershipLevel = 'Gold', role = 'User') {
  const [row] = await q(
    `INSERT INTO racingcoach."Users" (user_name, email_address, password, role, membership_level) VALUES ('Private Name', $1, 'x', $2, $3) RETURNING id`,
    [`${randomUUID()}@example.test`, role, membershipLevel]
  );
  return { id: Number(row.id), role, membershipLevel };
}
const session = async (id) => (await q('SELECT * FROM racingcoach."AvatarSessions" WHERE id = $1', [id]))[0];
const report = (over = {}) => ({ live: true, initMs: 7000, replies: 1, interruptions: 0, responseMs: [2500], lastExchangeId: null, errorCode: null, ...over });

describe('AI avatar sessions', { skip }, () => {
  before(async () => {
    Object.assign(process.env, {
      DATABASE_URL: url, RUNWAY_API_KEY: 'key_test', RUNWAY_COACH_CHARACTER_ID: randomUUID(),
      LIVEKIT_URL: 'wss://avatars.invalid', LIVEKIT_API_KEY: 'lk', LIVEKIT_API_SECRET: 'secret-secret-secret-secret-secret',
    });
    globalThis.fetch = async (input, init) => {
      const target = new URL(input.url ?? input);
      const method = init?.method ?? input.method ?? 'GET';
      runway.calls.push(`${method.toUpperCase()} ${target.host} ${target.pathname}`);
      if (target.host === 'avatars.invalid') return Response.json({});
      assert.equal(target.host, 'api.dev.runwayml.com', 'nothing else is called');
      if (runway.down) return Response.json({ error: 'Down for key_test' }, { status: 400 });
      if (method.toUpperCase() === 'DELETE') return new Response(null, { status: 204 });
      runway.created = JSON.parse(init.body);
      return Response.json({ id: randomUUID() });
    };
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    const src = new URL('../src/lib/', import.meta.url);
    users = await import(new URL('users.ts', src).href);
    store = await import(new URL('avatars/store.ts', src).href);
    rules = await import(new URL('avatars/rules.ts', src).href);
    erasure = await import(new URL('dataErasure.ts', src).href);
    await users.ensureUserSchema();
  });
  beforeEach(async () => {
    runway = { calls: [], down: false, created: null };
    await q('DELETE FROM racingcoach."AvatarSessions"');
    await store.setAvatarSettings(rules.DEFAULT_AVATAR_SETTINGS, null);
  });
  after(async () => {
    await client?.end();
    await globalThis.pgPool?.end();
  });

  test('a session: started, reported, ended once, costed and cleared at Runway', async () => {
    const user = await driver();
    const started = await store.startAvatar(user, 'raceCoach');
    assert.equal(started.maxSeconds, 600);
    assert.equal(await store.reportAvatar(user.id, started.id, report()), 'raceCoach');
    await q(`UPDATE racingcoach."AvatarSessions" SET live_at = now() - interval '26 seconds' WHERE id = $1`, [started.id]);
    assert.deepEqual(await Promise.all([store.endAvatar(user.id, started.id, 'user'), store.endAvatar(user.id, started.id, 'user')]).then((r) => r.sort()), [false, true]);
    const row = await session(started.id);
    assert.deepEqual([row.status, row.end_reason, row.estimated_credits, row.tier, row.init_ms, row.response_ms], ['ended', 'user', 10, 'Gold', 7000, [2500]]);
    assert.ok(row.provider_cleared_at);
    assert.equal(runway.calls.filter((c) => c.includes(`DELETE api.dev.runwayml.com /v1/avatar_conversations/${row.provider_session_id}`)).length, 1);
    assert.equal(await store.reportAvatar(user.id, started.id, report()), null, 'over');
  });

  test('the browser gets one room, briefly, and can’t publish media; Runway gets nothing about the driver', async () => {
    const user = await driver();
    const started = await store.startAvatar(user, 'raceCoach');
    const token = claims(started.connection.token);
    assert.equal(token.video.room, `avatar-${started.id}`);
    assert.equal(token.video.canPublish, false);
    assert.ok(token.exp - Date.now() / 1000 <= 301);
    const sent = JSON.stringify([runway.created, claims(runway.created.integration.token)]);
    assert.doesNotMatch(sent, /Private Name|example\.test|key_test|secret-secret/);
    assert.deepEqual(Object.keys(runway.created).sort(), ['avatar', 'integration', 'maxDuration', 'model']);
    assert.doesNotMatch(JSON.stringify(started), /key_test|secret-secret/);
  });

  test('one account can’t touch another’s session', async () => {
    const [mine, theirs] = [await driver(), await driver()];
    const started = await store.startAvatar(mine, 'raceCoach');
    assert.equal(await store.reportAvatar(theirs.id, started.id, report()), null);
    assert.equal(await store.endAvatar(theirs.id, started.id, 'user'), false);
    assert.equal((await session(started.id)).ended_at, null);
  });

  test('who may: Bronze never reaches Runway, nor does anyone while avatars are off', async () => {
    assert.deepEqual(await store.startAvatar(await driver('Bronze'), 'raceCoach'), { refusal: 'notIncluded' });
    await store.setAvatarSettings({ ...rules.DEFAULT_AVATAR_SETTINGS, enabled: false }, null);
    assert.deepEqual(await store.startAvatar(await driver('Gold', 'Admin'), 'raceCoach'), { refusal: 'off' });
    assert.deepEqual(runway.calls, []);
  });

  test('the last place goes to one of several starting together, and a second tab replaces the first', async () => {
    await store.setAvatarSettings({ ...rules.DEFAULT_AVATAR_SETTINGS, maxConcurrent: 1 }, null);
    const drivers = [await driver(), await driver(), await driver()];
    const results = await Promise.all(drivers.map((d) => store.startAvatar(d, 'raceCoach')));
    assert.equal(results.filter((r) => 'id' in r).length, 1);
    assert.equal(results.filter((r) => r.refusal === 'busy').length, 2);
    const winner = drivers[results.findIndex((r) => 'id' in r)];
    const again = await store.startAvatar(winner, 'raceCoach');
    assert.ok('id' in again);
    assert.equal((await session(results.find((r) => 'id' in r).id)).end_reason, 'superseded');
  });

  test('one account starting in several tabs at once ends up with one session, the others cleared at Runway', async () => {
    const user = await driver();
    const results = await Promise.all([1, 2, 3].map(() => store.startAvatar(user, 'raceCoach')));
    const rows = await q('SELECT * FROM racingcoach."AvatarSessions" WHERE user_id = $1', [user.id]);
    assert.equal(rows.filter((r) => !r.ended_at).length, 1);
    assert.ok(results.some((r) => 'id' in r));
    for (const row of rows.filter((r) => r.ended_at)) assert.deepEqual([row.end_reason, Boolean(row.provider_cleared_at), row.estimated_credits], ['superseded', true, 2]);
  });

  test('the budget counts running sessions at their longest', async () => {
    // $1 is under 5 minutes, and a running session holds all of it
    await store.setAvatarSettings({ ...rules.DEFAULT_AVATAR_SETTINGS, dailyLimitUsd: 1 }, null);
    const started = await store.startAvatar(await driver(), 'raceCoach');
    assert.ok(started.maxSeconds < 300);
    assert.deepEqual(await store.startAvatar(await driver(), 'raceCoach'), { refusal: 'budget' });
  });

  test('a failed start costs nothing, frees its place and says why without the key', async () => {
    const user = await driver();
    runway.down = true;
    await assert.rejects(store.startAvatar(user, 'raceCoach'));
    const [row] = await q('SELECT * FROM racingcoach."AvatarSessions" WHERE user_id = $1', [user.id]);
    assert.deepEqual([row.status, row.error_code, row.estimated_cost_usd], ['failed', 'http400', 0]);
    assert.doesNotMatch(row.error_message, /key_test/);
    runway.down = false;
    assert.ok('id' in (await store.startAvatar(user, 'raceCoach')));
  });

  test('the sweep ends a session whose browser went away, and tries Runway again until it’s cleared', async () => {
    const user = await driver();
    const { id } = await store.startAvatar(user, 'raceCoach');
    await store.sweepAvatarSessions();
    assert.equal((await session(id)).ended_at, null, 'still being used');
    await q(`UPDATE racingcoach."AvatarSessions" SET last_seen_at = now() - interval '2 minutes' WHERE id = $1`, [id]);
    runway.down = true;
    await store.sweepAvatarSessions();
    assert.deepEqual([(await session(id)).end_reason, (await session(id)).provider_cleared_at], ['abandoned', null]);
    runway.down = false;
    await q(`UPDATE racingcoach."AvatarSessions" SET ended_at = now() - interval '1 minute' WHERE id = $1`, [id]);
    await store.sweepAvatarSessions();
    assert.ok((await session(id)).provider_cleared_at);
  });

  test('the driver’s switch, and an erasure ending the session at Runway before its row goes', async () => {
    const user = await driver();
    assert.deepEqual(await store.avatarOffer(user, 'raceCoach'), { enabled: true });
    await store.setAvatarPreference(user.id, false);
    assert.deepEqual(await store.avatarOffer(user, 'raceCoach'), { enabled: false });
    assert.equal(await store.avatarOffer(await driver('Bronze'), 'raceCoach'), null);
    const { id } = await store.startAvatar(user, 'raceCoach');
    const provider = (await session(id)).provider_session_id;
    await erasure.eraseCategories(user.id, ['aiUsage'], randomUUID()).catch(() => undefined);
    assert.ok(runway.calls.includes(`DELETE api.dev.runwayml.com /v1/realtime_sessions/${provider}`));
    const overview = await store.readAvatarOverview();
    assert.equal(overview.active, 0);
  });
});
