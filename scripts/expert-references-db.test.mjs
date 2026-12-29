// The Expert Reference Library's store against a real database: npm run test:expert-references
// (docs/expert-references.md)
//
// Runs src/lib/expertReferences/store.ts against a disposable local Postgres with an in-memory object store, e.g.
//   docker run -d --rm --name rc-refs-test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=rctest -p 127.0.0.1:55432:5432 postgres:17
//   EXPERT_REFERENCES_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/rctest npm run test:expert-references
// Skipped without EXPERT_REFERENCES_TEST_DATABASE_URL. It drops and recreates the racingcoach schema, so it refuses any
// database that isn't on this computer. The laps are synthetic: VRS's own telemetry is never committed.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import pg from 'pg';

const url = process.env.EXPERT_REFERENCES_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
const skip = !url ? 'EXPERT_REFERENCES_TEST_DATABASE_URL is not set' : !local ? 'refusing a database that is not local' : false;

let store, objects, users, memory, client;
const q = async (sql, params) => (await client.query(sql, params)).rows;

const TRACK_M = 4000;
function syntheticLap({ speedOffset = 0 } = {}) {
  const lap = { Speed: [], offset: [], time: [], Throttle: [], Brake: [], SteeringWheelAngle: [], gear: [], x: [], y: [] };
  const radius = TRACK_M / (2 * Math.PI);
  let t = 0;
  for (let d = 0; d <= TRACK_M; d += 2) {
    const braking = d >= 1000 && d < 1100;
    const speed = (d >= 1000 && d < 1300 ? 30 : 60) + speedOffset;
    if (d > 0) t += 2 / speed;
    lap.Speed.push(speed);
    lap.offset.push(d);
    lap.time.push(Number(t.toFixed(5)));
    lap.Throttle.push(braking ? 0 : 1);
    lap.Brake.push(braking ? 0.8 : 0);
    lap.SteeringWheelAngle.push(0.1);
    lap.gear.push(braking ? 3 : 5);
    lap.x.push(radius * Math.cos(d / radius));
    lap.y.push(radius * Math.sin(d / radius));
  }
  return { ...lap, geoDataRefLat: 42.34, geoDataRefLon: -76.93, hasGeoData: true };
}
const response = (lap) => `//OK[1,[${JSON.stringify(JSON.stringify({ 0: lap, 1: lap }))}],0,7]`;

async function makeUser(role = 'Admin') {
  const [row] = await q(`INSERT INTO racingcoach."Users" (user_name, email_address, password, role) VALUES ('Ref ' || $2, $1, 'x', $2) RETURNING id`, [
    `${randomUUID()}@example.test`,
    role,
  ]);
  return { id: Number(row.id), role };
}

let trackId, carId;
const importInput = (text, extra = {}) => ({
  fileName: 'vrs.txt',
  text,
  fileBytes: Buffer.byteLength(text),
  trackId,
  carId,
  expertDriverName: 'Expert Driver',
  conditions: { trackTempC: { value: 24, source: 'manual' }, surface: { value: 'dry', source: 'manual' } },
  ...extra,
});

const errorOf = async (promise) => {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
};

