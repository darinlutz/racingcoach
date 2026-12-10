// The 3D Camera Manager's store against a real database: npm run test:broadcast-cameras (docs/broadcast-cameras.md)
//
// Runs src/lib/broadcastCameras/cameraStore.ts against a disposable local Postgres, e.g.
//   docker run -d --rm --name rc-cameras-test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=rctest -p 127.0.0.1:55432:5432 postgres:17
//   BROADCAST_CAMERAS_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/rctest npm run test:broadcast-cameras
// Skipped without BROADCAST_CAMERAS_TEST_DATABASE_URL. It drops and recreates the racingcoach schema, so it refuses any
// database that isn't on this computer.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import pg from 'pg';

const url = process.env.BROADCAST_CAMERAS_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
const skip = !url ? 'BROADCAST_CAMERAS_TEST_DATABASE_URL is not set' : !local ? 'refusing a database that is not local' : false;

let store, rules, live, users, client;
const q = async (sql, params) => (await client.query(sql, params)).rows;

async function makeAdmin() {
  const [row] = await q(`INSERT INTO racingcoach."Users" (user_name, email_address, password, role) VALUES ('Camera Admin', $1, 'x', 'Admin') RETURNING id`, [
    `${randomUUID()}@example.test`,
  ]);
  return Number(row.id);
}

// 500 [lat, lon] points round (lat0, lon0) from points in meters east and north
const toLatLon = (lat0, lon0, xy) => {
  const mPerDegLat = 111_320;
  const mPerDegLon = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  return xy.map(([x, y]) => [lat0 + y / mPerDegLat, lon0 + x / mPerDegLon]);
};
// A road course near Monza: a squashed superellipse with hills
const roadCourse = () => {
  const xy = Array.from({ length: 500 }, (_, i) => {
    const a = (i / 500) * 2 * Math.PI;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [1600 * Math.sign(c) * Math.abs(c) ** 0.6, 650 * Math.sign(s) * Math.abs(s) ** 0.6];
  });
  const alts = xy.map((_, i) => 170 + 12 * Math.sin((i / 500) * 4 * Math.PI));
  return { points: toLatLon(45.62, 9.28, xy), alts };
};
// A flat oval like Daytona
const oval = () => {
  const xy = Array.from({ length: 500 }, (_, i) => {
    const a = (i / 500) * 2 * Math.PI;
    return [1100 * Math.cos(a), 420 * Math.sin(a)];
  });
  return { points: toLatLon(29.185, -81.07, xy), alts: null };
};

