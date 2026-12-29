// DRIVER_RATING_TEST_DATABASE_URL=postgres://localhost/fresh_db node --experimental-transform-types --test scripts/driver-rating-db.test.mjs
// Requires an empty local test database. Never drop a schema or use the application's DATABASE_URL.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, before, beforeEach, describe, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import pg from 'pg';

const url = process.env.DRIVER_RATING_TEST_DATABASE_URL;
let query, transaction, eraseCategory, store, jobs, coach, admin, view, actor;

async function driver(role = 'User') {
  const [row] = await query(
    `INSERT INTO "Users" (user_name, email_address, password, role)
    VALUES ('Test Driver', gen_random_uuid()::text || '@example.test', 'x', $1) RETURNING id, role`,
    [role]
  );
  return row;
}

// Simulate uploads on a track without focus areas. The rating uses lap times and incidents alone.
async function laps(id, session, first = 1, last = 10, minutesAgo = 60) {
  const csv = 'Speed,LapDistPct,Brake,Throttle\n20,0.1,0,1\n';
  await query(
    `INSERT INTO "CollectorLaps" (user_id, client_lap_id, track, car, driver, iracing_session_id,
    iracing_subsession_id, session_num, session_type, lap_number, lap_time_seconds, sample_count,
    missing_samples, incidents, pit_road, off_track, recorded_at, completed_at, uploaded_at, expires_at, csv_bytes, csv_gzip)
    SELECT $1, gen_random_uuid(), 'Testville', 'Test GT', 'Test Driver', $2, $2, 0, 'Practice',
      n, 90 + n * 0.05, 5400, 0, 0, false, false, t, t, t, now() + interval '1 day', $6, $7
    FROM generate_series($3::int, $4::int) n,
      LATERAL (SELECT now() - $5 * interval '1 minute' - ($4 - n) * interval '90 seconds' AS t) times`,
    [id, session, first, last, minutesAgo, csv.length, gzipSync(csv)]
  );
}

const processLaps = (id) => store.processDriver(id, { includeBeforeActivation: true });

