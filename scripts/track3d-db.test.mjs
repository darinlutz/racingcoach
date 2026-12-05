// 3D Track Analysis's track map configurations against a real database: npm run test:track3d (docs/track-3d-analysis.md)
//
// Runs src/lib/track3d/trackMapStore.ts against a disposable local Postgres, e.g.
//   docker run -d --rm --name rc-track3d-test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=rctest -p 127.0.0.1:55432:5432 postgres:17
//   TRACK3D_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/rctest npm run test:track3d
// Skipped without TRACK3D_TEST_DATABASE_URL. It drops and recreates the racingcoach schema, so it refuses any database
// that isn't on this computer.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import pg from 'pg';

const url = process.env.TRACK3D_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
const skip = !url ? 'TRACK3D_TEST_DATABASE_URL is not set' : !local ? 'refusing a database that is not local' : false;

let store, calibration, users, client;
const q = async (sql, params) => (await client.query(sql, params)).rows;
const SPA = { lat: 50.437, lon: 5.971 };

async function makeAdmin() {
  const [row] = await q(`INSERT INTO racingcoach."Users" (user_name, email_address, password, role) VALUES ('Map Admin', $1, 'x', 'Admin') RETURNING id`, [
    `${randomUUID()}@example.test`,
  ]);
  return Number(row.id);
}

// A track whose outline is a circle of 500 points round Spa
async function makeTrack() {
  const f = calibration.enuFrame(SPA.lat, SPA.lon);
  const points = Array.from({ length: 500 }, (_, i) => {
    const a = (i / 500) * 2 * Math.PI;
    const g = f.fromEnu(1100 * Math.cos(a), 1100 * Math.sin(a), 0);
    return [g.lat, g.lon];
  });
  const key = `test ${randomUUID().slice(0, 8)}`;
  const [row] = await q(
    `INSERT INTO racingcoach."Tracks" (track_key, track_name, track_outline) VALUES ($1, $2, $3::jsonb) RETURNING id`,
    [key, `Test circuit ${key}`, JSON.stringify({ kind: 'latlon', points })]
  );
  return { id: Number(row.id), key, outline: points };
}

