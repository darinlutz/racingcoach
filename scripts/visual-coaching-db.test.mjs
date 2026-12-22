// Visual Coaching progress, saved lessons and practice against a real database (Phase 6): npm run test:visual-coaching
//
// Runs src/lib/visualCoaching/progressStore.ts against a disposable local Postgres, e.g.
//   createdb -h 127.0.0.1 rc_visual_test
//   VISUAL_COACHING_TEST_DATABASE_URL=postgres://127.0.0.1:5432/rc_visual_test npm run test:visual-coaching
// Skipped without VISUAL_COACHING_TEST_DATABASE_URL. It drops and recreates the racingcoach schema, so it refuses any
// database that isn't on this computer.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import pg from 'pg';

const url = process.env.VISUAL_COACHING_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
const skip = !url ? 'VISUAL_COACHING_TEST_DATABASE_URL is not set' : !local ? 'refusing a database that is not local' : false;

let store, users, client;
const q = async (sql, params) => (await client.query(sql, params)).rows;

async function makeUser(role = 'Admin') {
  const [row] = await q(
    `INSERT INTO racingcoach."Users" (user_name, email_address, password, role) VALUES ('Test Driver', $1, 'x', $2) RETURNING id`,
    [`${randomUUID()}@example.test`, role]
  );
  return Number(row.id);
}

const facts = (areaIndex = 1, template = 'trail-braking') => {
  const source = { kind: 'template', trackKey: 'paulricard gp', car: 'Ferrari 296 GT3', areaIndex, lapId: 5, template };
  return {
    key: `t:paulricard gp|Ferrari 296 GT3|${areaIndex}|${template}`, source, generatedId: null, trackKey: 'paulricard gp', car: 'Ferrari 296 GT3',
    areaIndex, areaName: `T${areaIndex}`, template, finding: 'noTrail', title: `Lesson ${areaIndex}`, difficulty: 'intermediate', durationMs: 60_000,
  };
};

async function addPractice(userId, f, { status = 'active', evaluation = null, expired = false } = {}) {
  const [row] = await q(
    `INSERT INTO racingcoach."VisualCoachingPractice"
       (user_id, lesson_key, source, track_key, car, area_index, area_name, template, finding, title, instructions, metric, evidence_id,
        unit, goal, reference_id, difficulty, driver_rating, plan, baseline, evaluation, status, evaluated_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'Brake while turning in.', 'trailBrakeDistance', 'ev-trail-brake', 'm', 'closer', 'ref-1',
             'intermediate', 5.4, '{"laps":5,"closeShare":0.5}', '{"laps":[],"compareTo":null}', $11, $12, now(),
             CASE WHEN $13 THEN now() - interval '1 day' ELSE now() + interval '365 days' END)
     RETURNING id`,
    [userId, f.key, JSON.stringify(f.source), f.trackKey, f.car, f.areaIndex, f.areaName, f.template, f.finding, f.title, evaluation && JSON.stringify(evaluation), status, expired]
  );
  return Number(row.id);
}