describe('Driver Rating on PostgreSQL', { skip: !url && 'DRIVER_RATING_TEST_DATABASE_URL is not set' }, () => {
  before(async () => {
    const parsed = new URL(url);
    assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) && !parsed.search, 'local test database only');
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const result = await client.query("SELECT to_regnamespace('racingcoach') AS existing");
      assert.equal(result.rows[0].existing, null, 'use a fresh disposable database');
    } finally {
      await client.end();
    }
    process.env.DATABASE_URL = url;
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    // Fail at the AI call boundary, before any provider can be contacted. Keep the real coaching reads and writes.
    register(
      'data:text/javascript,' +
        encodeURIComponent(`
      const mocks = {
        '@/lib/siteSettings': 'export const getEnableAiFeatures = async () => true',
        '@/lib/meteredServices': 'export const meteredServicesOn = async () => true',
        '@/lib/rateLimits': 'export async function siteAiCall() { globalThis.ratingAiAttempts++; throw Error("simulated AI outage") }'
      };
      export function resolve(name, context, next) {
        if ((context.parentURL?.endsWith('/driverRating/coach.ts') || context.parentURL?.endsWith('/progressNotes/progressNote.ts')) && mocks[name])
          return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mocks[name]) };
        return next(name, context);
      }
    `)
    );
    globalThis.ratingAiAttempts = 0;
    ({ query, transaction } = await import('../src/lib/db.ts'));
    await (await import('../src/lib/users.ts')).ensureUserSchema();
    ({ eraseCategory } = await import('../src/lib/dataErasure.ts'));
    store = await import('../src/lib/driverRating/store.ts');
    jobs = await import('../src/lib/driverRating/jobs.ts');
    coach = await import('../src/lib/driverRating/coach.ts');
    admin = await import('../src/lib/driverRating/admin.ts');
    view = (await import('../src/lib/driverRating/view.ts')).readDriverRatingView;
    actor = await driver('Admin');
    assert.deepEqual(await store.readRatingSettings(), { mode: 'off', activatedAt: null });
  });

  after(async () => {
    await globalThis.pgPool?.end();
  });

  beforeEach(async () => {
    if ((await store.readRatingSettings()).mode !== 'everyone') await store.saveRatingSettings('everyone', actor.id);
  });

  test('off, admins and everyone gate the card and preserve the first activation time', async () => {
    const user = await driver();
    await store.saveRatingSettings('off', actor.id);
    await laps(user.id, 1);
    assert.equal(await view(actor), null);
    assert.deepEqual(await jobs.runScan(), { queued: 0, processed: 0 });
    const settings = await store.saveRatingSettings('admins', actor.id);
    assert.ok(settings.activatedAt);
    assert.equal(await view(user), null);
    assert.equal((await view(actor)).status, 'noLaps');
    assert.equal((await store.saveRatingSettings('everyone', actor.id)).activatedAt, settings.activatedAt);
    assert.equal((await view(user)).status, 'pending');
    assert.equal((await store.processDriver(user.id)).skipped.beforeActivation, 1);
    await query('DELETE FROM "Users" WHERE id = $1', [user.id]);
  });

  test('concurrent scans enqueue once and wait for the last upload to settle', async () => {
    const user = await driver();
    await laps(user.id, 9, 1, 10, 0);
    const counts = await Promise.all([store.enqueueNewLaps(), store.enqueueNewLaps()]);
    assert.deepEqual(counts.sort(), [0, 1]);
    assert.deepEqual(await store.settledQueue(10), []);
    assert.equal((await store.processDriver(user.id)).skipped.unsettled, 1);
    await query(`UPDATE "CollectorLaps" SET uploaded_at = now() - interval '30 minutes' WHERE user_id = $1`, [user.id]);
    await query(`UPDATE "DriverRatingQueue" SET touched_at = now() - interval '30 minutes' WHERE user_id = $1`, [user.id]);
    assert.deepEqual(await jobs.runScan(), { queued: 0, processed: 1 });
    assert.equal((await view(user)).status, 'rated');
    assert.deepEqual(await query('SELECT * FROM "DriverRatingQueue" WHERE user_id = $1', [user.id]), []);
  });

  test('a short session becomes rateable after late uploads, and replay is idempotent', async () => {
    const user = await driver();
    await laps(user.id, 2, 1, 2, 72);
    assert.equal((await processLaps(user.id)).assessed[0].status, 'insufficient');
    assert.equal((await view(user)).status, 'notAssessable');
    await laps(user.id, 2, 3);
    assert.equal((await processLaps(user.id)).assessed[0].status, 'assessed');
    assert.equal((await processLaps(user.id)).skipped.unchanged, 1);
    const card = await view(user);
    assert.equal(card.status, 'rated');
    assert.equal(card.sessions, 1);
    assert.equal(card.history.length, 1);
    const data = await admin.inspectDriver(user.id);
    assert.equal(data.sessions.length, 1);
    assert.equal(data.sessions[0].lap_count, 10);
    assert.ok(data.sessions[0].evidence);
    await query(`UPDATE "DriverSessionAssessments" SET evidence_expires_at = now() - interval '1 day' WHERE user_id = $1`, [user.id]);
    assert.equal(await store.stripExpiredEvidence(), 1);
    assert.equal((await admin.inspectDriver(user.id)).sessions[0].evidence, null);
    assert.equal((await view(user)).displayed, card.displayed);
  });

  test('a concurrent worker skips the locked driver and concurrent replays preserve one history', async () => {
    const { id } = await driver();
    await laps(id, 3);
    await transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('driver_rating_process'), $1)", [id]);
      assert.equal((await processLaps(id)).locked, true);
    });
    const results = await Promise.all([processLaps(id), processLaps(id)]);
    assert.equal(results.flatMap((r) => r.assessed).length, 1);
    const replays = await Promise.all([store.rebuildRating(id, 'rebuild'), store.rebuildRating(id, 'rebuild')]);
    assert.ok(replays.every((r) => !r.changed));
    assert.equal((await admin.inspectDriver(id)).history.length, 1);
  });

  test('AI failure stores fallback facts once without changing the rating', async () => {
    const user = await driver();
    await laps(user.id, 4);
    await processLaps(user.id);
    const before = await view(user);
    const attempts = globalThis.ratingAiAttempts;
    const result = await coach.refreshCoaching(user.id);
    assert.equal(globalThis.ratingAiAttempts, attempts + 1);
    assert.equal(result.status, 'fallback');
    assert.equal(result.assessment, null);
    assert.ok(result.facts);
    assert.equal(await coach.refreshCoaching(user.id), null);
    const after = await view(user);
    assert.equal(after.coaching.status, 'fallback');
    assert.equal(after.displayed, before.displayed);
  });

  test('the progress agent writes one note per settled session, said once over the radio', async () => {
    const notes = await import('../src/lib/progressNotes/progressNote.ts');
    const user = await driver();
    await laps(user.id, 11, 1, 10, 120);
    await laps(user.id, 12, 1, 10, 60);
    const result = await processLaps(user.id);
    const keys = result.assessed.map((a) => a.key);
    assert.equal(keys.length, 2);
    await notes.writeProgressNotes(user.id, keys);
    await notes.writeProgressNotes(user.id, keys);
    const rows = await query('SELECT status, note, practice, facts FROM "DriverProgressNotes" WHERE user_id = $1 ORDER BY ended_at', [user.id]);
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.status === 'fallback'));
    assert.equal(rows[1].facts.earlierHere, 1);
    const rating = (await view(user)).displayed;
    assert.match(rows[1].note, new RegExp(rating.toFixed(2).replace('.', '\\.')));
    const latest = await notes.readLatestProgressNote(user.id);
    assert.equal(latest.playedAt, null);
    const spoken = await notes.takeProgressNoteForRadio(user.id, 'en', () => true);
    assert.ok(spoken.lines.length > 0);
    assert.equal(await notes.takeProgressNoteForRadio(user.id, 'en', () => true), null);
    assert.ok((await notes.readLatestProgressNote(user.id)).playedAt);
  });

  test('debrief erasure clears derived data but leaves laps', async () => {
    const user = await driver();
    await laps(user.id, 5);
    await processLaps(user.id);
    await coach.refreshCoaching(user.id);
    await transaction((client) => eraseCategory(client, user.id, 'debriefs'));
    assert.equal((await view(user)).status, 'pending');
    const data = await admin.inspectDriver(user.id);
    assert.equal(data.state, null);
    for (const key of ['sessions', 'contexts', 'history', 'coaching']) assert.deepEqual(data[key], []);
  });

  test('backfill supports cancellation, dry run, resume and repeat without duplicating history', async () => {
    const { id } = await driver();
    await laps(id, 6);
    const canceled = await jobs.createJob('backfill', { userId: id }, actor.id);
    assert.equal(await jobs.cancelJob(canceled, actor.id), true);
    assert.equal(await jobs.runJobTick(), false);
    for (const dryRun of [true, false, false]) {
      const jobId = await jobs.createJob('backfill', { userId: id, dryRun }, actor.id);
      const read = async () => (await jobs.listJobs()).find((job) => job.id === jobId);
      assert.equal(await jobs.runJobTick(), true);
      const running = await read();
      assert.equal(running.status, 'running', running.error);
      assert.equal(running.progress.drivers, 1);
      assert.equal(running.progress.sessionsFound, 1);
      assert.equal(running.progress.failed, 0);
      if (dryRun) assert.equal(running.progress.assessed, 1);
      assert.equal(await jobs.runJobTick(), true);
      const done = await read();
      assert.equal(done.status, 'completed', done.error);
      assert.equal(done.progress.drivers, 1);
      const data = await admin.inspectDriver(id);
      assert.equal(data.sessions.length, dryRun ? 0 : 1);
      assert.equal(data.history.length, dryRun ? 0 : 1);
      if (!dryRun) assert.equal(data.history[0].reason, 'backfill');
    }
  });

  test('configuration simulation is read-only and activation rescores stored metrics', async () => {
    const { id } = await driver();
    await laps(id, 7);
    await processLaps(id);
    const original = await store.activeConfig();
    await assert.rejects(store.saveConfig({}, 'invalid', actor.id), store.ConfigInvalidError);
    const config = structuredClone(original.config);
    config.eligibility.minSessionLaps = 12;
    config.weights.pace -= 5;
    config.weights.consistency += 5;
    const simulation = await admin.simulateDriver(id, config);
    assert.deepEqual(simulation.problems, []);
    assert.equal(simulation.active.timeline.length, 1);
    assert.equal(simulation.candidate.timeline.length, 0);
    const saved = await store.saveConfig(config, 'raise lap minimum', actor.id);
    assert.equal(saved.active, false);
    assert.equal((await store.activeConfig()).version, original.version);
    assert.equal((await admin.inspectDriver(id)).sessions[0].status, 'assessed');
    try {
      const activated = await store.activateConfig(saved.version, actor.id, true);
      assert.ok(activated.jobId);
      assert.ok(await jobs.cancelJob(activated.jobId, actor.id));
      const pending = await view({ id, role:'User' });
      assert.equal(pending.categories.find(c => c.category === 'pace').weight, original.config.weights.pace);
      assert.deepEqual(
        (await store.listConfigs()).filter((c) => c.active).map((c) => c.version),
        [saved.version]
      );
      await store.rebuildRating(id, 'methodology', actor.id);
      const data = await admin.inspectDriver(id);
      assert.equal(data.sessions[0].config_version, saved.version);
      assert.equal(data.sessions[0].status, 'insufficient');
      assert.ok(data.history.find((row) => row.config_version === original.version).superseded_at);
      assert.equal(data.history.find((row) => !row.superseded_at).reason, 'methodology');
      assert.equal(data.state?.displayed ?? null, null);
    } finally {
      await store.activateConfig(original.version, actor.id);
    }
    await store.rebuildRating(id, 'methodology', actor.id);
    assert.equal((await admin.inspectDriver(id)).sessions[0].status, 'assessed');
  });

  test('the inspector reprocesses only the selected session and the coach reads current measured evidence', async () => {
    const user = await driver();
    await laps(user.id, 81, 1, 10, 180);
    await laps(user.id, 82);
    await processLaps(user.id);
    const data = await admin.inspectDriver(user.id);
    const assessmentId = data.sessions[0].id;
    await assert.rejects(jobs.createJob('recalculate', { userId: actor.id, assessmentId }, actor.id));
    const id = await jobs.createJob('recalculate', { userId: user.id, assessmentId }, actor.id);
    await jobs.runJobTick();
    await jobs.runJobTick();
    const job = (await jobs.listJobs()).find((j) => j.id === id);
    assert.equal(job.status, 'completed', job.error);
    assert.equal(job.progress.assessed, 1);
    assert.equal(job.progress.sessionsFound, 1);
    const { ratingCoachContext } = await import('../src/lib/driverRating/coachContext.ts');
    assert.match(await ratingCoachContext(user, 1000), /Testville/);
    assert.equal(await ratingCoachContext(actor, 1000), '');
    assert.ok((await admin.readOverview()).counts.rated > 0);
  });

  // Opt in after a production build. All test sessions and requests use this suite's isolated database.
  test(
    'built dashboard, account isolation and Admin authorization over HTTP',
    { skip: !process.env.DRIVER_RATING_HTTP_TEST, timeout: 45000 },
    async () => {
      const { spawn } = await import('node:child_process');
      const { randomBytes, createHash } = await import('node:crypto');
      const { once } = await import('node:events');
      const { createServer } = await import('node:net');
      const socket = createServer().listen(0, '127.0.0.1');
      await once(socket, 'listening');
      const port = socket.address().port;
      await new Promise((resolve) => socket.close(resolve));
      const origin = 'http://127.0.0.1:' + port;
      const user = await driver();
      await laps(user.id, 89);
      await processLaps(user.id);
      async function auth(id) {
        const token = randomBytes(32).toString('hex');
        await query('INSERT INTO "Sessions" (token_hash,user_id,expires_at) VALUES ($1,$2,$3)', [
          createHash('sha256').update(token).digest('hex'),
          id,
          Date.now() + 120000,
        ]);
        return { cookie: 'session=' + token };
      }
      const adminHeaders = await auth(actor.id);
      const headers = await auth(user.id);
      const server = spawn(process.execPath, ['.next/standalone/server.js'], {
        env: {
          ...process.env,
          NODE_ENV: 'production',
          HOSTNAME: '127.0.0.1',
          PORT: String(port),
          BACKGROUND_JOBS: 'off',
          SITE_URL: origin,
          DATABASE_URL: url,
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      try {
        await new Promise((resolve, reject) => {
          server.on('exit', () => reject(Error('Test server exited')));
          server.stdout.on('data', (chunk) => {
            if (chunk.toString().includes('Ready')) resolve();
          });
        });
        assert.equal((await fetch(origin + '/api/driver-rating')).status, 401);
        assert.equal((await fetch(origin + '/api/admin/driver-rating', { headers })).status, 404);
        const own = await fetch(origin + '/api/driver-rating?driver=' + actor.id, { headers });
        assert.equal(own.status, 200);
        assert.equal((await own.json()).displayed, (await view(user)).displayed);
        assert.equal((await fetch(origin + '/api/admin/driver-rating', { headers: adminHeaders })).status, 200);
        const all = await fetch(origin + '/api/admin/driver-rating/jobs', {
          method: 'POST',
          headers: { ...adminHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'backfill', dryRun: false }),
        });
        assert.equal(all.status, 400);
        for (const [path, authHeaders, marker] of [
          ['/my-dashboard', headers, 'dashboard-rating'],
          ['/admin/driver-rating', adminHeaders, 'Scoring Configuration'],
        ]) {
          const res = await fetch(origin + path, { headers: authHeaders, redirect: 'manual' });
          assert.equal(res.status, 200, path);
          assert.ok((await res.text()).includes(marker), path);
        }
      } finally {
        server.kill();
      }
    }
  );

  test('account deletion cascades through rating data and targeted jobs', async () => {
    const { id } = await driver();
    await laps(id, 8);
    await processLaps(id);
    await coach.refreshCoaching(id);
    await jobs.createJob('rebuild', { userId: id }, actor.id);
    await store.enqueueNewLaps();
    const tables = [
      'DriverSessionAssessments',
      'DriverContextPerformance',
      'DriverRatingStates',
      'DriverRatingHistory',
      'DriverCoachingAssessments',
      'DriverRatingQueue',
      'DriverRatingJobs',
    ];
    const check = async (present) => {
      for (const table of tables) {
        const rows = await query(`SELECT 1 FROM "${table}" WHERE user_id = $1`, [id]);
        assert.equal(rows.length > 0, present, table);
      }
    };
    await check(true);
    const ratedBefore = (await admin.readOverview()).counts.rated;
    await query('DELETE FROM "Users" WHERE id = $1', [id]);
    await check(false);
    assert.equal((await query('SELECT 1 FROM "DriverRatingAudit" WHERE user_id = $1', [id])).length, 0);
    assert.equal((await admin.readOverview()).counts.rated, ratedBefore - 1);
  });

  test('live launch enables everyone once, backfills retained history and preserves later Admin choices', async () => {
    const { launchDriverRating } = await import('../src/lib/driverRating/schema.ts');
    const ordinary = await driver();
    const coachUser = await driver('Coach');
    await laps(ordinary.id, 301);
    await laps(coachUser.id, 302);
    await laps(actor.id, 303);
    const uploading = await driver();
    await laps(uploading.id, 304, 1, 10, 0);
    await query(`DELETE FROM "SiteSettings" WHERE key IN ('driver_rating', 'driver_rating_scan')`);
    const launches = await Promise.all([transaction(launchDriverRating), transaction(launchDriverRating)]);
    assert.equal(launches.filter(Boolean).length, 1);
    const id = launches.find(Boolean);
    const mode = async () => (await query(`SELECT value::jsonb->>'mode' AS mode FROM "SiteSettings" WHERE key='driver_rating'`))[0].mode;
    assert.equal(await mode(), 'everyone');
    const read = async () => (await jobs.listJobs()).find(j => j.id === id);
    assert.equal((await read()).userId, null);
    assert.equal((await read()).dryRun, false);
    for (let i = 0; i < 20 && !(await read()).progress.done; i++) await jobs.runJobTick();
    const job = await read();
    assert.equal(job.status, 'completed', job.error);
    assert.equal(job.progress.failed, 0);
    for (const user of [ordinary, coachUser, actor]) assert.equal((await view(user)).status, 'rated');
    assert.equal((await view(uploading)).status, 'pending');
    await query(`UPDATE "CollectorLaps" SET uploaded_at=now()-interval '30 minutes' WHERE user_id=$1`, [uploading.id]);
    await query(`UPDATE "DriverRatingQueue" SET touched_at=now()-interval '30 minutes' WHERE user_id=$1`, [uploading.id]);
    await jobs.runScan();
    assert.equal((await view(uploading)).status, 'rated');
    await store.saveRatingSettings('off', actor.id);
    assert.equal(await transaction(launchDriverRating), null);
    assert.equal(await mode(), 'off');
  });
});