async function makeTrack(outline, category, { exact = true } = {}) {
  const key = `test ${randomUUID().slice(0, 8)}`;
  const value = exact ? { kind: 'latlon', points: outline.points, ...(outline.alts ? { alts: outline.alts } : {}) } : { kind: 'approx', points: [] };
  const [row] = await q(
    `INSERT INTO racingcoach."Tracks" (track_key, track_name, track_category, track_outline) VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
    [key, `Test ${category} ${key}`, category, JSON.stringify(value)]
  );
  return { id: Number(row.id), key, outline };
}

// A camera that passes the checks: the default camera n of that track, as a custom camera, moved a little
const cameraFor = (track, n, nudge = 0) => {
  const geometry = live.outlineGeometry(track.outline.points, track.outline.alts);
  const local = rules.defaultCamera(geometry, n, rules.BUILT_IN_DEFAULTS[n - 1]);
  const camera = rules.fromLocalCamera(geometry, local);
  return { ...camera, altitudeM: camera.altitudeM + nudge };
};

const errorOf = async (promise) => {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
};

describe('broadcast cameras in the database', { skip }, () => {
  before(async () => {
    process.env.DATABASE_URL = url;
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    const src = new URL('../src/lib/', import.meta.url);
    users = await import(new URL('users.ts', src).href);
    live = await import(new URL('liveMap3d.ts', src).href);
    rules = await import(new URL('broadcastCameras/cameraRules.ts', src).href);
    store = await import(new URL('broadcastCameras/cameraStore.ts', src).href);
    await users.ensureUserSchema();
  });
  after(async () => {
    await client?.end();
    await globalThis.pgPool?.end();
  });

  test('only tracks with an exact outline are listed, as Default until a camera is their own', async () => {
    const road = await makeTrack(roadCourse(), 'Road Course');
    const flat = await makeTrack(oval(), 'Oval');
    const approx = await makeTrack(oval(), 'Oval', { exact: false });
    const list = await store.listCameraTracks();
    const ids = list.map((t) => t.trackId);
    assert.ok(ids.includes(road.id) && ids.includes(flat.id));
    assert.ok(!ids.includes(approx.id));
    assert.deepEqual(list.find((t) => t.trackId === road.id).customCameras, []);
    assert.equal(await store.readTrackCameras(approx.id), null);
    // Nothing is stored for tracks that use the defaults
    const [{ n }] = await q('SELECT count(*)::int AS n FROM racingcoach."TrackCameraConfigurations"');
    assert.equal(n, 0);
  });

  for (const [kind, outline] of [
    ['Road Course', roadCourse],
    ['Oval', oval],
  ]) {
    test(`${kind}: save, read back, reset, with an event for each change`, async () => {
      const admin = await makeAdmin();
      const track = await makeTrack(outline(), kind);
      const detail = await store.readTrackCameras(track.id);
      assert.deepEqual(detail.custom, [null, null, null, null]);
      const cam2 = cameraFor(track, 2, 5);
      const cam4 = cameraFor(track, 4, 10);
      const saved = await store.saveTrackCameras(track.id, [{ number: 2, camera: cam2 }, { number: 4, camera: cam4 }], 0 + admin, detail.revision);
      assert.equal(saved.custom[0], null);
      assert.equal(saved.custom[2], null);
      for (const [got, want] of [
        [saved.custom[1], cam2],
        [saved.custom[3], cam4],
      ]) {
        for (const k of Object.keys(want)) assert.ok(Math.abs(got[k] - want[k]) < 1e-9, `${k}: ${got[k]} vs ${want[k]}`);
      }
      assert.equal(saved.meta[1].updatedBy, 'Camera Admin');
      assert.notEqual(saved.revision, detail.revision);
      assert.deepEqual((await store.listCameraTracks()).find((t) => t.trackId === track.id).customCameras, [2, 4]);
      assert.equal(rules.configStatus(2), 'partial');

      // Saving again updates the row in place (one per track and camera)
      const again = await store.saveTrackCameras(track.id, [{ number: 2, camera: { ...cam2, tiltDeg: 50 } }], admin, saved.revision);
      assert.equal(again.custom[1].tiltDeg, 50);
      const [{ n }] = await q('SELECT count(*)::int AS n FROM racingcoach."TrackCameraConfigurations" WHERE track_id = $1', [track.id]);
      assert.equal(n, 2);

      const reset = await store.resetTrackCameras(track.id, [2], admin, again.revision);
      assert.equal(reset.custom[1], null);
      assert.ok(reset.custom[3]);
      assert.notEqual(reset.revision, again.revision);
      const events = await q('SELECT camera_number, action, before, after FROM racingcoach."TrackCameraEvents" WHERE track_id = $1 ORDER BY id', [track.id]);
      assert.deepEqual(
        events.map((e) => `${e.action}:${e.camera_number}`),
        ['save:2', 'save:4', 'save:2', 'reset:2']
      );
      assert.equal(events[2].before.tiltDeg, cam2.tiltDeg);
      assert.equal(events[3].after, null);
    });
  }

  test('a stale revision is refused, and nothing changes', async () => {
    const admin = await makeAdmin();
    const track = await makeTrack(roadCourse(), 'Road Course');
    const first = await store.readTrackCameras(track.id);
    await store.saveTrackCameras(track.id, [{ number: 1, camera: cameraFor(track, 1) }], admin, first.revision);
    const error = await errorOf(store.saveTrackCameras(track.id, [{ number: 3, camera: cameraFor(track, 3) }], admin, first.revision));
    assert.equal(error?.reason, 'conflict');
    assert.equal((await store.readTrackCameras(track.id)).custom[2], null);
    // A reset changes the revision too, though it leaves fewer rows
    const now = await store.readTrackCameras(track.id);
    const after = await store.resetTrackCameras(track.id, [1], admin, now.revision);
    assert.equal(after.custom[0], null);
    const stale = await errorOf(store.resetTrackCameras(track.id, [1], admin, now.revision));
    assert.equal(stale?.reason, 'conflict');
  });

  test('a camera too far from the track, or out of range, is refused, and a save is all or nothing', async () => {
    const admin = await makeAdmin();
    const track = await makeTrack(oval(), 'Oval');
    const { revision } = await store.readTrackCameras(track.id);
    const far = { ...cameraFor(track, 1), lat: 29.185 + 0.5 };
    const error = await errorOf(store.saveTrackCameras(track.id, [{ number: 2, camera: cameraFor(track, 2) }, { number: 1, camera: far }], admin, revision));
    assert.equal(error?.reason, 'invalid');
    assert.deepEqual(error.problems, [{ camera: 1, problems: ['tooFar'] }]);
    assert.deepEqual((await store.readTrackCameras(track.id)).custom, [null, null, null, null]);
    // The same camera twice in one save
    const twice = await errorOf(store.saveTrackCameras(track.id, [{ number: 2, camera: cameraFor(track, 2) }, { number: 2, camera: cameraFor(track, 2) }], admin, null));
    assert.equal(twice?.reason, 'invalid');
    // The database's own checks stand behind the store's
    const check = await errorOf(
      q(
        `INSERT INTO racingcoach."TrackCameraConfigurations" (track_id, camera_number, eye_latitude, eye_longitude, altitude_m, heading_deg, tilt_deg, fov_deg)
         VALUES ($1, 5, 0, 0, 100, 0, 60, 37)`,
        [track.id]
      )
    );
    assert.match(String(check?.message), /check constraint/);
    assert.equal((await errorOf(store.saveTrackCameras(999_999, [{ number: 1, camera: cameraFor(track, 1) }], admin, null)))?.reason, 'noTrack');
  });

  test('defaults: built in until saved, saved and audited, refused when stale, and back to built in', async () => {
    const admin = await makeAdmin();
    const start = await store.readCameraDefaults();
    assert.equal(start.saved, false);
    assert.equal(start.revision, 'builtIn');
    assert.deepEqual(start.defaults, rules.BUILT_IN_DEFAULTS);
    const mine = rules.BUILT_IN_DEFAULTS.map((d, i) => ({ ...d, tiltDeg: 55 + i }));
    const saved = await store.saveCameraDefaults(mine, admin, start.revision);
    assert.equal(saved.saved, true);
    assert.deepEqual(saved.defaults, mine);
    assert.equal(saved.updatedBy, 'Camera Admin');
    const stale = await errorOf(store.saveCameraDefaults(mine, admin, 'builtIn'));
    assert.equal(stale?.reason, 'conflict');
    const bad = await errorOf(store.saveCameraDefaults(mine.slice(0, 3), admin, saved.revision));
    assert.equal(bad?.reason, 'invalid');
    const reset = await store.resetCameraDefaults(admin, saved.revision);
    assert.equal(reset.saved, false);
    assert.equal(reset.revision, 'builtIn');
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM racingcoach."SiteSettings" WHERE key = $1`, [store.DEFAULTS_KEY]);
    assert.equal(n, 0);
    const events = await q(`SELECT action FROM racingcoach."TrackCameraEvents" WHERE track_id IS NULL ORDER BY id`);
    assert.deepEqual(
      events.map((e) => e.action),
      ['saveDefaults', 'resetDefaults']
    );
  });

  test('Live Racing: each track resolves its own cameras over the defaults, cached until a change', async () => {
    const admin = await makeAdmin();
    const road = await makeTrack(roadCourse(), 'Road Course');
    const flat = await makeTrack(oval(), 'Oval');
    store.forgetLiveCameras();
    assert.equal(await store.readLiveCameraSet('no such track'), null);
    const before = await store.readLiveCameraSet(road.key.toUpperCase());
    assert.equal(before.defaults, null);
    assert.deepEqual(before.custom, [null, null, null, null]);
    // Every camera falls back to the built-in default
    assert.deepEqual(
      rules.resolveCameras(before).map((c) => c.source),
      ['builtIn', 'builtIn', 'builtIn', 'builtIn']
    );

    // Changed underneath the cache (another server): still the cached set within 30 s
    await q(
      `INSERT INTO racingcoach."TrackCameraConfigurations" (track_id, camera_number, eye_latitude, eye_longitude, altitude_m, heading_deg, tilt_deg, fov_deg)
       VALUES ($1, 3, $2, $3, 200, 10, 60, 40)`,
      [road.id, road.outline.points[0][0], road.outline.points[0][1]]
    );
    assert.equal((await store.readLiveCameraSet(road.key)).revision, before.revision);
    // A save through the store forgets the cache at once
    const detail = await store.readTrackCameras(road.id);
    await store.saveTrackCameras(road.id, [{ number: 1, camera: cameraFor(road, 1, 20) }], admin, detail.revision);
    const mine = rules.BUILT_IN_DEFAULTS.map((d) => ({ ...d, share: 0.5 }));
    await store.saveCameraDefaults(mine, admin, null);
    const after = await store.readLiveCameraSet(road.key);
    assert.notEqual(after.revision, before.revision);
    assert.deepEqual(
      rules.resolveCameras(after).map((c) => c.source),
      ['custom', 'default', 'custom', 'default']
    );
    // The oval has no cameras of its own: all four from the saved defaults
    const ovalSet = await store.readLiveCameraSet(flat.key);
    assert.deepEqual(
      rules.resolveCameras(ovalSet).map((c) => c.source),
      ['default', 'default', 'default', 'default']
    );
    assert.equal(ovalSet.defaults[0].share, 0.5);
    await store.resetCameraDefaults(admin, null);
  });

  test('deleting a track deletes its cameras', async () => {
    const admin = await makeAdmin();
    const track = await makeTrack(oval(), 'Oval');
    await store.saveTrackCameras(track.id, [{ number: 1, camera: cameraFor(track, 1) }], admin, null);
    await q('DELETE FROM racingcoach."Tracks" WHERE id = $1', [track.id]);
    const [{ n }] = await q('SELECT count(*)::int AS n FROM racingcoach."TrackCameraConfigurations" WHERE track_id = $1', [track.id]);
    assert.equal(n, 0);
  });
});