describe('Visual Coaching progress store', { skip }, () => {
  before(async () => {
    process.env.DATABASE_URL = url;
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    const src = new URL('../src/lib/', import.meta.url);
    users = await import(new URL('users.ts', src).href);
    store = await import(new URL('visualCoaching/progressStore.ts', src).href);
    await users.ensureUserSchema();
  });

  after(async () => {
    await client?.end();
    await globalThis.pgPool?.end();
  });

  test('opening and playing a lesson: views, position, completion only goes up', async () => {
    const id = await makeUser();
    const f = facts();
    await store.recordProgress(id, f, 'open', 0);
    await store.recordProgress(id, f, 'open', 0);
    assert.equal(await store.recordPositionByKey(id, f.key, 30_000), true);
    let [row] = await store.listProgress(id);
    assert.equal(row.views, 2);
    assert.equal(row.completionPct, 50);
    assert.equal(row.completedAt, null);
    await store.recordPositionByKey(id, f.key, 55_000);
    await store.recordPositionByKey(id, f.key, 10_000);
    [row] = await store.listProgress(id);
    assert.equal(row.completionPct, 92);
    assert.ok(row.completedAt, 'played past 90% counts as complete');
    assert.equal(row.positionMs, 10_000);
    // Positions past the end are clamped; another driver's key is untouched
    await store.recordPositionByKey(id, f.key, 999_999);
    assert.equal((await store.listProgress(id))[0].positionMs, 60_000);
    const other = await makeUser();
    assert.equal(await store.recordPositionByKey(other, f.key, 1000), false);
    assert.deepEqual(await store.listProgress(other), []);
  });

  test('saving and removing a bookmark', async () => {
    const id = await makeUser();
    const f = facts(2);
    await store.setSaved(id, f, true);
    let [row] = await store.listProgress(id);
    assert.equal(row.saved, true);
    assert.equal(row.views, 0);
    assert.equal(await store.unsaveByKey(id, f.key), true);
    [row] = await store.listProgress(id);
    assert.equal(row.saved, false);
    assert.equal(await store.unsaveByKey(await makeUser(), f.key), false);
  });

  test('practice: one active per lesson, stopped and deleted by its owner only, expired ones hidden', async () => {
    const id = await makeUser();
    const f = facts(3);
    const first = await addPractice(id, f);
    await assert.rejects(addPractice(id, f), /visual_coaching_practice_active/);
    assert.equal(await store.stopPractice(await makeUser(), first), false);
    assert.equal(await store.stopPractice(id, first), true);
    await addPractice(id, f);
    await addPractice(id, facts(4), { expired: true });
    const list = await store.listPractice(id);
    assert.equal(list.length, 2);
    assert.equal(list[0].status, 'active');
    assert.equal(list[0].driverRating, 5.4);
    assert.equal(await store.deletePractice(await makeUser(), first), false);
    assert.equal(await store.deletePractice(id, first), true);
  });

  test('the dashboard summary reads stored rows only', async () => {
    const id = await makeUser();
    assert.deepEqual(await store.readVisualCoachingSummary(id), { focus: null, continueLesson: null, improvement: null });
    await store.recordProgress(id, facts(1), 'open', 0);
    await addPractice(id, facts(1), { evaluation: { verdict: 'improving', gapClosedPct: 30 } });
    const summary = await store.readVisualCoachingSummary(id);
    assert.equal(summary.focus.title, 'Lesson 1');
    assert.equal(summary.focus.verdict, 'improving');
    assert.equal(summary.continueLesson.title, 'Lesson 1');
    assert.equal(summary.improvement.gapClosedPct, 30);
  });

  test('retention: unsaved progress after a year and expired practice go; bookmarks stay', async () => {
    const id = await makeUser();
    await store.recordProgress(id, facts(5), 'open', 0);
    await store.setSaved(id, facts(6), true);
    await q(`UPDATE racingcoach."VisualLessonProgress" SET updated_at = now() - interval '400 days' WHERE user_id = $1`, [id]);
    await addPractice(id, facts(7), { expired: true });
    assert.ok((await store.purgeVisualCoachingProgress()) >= 2);
    const left = await q(`SELECT lesson_key FROM racingcoach."VisualLessonProgress" WHERE user_id = $1`, [id]);
    assert.deepEqual(left.map((r) => r.lesson_key), [facts(6).key]);
    assert.equal((await q(`SELECT count(*)::int AS n FROM racingcoach."VisualCoachingPractice" WHERE user_id = $1`, [id]))[0].n, 0);
  });

  test('deleting the account deletes its progress and practice', async () => {
    const id = await makeUser();
    await store.setSaved(id, facts(1), true);
    await addPractice(id, facts(1));
    await q(`DELETE FROM racingcoach."Users" WHERE id = $1`, [id]);
    assert.equal((await q(`SELECT count(*)::int AS n FROM racingcoach."VisualLessonProgress" WHERE user_id = $1`, [id]))[0].n, 0);
    assert.equal((await q(`SELECT count(*)::int AS n FROM racingcoach."VisualCoachingPractice" WHERE user_id = $1`, [id]))[0].n, 0);
  });

  test('teaching levels: saved only when valid; Driver Rating is read, never written', async () => {
    const id = await makeUser();
    const bad = await store.saveLevelBands({ foundation: 1, developing: 6, intermediate: 5, advanced: 7, expert: 8.5 }, id);
    assert.ok(bad.problems.length > 0);
    const good = await store.saveLevelBands({ foundation: 1, developing: 3.5, intermediate: 5, advanced: 7, expert: 8.5 }, id);
    assert.deepEqual(good.problems, []);
    assert.equal((await store.readLevelBands()).developing, 3.5);
    // Driver Rating off (the default): no level
    assert.deepEqual((await store.driverLevel({ id, role: 'Admin' })).level, null);
    const before = await q(`SELECT count(*)::int AS n FROM racingcoach."DriverRatingStates"`);
    await store.driverLevel({ id, role: 'Admin' });
    assert.deepEqual(await q(`SELECT count(*)::int AS n FROM racingcoach."DriverRatingStates"`), before);
  });

  test('Phase 7: settings saved whole, this month’s usage counted, the overview and inspector read', async () => {
    const ent = await import(new URL('../src/lib/visualCoaching/entitlements.ts', import.meta.url).href);
    const report = await import(new URL('../src/lib/visualCoaching/adminReport.ts', import.meta.url).href);
    const rules = await import(new URL('../src/lib/visualCoaching/entitlementRules.ts', import.meta.url).href);
    const admin = await makeUser('Admin');
    // A broken value is refused and nothing changes; a good one is read back
    const bad = await ent.saveVisualCoachingSettings({ levels: {} }, admin);
    assert.ok(bad.problems.length > 0);
    const settings = JSON.parse(JSON.stringify(rules.DEFAULT_SETTINGS));
    settings.levels.Silver = { ...settings.levels.Gold, aiLessonsPerMonth: 1 };
    settings.siteNarrationCharactersPerMonth = 120;
    const saved = await ent.saveVisualCoachingSettings(settings, admin);
    assert.deepEqual(saved.problems, []);
    assert.equal((await ent.readVisualCoachingSettings()).levels.Silver.access, true);

    const silver = await makeUser('User');
    await q(`UPDATE racingcoach."Users" SET membership_level = 'Silver' WHERE id = $1`, [silver]);
    const person = { id: silver, role: 'User', membershipLevel: 'Silver' };
    assert.equal(await ent.canUseVisualCoachingNow(person), true);
    const { entitlement } = await ent.visualCoachingEntitlement(person);
    assert.equal(await ent.visualCoachingRefusal('aiLesson', person, entitlement, settings), null);

    // One of the driver's laps, an AI lesson asked for this month, one failed (not counted) and one from last month
    const [lap] = await q(
      `INSERT INTO racingcoach."CollectorLaps" (user_id, client_lap_id, track, track_key, car, driver, iracing_session_id, iracing_subsession_id,
         session_num, session_type, lap_number, lap_time_seconds, sample_count, missing_samples, incidents, pit_road, off_track,
         recorded_at, completed_at, expires_at, csv_bytes, csv_gzip)
       VALUES ($1, gen_random_uuid(), 'Paul Ricard', 'paulricard gp', 'Ferrari 296 GT3', 'x', 1, 1, 0, 'Practice', 1, 100, 3, 0, 0, false, false,
         now(), now(), now() + interval '30 days', 10, '\\x00') RETURNING id`,
      [silver]
    );
    const lesson = (status, created) =>
      q(
        `INSERT INTO racingcoach."VisualLessons" (user_id, driver_lap_id, reference_id, track_key, car, area_index, area_name, language, units, status,
           evidence_fingerprint, generator_version, created_at, expires_at, model, generation_ms, error)
         VALUES ($1, $2, 'ref', 'paulricard gp', 'Ferrari 296 GT3', 0, 'T1', 'en', 'standard', $3, 'fp', 1, $4, now() + interval '30 days', 'gpt-test', 4000, $5)
         RETURNING id`,
        [silver, lap.id, status, created, status === 'failed' ? 'model refused' : null]
      );
    const [ready] = await lesson('ready', new Date());
    await lesson('failed', new Date());
    await lesson('ready', new Date(Date.UTC(2000, 0, 15)));
    const usage = await ent.readMonthUsage(silver);
    assert.equal(usage.userAiLessons, 1, 'this month’s, not failed ones or older months');
    assert.equal(await ent.visualCoachingRefusal('aiLesson', person, entitlement, settings), 'monthlyLimit');
    // Narration characters count toward the site’s cap
    await q(
      `INSERT INTO racingcoach."VisualLessonNarration" (user_id, driver_lap_id, content_hash, narration_text, spoken_text, provider, voice_id, language,
         storage_provider, audio, audio_bytes, audio_duration_ms, alignment, characters)
       VALUES ($1, $2, 'h1', 'Brake later.', 'Brake later.', 'elevenlabs', 'v', 'en', 'postgres', '\\x00', 1, 900, 'measured', 120)`,
      [silver, lap.id]
    );
    assert.equal(await ent.visualCoachingRefusal('narration', person, entitlement, settings), 'siteLimit');
    // An Admin is never limited
    const adminPerson = { id: admin, role: 'Admin', membershipLevel: 'Bronze' };
    const adminEnt = (await ent.visualCoachingEntitlement(adminPerson)).entitlement;
    assert.equal(await ent.visualCoachingRefusal('narration', adminPerson, adminEnt, settings), null);

    const overview = await report.readVisualCoachingOverview(settings);
    assert.equal(overview.aiLessons.ready, 1);
    assert.equal(overview.aiLessons.failed, 1);
    assert.equal(overview.aiLessons.successPct, 50);
    assert.equal(overview.narration.characters, 120);
    assert.equal(overview.narration.costUsd, null, 'not priced');
    assert.ok(overview.storage.inlineBytes >= 1);
    const failed = await report.listInspectorLessons({ failedOnly: true });
    assert.ok(failed.every((r) => r.status === 'failed') && failed.some((r) => r.error === 'model refused'));
    const inspected = await report.inspectLesson(ready.id);
    assert.equal(inspected.userId, silver);
    assert.equal(inspected.narration.length, 1);
    assert.ok(!('email' in inspected) && !('userName' in inspected));
    assert.equal(await report.inspectLesson(999999), null);
    // Back to the defaults for the other tests
    await ent.saveVisualCoachingSettings(JSON.parse(JSON.stringify(rules.DEFAULT_SETTINGS)), admin);
  });

  test('coaching references: a Gold member sees only published laps with redistribution authorized; an Admin as before', async () => {
    const refs = await import(new URL('../src/lib/expertReferences/store.ts', import.meta.url).href);
    await refs.ensureExpertReferenceSchema();
    const owner = await makeUser('Admin');
    const otherAdmin = await makeUser('Admin');
    const gold = await makeUser('User');
    await q(`UPDATE racingcoach."Users" SET membership_level = 'Gold' WHERE id = $1`, [gold]);
    const add = async (name, extra) => {
      const [row] = await q(
        `INSERT INTO racingcoach."ExpertReferenceLaps" (id, owner_user_id, provider_id, simulator, car_name, track_name, track_key, expert_driver_name,
           dataset_key, lap_time_source, sample_count, channel_count, position_source, storage_provider, storage_bucket, raw_key, normalized_key,
           csv_key, raw_bytes, stored_bytes, raw_sha256, content_hash, decoder_version, validation_status, full_lap,
           visibility, redistribution, is_public, is_archived)
         VALUES (gen_random_uuid(), $1, (SELECT id FROM racingcoach."TelemetryProviders" LIMIT 1), 'iracing', 'Ferrari 296 GT3', 'Paul Ricard', 'paulricard gp', $2,
           'd', 'official', 100, 5, 'latlon', 'r2', 'b', 'raw', 'norm', 'csv', 1, 1, $3, $3, '1', $4, true, $5, $6, $7, $8)
         RETURNING id`,
        [owner, name, randomUUID(), extra.validation ?? 'valid', extra.visibility ?? 'private', extra.redistribution ?? 'notAuthorized', extra.isPublic ?? false, extra.archived ?? false]
      );
      return row.id;
    };
    const published = await add('Published', { isPublic: true, redistribution: 'authorized' });
    const sharedOnly = await add('Shared', { visibility: 'admins' });
    await add('Private', {});
    await add('Public, not authorized', { isPublic: true, redistribution: 'unknown' });
    await add('Public, archived', { isPublic: true, redistribution: 'authorized', archived: true });
    await add('Public, invalid', { isPublic: true, redistribution: 'authorized', validation: 'invalid' });
    const goldViewer = { id: gold, role: 'User' };
    assert.deepEqual((await refs.listCoachingReferences(goldViewer)).map((r) => r.id), [published]);
    assert.equal((await refs.getCoachingReference(goldViewer, published)).id, published);
    await assert.rejects(refs.getCoachingReference(goldViewer, sharedOnly), /No such reference/);
    // The Library itself stays an Admin's
    await assert.rejects(refs.listReferences(goldViewer), /Admins only/);
    // An Admin sees their own and what's shared with Admins, exactly as the Library does
    const adminIds = new Set((await refs.listCoachingReferences({ id: otherAdmin, role: 'Admin' })).map((r) => r.id));
    assert.deepEqual(adminIds, new Set((await refs.listReferences({ id: otherAdmin, role: 'Admin' })).map((r) => r.id)));
    assert.ok(adminIds.has(sharedOnly) && !adminIds.has(published));
  });
});