const input = (outline, transform, points, extra = {}) => ({
  transform,
  allowScale: false,
  points,
  camera: null,
  imagery: 'esri',
  terrain: 'cesiumWorldTerrain',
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

describe('track map configurations in the database', { skip }, () => {
  before(async () => {
    process.env.DATABASE_URL = url;
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    const src = new URL('../src/lib/', import.meta.url);
    users = await import(new URL('users.ts', src).href);
    calibration = await import(new URL('track3d/calibration.ts', src).href);
    store = await import(new URL('track3d/trackMapStore.ts', src).href);
    await users.ensureUserSchema();
  });
  after(async () => {
    await client?.end();
    await globalThis.pgPool?.end();
  });

  test('a calibration is saved, its error worked out by the server, then verified and enabled', async () => {
    const admin = await makeAdmin();
    const track = await makeTrack();
    const base = calibration.identityTransform(calibration.centroid(track.outline));
    // The imagery is 2.5 m east of the outline: the targets are the outline moved that far
    const truth = calibration.transformer({ ...base, eastM: 2.5 });
    const points = [0, 160, 330].map((i, k) => ({ id: `p${k}`, source: track.outline[i], target: truth.apply(...track.outline[i]) }));

    // First save: not yet aligned, so the error is the 2.5 m offset
    let detail = await store.saveTrackMap(track.id, 'iracing', input(track.outline, base, points), null, admin);
    assert.equal(detail.config.revision, 1);
    assert.ok(Math.abs(detail.config.rmsM - 2.5) < 0.01, `rms ${detail.config.rmsM}`);
    assert.equal(detail.status, 'calibrationRequired');
    assert.deepEqual(detail.problems, ['errorTooLarge']);
    assert.equal((await errorOf(store.changeTrackMapState(track.id, 'iracing', 'verify', 1, admin))).reason, 'notVerifiable');

    // A stale save is refused
    assert.ok((await errorOf(store.saveTrackMap(track.id, 'iracing', input(track.outline, base, points), null, admin))) instanceof store.TrackMapConflictError);

    // Fitted: calibrated, then verified and enabled
    const fitted = calibration.fitTransform(points, base);
    detail = await store.saveTrackMap(track.id, 'iracing', input(track.outline, fitted, points), 1, admin);
    assert.equal(detail.status, 'calibrated');
    assert.equal(detail.config.calibrationVersion, 2);
    assert.ok(detail.config.rmsM < 0.01);
    assert.equal((await errorOf(store.changeTrackMapState(track.id, 'iracing', 'enable', 2, admin))).reason, 'notVerified');
    detail = await store.changeTrackMapState(track.id, 'iracing', 'verify', 2, admin);
    assert.equal(detail.status, 'verified');
    assert.equal(detail.config.verifiedBy, 'Map Admin');
    detail = await store.changeTrackMapState(track.id, 'iracing', 'enable', detail.config.revision, admin);
    assert.equal(detail.status, 'enabled');

    // Lap Compare finds it by the track key; ACC laps use iRacing's calibration until they have their own
    const forLaps = await store.trackMapForLaps(track.key.toUpperCase(), 'acc');
    assert.equal(forLaps.config.simulator, 'iracing');
    assert.equal(forLaps.status, 'enabled');

    // Changing only the camera keeps the verification; changing the calibration takes it away, and the enabling
    detail = await store.saveTrackMap(track.id, 'iracing', input(track.outline, fitted, points, { camera: { heading: 30, pitch: -40, rangeM: 2500 } }), detail.config.revision, admin);
    assert.equal(detail.status, 'enabled');
    assert.equal(detail.config.calibrationVersion, 2);
    detail = await store.saveTrackMap(track.id, 'iracing', input(track.outline, { ...fitted, eastM: fitted.eastM + 1 }, points), detail.config.revision, admin);
    assert.equal(detail.config.calibrationVersion, 3);
    assert.equal(detail.config.isVerified, false);
    assert.equal(detail.config.isEnabled, false);
    assert.equal(detail.config.verifiedAt, null);
  });

  test('the database itself refuses an enabled configuration that is not verified', async () => {
    const admin = await makeAdmin();
    const track = await makeTrack();
    const base = calibration.identityTransform(calibration.centroid(track.outline));
    await store.saveTrackMap(track.id, 'ac', input(track.outline, base, []), null, admin);
    const error = await errorOf(q(`UPDATE racingcoach."TrackMapConfigurations" SET is_enabled = true WHERE track_id = $1`, [track.id]));
    assert.equal(error?.code, '23514');
    const [row] = await q(`SELECT coordinate_source FROM racingcoach."TrackMapConfigurations" WHERE track_id = $1`, [track.id]);
    assert.equal(row.coordinate_source, 'simulatorWorldAlignment');
  });

  test('an out-of-bounds transform is refused; deleting the Admin keeps the configuration, deleting the track removes it', async () => {
    const admin = await makeAdmin();
    const track = await makeTrack();
    const base = calibration.identityTransform(calibration.centroid(track.outline));
    assert.equal((await errorOf(store.saveTrackMap(track.id, 'iracing', input(track.outline, { ...base, eastM: 900 }, []), null, admin))).reason, 'outOfBounds');
    await store.saveTrackMap(track.id, 'iracing', input(track.outline, base, []), null, admin);
    await q(`DELETE FROM racingcoach."Users" WHERE id = $1`, [admin]);
    const [kept] = await q(`SELECT updated_by FROM racingcoach."TrackMapConfigurations" WHERE track_id = $1`, [track.id]);
    assert.equal(kept.updated_by, null);
    await q(`DELETE FROM racingcoach."Tracks" WHERE id = $1`, [track.id]);
    assert.equal((await q(`SELECT 1 FROM racingcoach."TrackMapConfigurations" WHERE track_id = $1`, [track.id])).length, 0);
    const listed = await store.listTrackMaps();
    assert.ok(!listed.some((t) => t.trackId === track.id));
  });
});