describe('expert references in the database', { skip }, () => {
  before(async () => {
    process.env.DATABASE_URL = url;
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    const src = new URL('../src/lib/', import.meta.url);
    users = await import(new URL('users.ts', src).href);
    const telemetry = await import(new URL('telemetryStorage.ts', src).href);
    objects = await import(new URL('expertReferences/objects.ts', src).href);
    store = await import(new URL('expertReferences/store.ts', src).href);
    memory = telemetry.memoryTelemetryStore('test-telemetry');
    objects.setReferenceStoreForTests(memory);
    await users.ensureUserSchema();
    await store.ensureExpertReferenceSchema();
    [{ id: trackId }] = await q(
      `INSERT INTO racingcoach."Tracks" (track_key, track_name, track_length_feet) VALUES ('test circle', 'Test Circle', $1) RETURNING id`,
      [TRACK_M / 0.3048]
    );
    [{ id: carId }] = await q(`INSERT INTO racingcoach."Cars" (car_name) VALUES ('Test GT3') RETURNING id`);
  });
  after(async () => {
    objects?.setReferenceStoreForTests(undefined);
    await client?.end();
    await globalThis.pgPool?.end();
  });

  test('a non-Admin is refused before anything is read', async () => {
    const user = await makeUser('User');
    for (const call of [() => store.listReferences(user), () => store.previewImport(user, importInput(response(syntheticLap()))), () => store.readCatalog(user)]) {
      assert.equal((await errorOf(call()))?.code, 'forbidden');
    }
  });

  test('preview, then import: rows, objects and history', async () => {
    const admin = await makeUser();
    const text = response(syntheticLap());
    const preview = await store.previewImport(admin, importInput(text));
    assert.equal(preview.datasetsFound, 2);
    assert.equal(preview.datasets.length, 1);
    assert.equal(preview.duplicateOf, null);
    assert.ok(preview.trackSuggestions.some((s) => s.trackId === trackId));
    const result = await store.importReference(admin, importInput(text, { importId: preview.importId }));
    assert.notEqual(result.validation.status, 'invalid');
    const ref = await store.getReference(admin, result.id);
    assert.equal(ref.visibility, 'private');
    assert.equal(ref.fullLap, true);
    assert.equal(ref.hasTargetLapCsv, true);
    assert.equal(ref.conditions.trackTempC.value, 24);
    // Every file under the owner's prefix, nothing left pending for cleanup
    const keys = [...memory.objects.keys()].filter((k) => k.includes(result.id));
    assert.equal(keys.length, 6);
    assert.ok(keys.every((k) => k.startsWith(`expert-references/u${admin.id}/${result.id}/`)));
    assert.deepEqual(await q(`SELECT 1 FROM racingcoach."TelemetryObjectCleanup" WHERE storage_key = ANY($1)`, [keys]), []);
    const [history] = (await store.listImports(admin)).filter((i) => i.id === preview.importId);
    assert.equal(history.status, 'imported');
    assert.equal(history.referenceId, result.id);
    const csv = await store.readReferenceFile(admin, result.id, 'csv');
    assert.match(csv.content, /^Speed,LapDistPct/);
  });

  test('a lap from the browser extension is recorded as one, with the samples it asked VRS for', async () => {
    const admin = await makeUser();
    const text = response(syntheticLap({ speedOffset: 3 }));
    const from = { method: 'browserExtension', requestedSamples: 4001 };
    const preview = await store.previewImport(admin, importInput(text, from));
    const result = await store.importReference(admin, importInput(text, { ...from, importId: preview.importId }));
    const [row] = await q(`SELECT method, requested_samples, returned_samples, status, reference_id FROM racingcoach."ExpertReferenceImports" WHERE id = $1`, [preview.importId]);
    assert.deepEqual(
      { method: row.method, requested: row.requested_samples, returned: row.returned_samples, status: row.status, reference: row.reference_id },
      { method: 'browserExtension', requested: 4001, returned: preview.summary.sampleCount, status: 'imported', reference: result.id }
    );
  });

  test('the lap’s setup from VRS is kept with it, read back as the garage writes it; anything else is no setup', async () => {
    const admin = await makeUser();
    const values = 'CarSetup:\n Chassis:\n  InCarAdjustments:\n   BrakePressureBias: 53.00%\n  LeftFront:\n   Camber: -4.0 deg\n\n';
    const setup = { name: 'fixed.sto', sha1: '240aea3afbe3048dfdbd509b8140898fa8737db2', values };
    const text = response(syntheticLap({ speedOffset: 4 }));
    const result = await store.importReference(admin, { ...importInput(text), setup });
    const ref = await store.getReference(admin, result.id);
    assert.equal(ref.setupName, 'fixed.sto');
    const analysis = await store.referenceAnalysis(admin, result.id);
    assert.equal(analysis.setup.name, 'fixed.sto');
    assert.deepEqual(
      analysis.setup.parameters.map((p) => [p.path, p.raw, p.inCar]),
      [['Chassis.InCarAdjustments.BrakePressureBias', '53.00%', true], ['Chassis.LeftFront.Camber', '-4.0 deg', false]]
    );
    // Not iRacing's CarSetup values: the lap imports without a setup
    const plain = await store.importReference(admin, { ...importInput(response(syntheticLap({ speedOffset: 5 }))), setup: { name: 'x.sto', values: 'rm -rf /' } });
    assert.equal((await store.getReference(admin, plain.id)).setupName, null);
    assert.equal((await store.referenceAnalysis(admin, plain.id)).setup, null);
  });

  test('the same lap twice is a duplicate, however it is named', async () => {
    const admin = await makeUser();
    const lap = syntheticLap({ speedOffset: 1 });
    const first = await store.importReference(admin, importInput(response(lap)));
    const again = await errorOf(store.importReference(admin, importInput(JSON.stringify({ 7: lap }), { fileName: 'other.json' })));
    assert.equal(again?.code, 'duplicate');
    assert.equal(again.details.existingId, first.id);
    const history = await store.listImports(admin);
    assert.equal(history[0].status, 'duplicate');
  });

  test('a storage failure leaves no reference and no stray objects', async () => {
    const admin = await makeUser();
    const before = memory.objects.size;
    memory.failNext('put', 1);
    const error = await errorOf(store.importReference(admin, importInput(response(syntheticLap({ speedOffset: 2 })))));
    assert.equal(error?.code, 'storageFailed');
    assert.deepEqual(await store.listReferences(admin), []);
    assert.equal(memory.objects.size, before);
    assert.equal((await store.listImports(admin))[0].status, 'failed');
  });

  test('a database failure removes the objects it stored', async () => {
    const admin = await makeUser();
    const before = memory.objects.size;
    await q(`CREATE OR REPLACE FUNCTION racingcoach.fail_reference() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN IF NEW.expert_driver_name = 'Fail Me' THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$`);
    await q(`CREATE TRIGGER fail_reference BEFORE INSERT ON racingcoach."ExpertReferenceLaps" FOR EACH ROW EXECUTE FUNCTION racingcoach.fail_reference()`);
    try {
      const error = await errorOf(store.importReference(admin, importInput(response(syntheticLap({ speedOffset: 3 })), { expertDriverName: 'Fail Me' })));
      assert.equal(error?.code, 'databaseFailed');
    } finally {
      await q(`DROP TRIGGER fail_reference ON racingcoach."ExpertReferenceLaps"`);
    }
    assert.equal(memory.objects.size, before);
    assert.deepEqual(await store.listReferences(admin), []);
  });

  test('another Admin sees nothing private, and can only read what is shared', async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const { id } = await store.importReference(owner, importInput(response(syntheticLap({ speedOffset: 4 }))));
    assert.ok(!(await store.listReferences(other)).some((r) => r.id === id));
    for (const call of [() => store.getReference(other, id), () => store.readReferenceFile(other, id, 'raw'), () => store.deleteReference(other, id), () => store.updateReference(other, id, { notes: 'x' })]) {
      assert.equal((await errorOf(call()))?.code, 'notFound');
    }
    await store.updateReference(owner, id, { visibility: 'admins' });
    assert.ok((await store.listReferences(other)).some((r) => r.id === id && !r.isOwner));
    assert.equal((await store.getReference(other, id)).id, id);
    for (const call of [() => store.deleteReference(other, id), () => store.updateReference(other, id, { notes: 'x' }), () => store.revalidateReference(other, id)]) {
      assert.equal((await errorOf(call()))?.code, 'forbidden');
    }
  });

  test('publication shares only a target lap, and withdrawing it blocks stale links', async () => {
    const owner = await makeUser();
    const driver = await makeUser('User');
    const other = await makeUser();
    const { id } = await store.importReference(owner, importInput(response(syntheticLap({ speedOffset: 15 }))));
    const published = async () => (await store.listPublishedLaps()).find((lap) => lap.id === id);
    assert.equal(await published(), undefined);
    assert.equal((await errorOf(store.updateReference(owner, id, { isPublic: true })))?.code, 'invalidInput');
    const ref = await store.updateReference(owner, id, { isPublic: true, redistribution: 'authorized' });
    assert.equal(ref.isPublic, true);
    assert.deepEqual(await published(), { id, car: ref.carName, track: ref.trackName, simulator: ref.simulator, lapTimeMs: ref.lapTimeMs, setupFixed: false });
    assert.equal((await errorOf(store.getReference(other, id)))?.code, 'notFound');
    assert.match((await store.setPublishedLapAsTarget(driver.id, id)).fileName, /^RacingCoach - Expert - Test GT3/);
    for (const patch of [{ isPublic: false }, { redistribution: 'unknown' }, { isArchived: true }]) {
      await store.updateReference(owner, id, { isPublic: true, redistribution: 'authorized' });
      assert.equal((await store.updateReference(owner, id, patch)).isPublic, false);
      assert.equal(await published(), undefined);
      assert.equal(await store.setPublishedLapAsTarget(driver.id, id), null);
    }
  });

  test('one preferred reference per car, track and surface', async () => {
    const admin = await makeUser();
    const a = await store.importReference(admin, importInput(response(syntheticLap({ speedOffset: 5 }))));
    const b = await store.importReference(admin, importInput(response(syntheticLap({ speedOffset: 6 }))));
    await store.updateReference(admin, a.id, { isPreferred: true });
    await store.updateReference(admin, b.id, { isPreferred: true });
    assert.equal((await store.getReference(admin, a.id)).isPreferred, false);
    assert.equal((await store.getReference(admin, b.id)).isPreferred, true);
    // A wet reference can be preferred beside the dry one
    await store.updateReference(admin, a.id, { conditions: { surface: { value: 'wet', source: 'manual' } }, isPreferred: true });
    assert.equal((await store.getReference(admin, a.id)).isPreferred, true);
    assert.equal((await store.getReference(admin, b.id)).isPreferred, true);
  });

  test('a manual lap time can be cleared back to the telemetry\'s', async () => {
    const admin = await makeUser();
    const { id } = await store.importReference(admin, importInput(response(syntheticLap({ speedOffset: 7 }))));
    const estimate = (await store.getReference(admin, id)).lapTimeMs;
    await store.updateReference(admin, id, { lapTimeMs: 99_999 });
    assert.equal((await store.getReference(admin, id)).lapTimeSource, 'manual');
    await store.updateReference(admin, id, { lapTimeMs: null });
    const back = await store.getReference(admin, id);
    assert.equal(back.lapTimeMs, estimate);
    assert.notEqual(back.lapTimeSource, 'manual');
  });

  test('revalidation rewrites the derived files from the raw one', async () => {
    const admin = await makeUser();
    const { id } = await store.importReference(admin, importInput(response(syntheticLap({ speedOffset: 8 }))));
    await q(`UPDATE racingcoach."ExpertReferenceLaps" SET validation_status = 'unvalidated', validated_at = NULL WHERE id = $1`, [id]);
    const ref = await store.revalidateReference(admin, id);
    assert.notEqual(ref.validationStatus, 'unvalidated');
    assert.ok(ref.validatedAt);
  });

  test('a cancelled preview is recorded, and only once', async () => {
    const admin = await makeUser();
    const preview = await store.previewImport(admin, importInput(response(syntheticLap({ speedOffset: 9 }))));
    assert.equal(await store.cancelImport(admin, preview.importId), true);
    assert.equal(await store.cancelImport(admin, preview.importId), false);
    assert.equal((await store.listImports(admin)).find((i) => i.id === preview.importId).status, 'cancelled');
    // Someone else's preview can't be cancelled
    const other = await makeUser();
    const theirs = await store.previewImport(other, importInput(response(syntheticLap({ speedOffset: 9 }))));
    assert.equal(await store.cancelImport(admin, theirs.importId), false);
  });

  test('a reference can become the Admin\'s Target Lap', async () => {
    const admin = await makeUser();
    const { id } = await store.importReference(admin, importInput(response(syntheticLap({ speedOffset: 10 }))));
    const { fileName } = await store.setReferenceAsTargetLap(admin, id);
    assert.match(fileName, /^RacingCoach - Expert Driver - Test GT3 - Test Circle - \d+\.\d{2}\.\d{3} - [A-Za-z0-9]+\.csv$/);
  });

  test('deleting a reference queues and deletes its objects; deleting the account does too', async () => {
    const admin = await makeUser();
    const { id } = await store.importReference(admin, importInput(response(syntheticLap({ speedOffset: 11 }))));
    await store.deleteReference(admin, id);
    assert.equal([...memory.objects.keys()].filter((k) => k.includes(id)).length, 0);
    assert.equal((await q(`SELECT count(*)::int AS n FROM racingcoach."TelemetryObjectCleanup" WHERE storage_key LIKE $1`, [`%${id}%`]))[0].n, 6);

    const leaving = await makeUser();
    const kept = await store.importReference(leaving, importInput(response(syntheticLap({ speedOffset: 12 }))));
    await q(`DELETE FROM racingcoach."Users" WHERE id = $1`, [leaving.id]);
    assert.equal((await q(`SELECT count(*)::int AS n FROM racingcoach."ExpertReferenceLaps" WHERE id = $1`, [kept.id]))[0].n, 0);
    assert.equal((await q(`SELECT count(*)::int AS n FROM racingcoach."TelemetryObjectCleanup" WHERE storage_key LIKE $1 AND reason = 'deleted'`, [`%${kept.id}%`]))[0].n, 6);
  });

  test('an Admin can mark a channel validated, and turn a provider off', async () => {
    const admin = await makeUser();
    const vrs = await store.updateProvider(admin, 'vrs', { channel: { providerChannel: 'CarBalance', validation: 'observed', notes: 'checked' } });
    const channel = vrs.channels.find((c) => c.providerChannel === 'CarBalance');
    assert.equal(channel.validation, 'observed');
    assert.equal(channel.registryValidation, 'unverified');
    await store.updateProvider(admin, 'vrs', { enabled: false });
    assert.equal((await errorOf(store.previewImport(admin, importInput(response(syntheticLap())))))?.code, 'providerDisabled');
    await store.updateProvider(admin, 'vrs', { enabled: true, channel: { providerChannel: 'CarBalance', validation: 'unverified' } });
  });

  test('Live target: the matching reference for an Admin who turns it on, else their Target Lap', async () => {
    const live = await import(new URL('../src/lib/expertReferences/liveTarget.ts', import.meta.url).href);
    const lengthFeet = TRACK_M / 0.3048;
    // A car of its own, so references the other tests shared with every Admin don't count
    const [{ id: liveCarId }] = await q(`INSERT INTO racingcoach."Cars" (car_name) VALUES ('Live GT3') RETURNING id`);
    const params = (car = 'Live GT3') => new URLSearchParams({ key: 'test circle', car, sim: 'iracing' });
    const admin = await makeUser();
    await store.importReference(admin, importInput(response(syntheticLap({ speedOffset: 13 })), { carId: liveCarId }));

    // Off by default: the Target Lap (none here)
    assert.equal(await live.readLiveTargetSetting(admin.id), false);
    assert.deepEqual(await live.collectorLiveTarget(admin, params(), lengthFeet), { lap: null, source: 'targetLap', fallback: null });

    await live.saveLiveTargetSetting(admin, true);
    assert.equal(await live.readLiveTargetSetting(admin.id), true);
    const target = await live.collectorLiveTarget(admin, params(), lengthFeet);
    assert.equal(target.source, 'expertReference');
    assert.match(target.lap.fileName, /^RacingCoach - Expert Driver - Live GT3 - Test Circle - /);
    assert.match(target.lap.csv.split('\n')[0], /LapDistPct/);

    // Another car, or a layout whose length no longer matches, keeps the Target Lap and says why
    assert.equal((await live.collectorLiveTarget(admin, params('Other GT3'), lengthFeet)).fallback, 'noMatch');
    assert.equal((await live.collectorLiveTarget(admin, params(), lengthFeet * 1.05)).fallback, 'importLengthMismatch');
    // Without the car in the request or a live update, nothing is guessed
    assert.equal((await live.collectorLiveTarget(admin, new URLSearchParams({ key: 'test circle' }), lengthFeet)).fallback, 'noLiveCar');

    // Another Admin never gets someone else's private reference, even with the switch on
    const other = await makeUser();
    await live.saveLiveTargetSetting(other, true);
    assert.equal((await live.collectorLiveTarget(other, params(), lengthFeet)).fallback, 'noMatch');
    // Anyone but an Admin keeps their Target Lap, whatever a row says
    const driver = await makeUser('User');
    await q(`INSERT INTO racingcoach."ExpertReferenceSettings" (user_id, live_target) VALUES ($1, true)`, [driver.id]);
    assert.deepEqual(await live.collectorLiveTarget(driver, params(), lengthFeet), { lap: null, source: 'targetLap', fallback: null });
    assert.equal((await errorOf(live.saveLiveTargetSetting(driver, true)))?.message, 'Admins only');

    await live.saveLiveTargetSetting(admin, false);
    assert.equal((await live.collectorLiveTarget(admin, params(), lengthFeet)).source, 'targetLap');
    // The setting goes with the account
    await q(`DELETE FROM racingcoach."Users" WHERE id = $1`, [other.id]);
    assert.equal((await q(`SELECT count(*)::int AS n FROM racingcoach."ExpertReferenceSettings" WHERE user_id = $1`, [other.id]))[0].n, 0);
  });

  test('a field with several cars of one model records its iRacing ID once', async () => {
    const ids = await import(new URL('../src/lib/expertReferences/iracingIds.ts', import.meta.url).href);
    // Two GT3s of the same model, as in any race, and a track that shares the car's number
    await ids.recordNativeIds([
      { kind: 'track', id: 9156, key: 'test circle' },
      { kind: 'car', id: 9156, key: 'testgt3' },
      { kind: 'car', id: 9157, key: 'othergt3' },
      { kind: 'car', id: 9156, key: 'TestGT3 ' },
    ]);
    const rows = await q(`SELECT kind, iracing_id, native_key FROM racingcoach."IRacingIds" WHERE iracing_id IN (9156, 9157) ORDER BY kind, iracing_id`);
    assert.deepEqual(rows, [
      { kind: 'car', iracing_id: 9156, native_key: 'testgt3' },
      { kind: 'car', iracing_id: 9157, native_key: 'othergt3' },
      { kind: 'track', iracing_id: 9156, native_key: 'test circle' },
    ]);
  });
});
