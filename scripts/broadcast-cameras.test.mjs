// The 3D Camera Manager's camera model (src/lib/broadcastCameras/cameraRules.ts): npm run test:broadcast-cameras
// (docs/broadcast-cameras.md). Pure: no database.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaCamera, outlineGeometry } from '../src/lib/liveMap3d.ts';
import {
  BUILT_IN_DEFAULT,
  BUILT_IN_DEFAULTS,
  REFERENCE_VIEW,
  areaFrame,
  areaHeight,
  cameraOfView,
  cameraStart,
  configStatus,
  coveragePercent,
  customProblems,
  defaultCamera,
  defaultView,
  dollyToCoverage,
  footprint,
  fromLocalCamera,
  fromRelative,
  inView,
  lookAt,
  projectPoint,
  resolveCameras,
  resolvedView,
  shareForCoverage,
  toLocalCamera,
  toRelative,
  validCustom,
  validDefault,
  viewOfCamera,
  visibilityByPoint,
} from '../src/lib/broadcastCameras/cameraRules.ts';
import { parseCameraDefaults, parseCustomCamera, sanitizeCameraSet } from '../src/lib/broadcastCameras/cameraInput.ts';

const POINTS = 500;
const close = (a, b, tolerance, what) => assert.ok(Math.abs(a - b) <= tolerance, `${what}: ${a} vs ${b}`);

// A road course: a 1.6 km by 0.8 km rounded rectangle near Monza, with a hill on its back straight
function roadCourse(scale = 1, lat0 = 45.62, lon0 = 9.28) {
  const points = [];
  const alts = [];
  for (let i = 0; i < POINTS; i++) {
    const a = (2 * Math.PI * i) / POINTS;
    // a superellipse: straight-ish sides, rounded corners
    const c = Math.cos(a);
    const s = Math.sin(a);
    const x = 800 * scale * Math.sign(c) * Math.abs(c) ** 0.5;
    const y = 400 * scale * Math.sign(s) * Math.abs(s) ** 0.5;
    points.push([lat0 + y / 110_540, lon0 + x / (111_320 * Math.cos((lat0 * Math.PI) / 180))]);
    alts.push(100 + 12 * Math.max(0, Math.sin(a)));
  }
  return { points, alts };
}
// An oval: a 1.2 km by 0.5 km ellipse at Daytona-ish latitude, flat
function oval() {
  const lat0 = 29.18;
  const lon0 = -81.07;
  return Array.from({ length: POINTS }, (_, i) => {
    const a = (2 * Math.PI * i) / POINTS;
    return [lat0 + (250 * Math.sin(a)) / 110_540, lon0 + (600 * Math.cos(a)) / (111_320 * Math.cos((lat0 * Math.PI) / 180))];
  });
}

const road = roadCourse();
const roadGeometry = outlineGeometry(road.points, road.alts);
const ovalGeometry = outlineGeometry(oval());

test('camera starts frame every quarter on flat, hilly and long layouts after storage rounding', () => {
  const long = roadCourse(5);
  for (const geometry of [roadGeometry, ovalGeometry, outlineGeometry(long.points, long.alts)]) {
    for (const number of [1, 2, 3, 4]) {
      const start = cameraStart(geometry, number);
      assert.deepEqual(customProblems(geometry, start), []);
      assert.equal(coveragePercent(geometry, number, toLocalCamera(geometry, start)), 100);
      assert.ok(start.tiltDeg >= 42 && start.tiltDeg <= 66);
    }
  }
});

test('camera starts rotate with the track and account for the selected hills', () => {
  const rotated = { ...roadGeometry, points: roadGeometry.points.map(([east, north]) => [north, -east]) };
  const original = cameraStart(roadGeometry, 1);
  const turned = cameraStart(rotated, 1);
  close((turned.headingDeg - original.headingDeg + 360) % 360, 90, 0.02, 'heading');
  close(turned.altitudeM, original.altitudeM, 0.02, 'altitude');
  assert.notDeepEqual(original, cameraStart(roadGeometry, 1, 0));
});

test('a view and the camera standing behind it turn into each other exactly', () => {
  for (const geometry of [roadGeometry, ovalGeometry]) {
    const camera = { eye: [120, -340], altitude: 85, heading: 37, tilt: 62, fov: 42 };
    const view = viewOfCamera(geometry, camera, 3, 900);
    close(view.height, 3, 1e-9, 'looks at the ground at the plane');
    const back = cameraOfView(geometry, view, 900);
    close(back.eye[0], camera.eye[0], 1e-6, 'x');
    close(back.eye[1], camera.eye[1], 1e-6, 'y');
    close(back.altitude, camera.altitude, 1e-6, 'altitude');
    close(back.heading, camera.heading, 1e-9, 'heading');
    close(back.tilt, camera.tilt, 1e-9, 'tilt');
    // The same camera in a taller view is the same camera: only deck.gl's zoom changes
    const taller = viewOfCamera(geometry, camera, 3, 1800);
    close(taller.zoom - view.zoom, 1, 1e-9, 'twice the pixels is one zoom level');
  }
});

test('the stored camera is latitude and longitude, and comes back to the same meters', () => {
  const local = { eye: [-250.25, 410.5], altitude: 40, heading: 365, tilt: 95, fov: 5 };
  const stored = fromLocalCamera(roadGeometry, local);
  assert.ok(validCustom(stored));
  // Out of range settings are brought into range: heading wraps, tilt and field of view are clamped
  assert.equal(stored.headingDeg, 5);
  assert.equal(stored.tiltDeg, 80);
  assert.equal(stored.fovDeg, 10);
  const back = toLocalCamera(roadGeometry, stored);
  close(back.eye[0], -250.25, 0.01, 'x');
  close(back.eye[1], 410.5, 0.01, 'y');
});

test('the default cameras are exactly the Live Racing cameras from before', () => {
  const size = { width: 1000, height: 750 };
  for (const geometry of [roadGeometry, ovalGeometry]) {
    for (let quarter = 0; quarter < 4; quarter++) {
      const before = areaCamera(geometry, quarter, { ...size, heightScale: 1 });
      const now = defaultView(geometry, quarter + 1, BUILT_IN_DEFAULT, { ...size, heightScale: 1 });
      for (const k of ['bearing', 'pitch', 'zoom', 'height']) close(now[k], before[k], 1e-9, k);
      close(now.center[0], before.center[0], 1e-9, 'center x');
      close(now.center[1], before.center[1], 1e-9, 'center y');
    }
  }
});

test('resolution: custom, then the global default, then the built-in default; invalid settings are skipped', () => {
  const custom = fromLocalCamera(roadGeometry, { eye: [0, 0], altitude: 60, heading: 90, tilt: 60, fov: 40 });
  const def = { tiltDeg: 55, share: 0.5, fovDeg: 45 };
  const resolved = resolveCameras({
    revision: 'r1',
    defaults: [def, { tiltDeg: 500, share: 0.5, fovDeg: 45 }, null, def],
    custom: [custom, null, { ...custom, tiltDeg: 'x' }, null],
  });
  assert.deepEqual(resolved.map((c) => c.source), ['custom', 'builtIn', 'builtIn', 'default']);
  assert.deepEqual(resolved[3].defaults, def);
  assert.deepEqual(resolved[1].defaults, BUILT_IN_DEFAULTS[1]);
  // Nothing at all: the cameras from before
  assert.deepEqual(resolveCameras(null).map((c) => c.source), ['builtIn', 'builtIn', 'builtIn', 'builtIn']);
  // A custom camera is drawn where it stands
  const view = resolvedView(roadGeometry, resolved[0], { width: 1200, height: 900, heightScale: 1 });
  const back = cameraOfView(roadGeometry, view, 900);
  close(back.altitude, 60, 1e-6, 'altitude');
});

test('a default camera is placed by each track\'s own geometry, not fixed meters', () => {
  const small = outlineGeometry(roadCourse(1).points);
  const large = outlineGeometry(roadCourse(3, 45.62, 9.4).points);
  const a = defaultCamera(small, 2, BUILT_IN_DEFAULT);
  const b = defaultCamera(large, 2, BUILT_IN_DEFAULT);
  assert.ok(Math.hypot(...b.eye) > Math.hypot(...a.eye) * 2, 'the larger track\'s camera stands further out');
});

test('projection: straight ahead is the middle of the screen, the edges are at ±1', () => {
  const camera = { eye: [0, 0], altitude: 100, heading: 0, tilt: 45, fov: 40 };
  const ahead = projectPoint(camera, [0, 100, 0]);
  close(ahead.x, 0, 1e-9, 'x');
  close(ahead.y, 0, 1e-9, 'y');
  assert.equal(projectPoint(camera, [0, -100, 0]), null, 'behind');
  // East of the line of sight is to the right
  assert.ok(projectPoint(camera, [20, 100, 0]).x > 0);
  // Looking straight down, the heading is up the screen
  const down = { ...camera, tilt: 0, heading: 90 };
  assert.ok(projectPoint(down, [10, 0, 0]).y > 0);
  assert.ok(inView(camera, [0, 100, 0]));
  assert.ok(!inView(camera, [500, 100, 0]));
});

test('the footprint is where the corner rays meet the ground, cut off at the horizon', () => {
  const down = { eye: [0, 0], altitude: 100, heading: 0, tilt: 0, fov: 40 };
  const corners = footprint(down, 0, 5000, 1);
  const half = 100 * Math.tan((20 * Math.PI) / 180);
  for (const [x, y] of corners) {
    close(Math.abs(x), half, 1e-6, 'x');
    close(Math.abs(y), half, 1e-6, 'y');
  }
  // Nearly level: the top corners are beyond the horizon and stop at the range
  const level = { ...down, tilt: 80 };
  const [, , topRight] = footprint(level, 0, 2000);
  close(Math.hypot(...topRight), 2000, 1e-6, 'cut at the range');
});

test('coverage is the share of the camera\'s own quarter in view, and the coverage control reaches it', () => {
  for (const [geometry, name] of [
    [roadGeometry, 'road'],
    [ovalGeometry, 'oval'],
  ]) {
    for (const n of [1, 2, 3, 4]) {
      const start = defaultCamera(geometry, n, BUILT_IN_DEFAULT);
      const covered = coveragePercent(geometry, n, start);
      assert.ok(covered > 0 && covered <= 100, `${name} cam ${n}: ${covered}`);
      for (const wanted of [30, 70]) {
        const moved = dollyToCoverage(geometry, n, start, wanted);
        // Heading, tilt and field of view are kept: only the distance changes
        assert.equal(moved.heading, start.heading);
        assert.equal(moved.tilt, start.tilt);
        close(coveragePercent(geometry, n, moved), wanted, 2, `${name} cam ${n} coverage`);
      }
    }
  }
  // Coverage rises as the default cameras' framing widens, and the framing for a coverage is found
  const share = shareForCoverage(roadGeometry, 1, BUILT_IN_DEFAULT, 60);
  close(coveragePercent(roadGeometry, 1, defaultCamera(roadGeometry, 1, { ...BUILT_IN_DEFAULT, share })), 60, 3, 'default coverage');
});

test('every point of the lap is seen by some camera or counted as a gap', () => {
  const cams = [1, 2, 3, 4].map((n) => defaultCamera(ovalGeometry, n, BUILT_IN_DEFAULT));
  const masks = visibilityByPoint(ovalGeometry, cams);
  assert.equal(masks.length, POINTS);
  assert.ok(masks.some((m) => m !== 0));
  // A camera turned away sees nothing
  const away = { eye: [3000, 0], altitude: 20, heading: 90, tilt: 80, fov: 40 };
  assert.ok(visibilityByPoint(ovalGeometry, [away]).every((m) => m === 0));
});

test('look at turns the camera, standing where it is', () => {
  const camera = { eye: [0, 0], altitude: 50, heading: 0, tilt: 10, fov: 40 };
  const turned = lookAt(camera, [50, 0, 0]);
  close(turned.heading, 90, 1e-9, 'heading east');
  close(turned.tilt, 45, 1e-9, 'tilt');
  assert.deepEqual(turned.eye, camera.eye);
});

test('copying relative to the quarter: back to the same place on the same camera, and scaled on a larger track', () => {
  const custom = fromLocalCamera(roadGeometry, { eye: [300, 150], altitude: 45, heading: 200, tilt: 58, fov: 38 });
  const same = fromRelative(roadGeometry, 2, toRelative(roadGeometry, 2, custom));
  close(same.lat, custom.lat, 1e-7, 'lat');
  close(same.lon, custom.lon, 1e-7, 'lon');
  close(same.altitudeM, custom.altitudeM, 0.01, 'altitude');
  close(same.headingDeg, custom.headingDeg, 0.01, 'heading');

  const large = outlineGeometry(roadCourse(3, 45.62, 9.4).points);
  const copied = fromRelative(large, 2, toRelative(roadGeometry, 2, custom));
  const ratio = areaFrame(large, 2).scale / areaFrame(roadGeometry, 2).scale;
  close(copied.altitudeM, Math.min(3000, custom.altitudeM * ratio), 0.05, 'altitude scaled with the quarter');
  assert.equal(copied.tiltDeg, custom.tiltDeg);
  // It covers about as much of its quarter as the original did of its own
  const before = coveragePercent(roadGeometry, 2, toLocalCamera(roadGeometry, custom), 0);
  const after = coveragePercent(large, 2, toLocalCamera(large, copied), 0);
  close(after, before, 8, 'coverage');
});

test('validation and status', () => {
  assert.ok(validDefault(BUILT_IN_DEFAULT));
  assert.ok(!validDefault({ tiltDeg: 60, share: 5, fovDeg: 40 }));
  assert.ok(!validCustom({ lat: 0, lon: 0, altitudeM: 1, headingDeg: 0, tiltDeg: 0, fovDeg: 40 }), 'below the lowest altitude');
  const far = fromLocalCamera(roadGeometry, { eye: [0, 0], altitude: 50, heading: 0, tilt: 50, fov: 40 });
  assert.deepEqual(customProblems(roadGeometry, far), []);
  assert.deepEqual(customProblems(roadGeometry, { ...far, lat: far.lat + 0.5 }), ['tooFar']);
  assert.equal(configStatus(0), 'default');
  assert.equal(configStatus(2), 'partial');
  assert.equal(configStatus(4), 'custom');
  close(areaHeight(roadGeometry, 2, 1), areaHeight(roadGeometry, 2, 2) / 2, 1e-9, 'heights scale');
});

test('input parsing refuses anything out of range and keeps only the settings', () => {
  const ok = { lat: 45.6, lon: 9.2, altitudeM: 50, headingDeg: 359.5, tiltDeg: 60, fovDeg: 40, extra: 'dropped' };
  assert.deepEqual(parseCustomCamera(ok), { lat: 45.6, lon: 9.2, altitudeM: 50, headingDeg: 359.5, tiltDeg: 60, fovDeg: 40 });
  assert.equal(parseCustomCamera({ ...ok, headingDeg: 360 }), null);
  assert.equal(parseCustomCamera({ ...ok, altitudeM: '50' }), null);
  assert.equal(parseCustomCamera({ ...ok, fovDeg: Infinity }), null);
  assert.deepEqual(parseCameraDefaults([BUILT_IN_DEFAULT, BUILT_IN_DEFAULT, BUILT_IN_DEFAULT, BUILT_IN_DEFAULT]), BUILT_IN_DEFAULTS);
  assert.equal(parseCameraDefaults([BUILT_IN_DEFAULT]), null);
  assert.equal(parseCameraDefaults([BUILT_IN_DEFAULT, BUILT_IN_DEFAULT, BUILT_IN_DEFAULT, { ...BUILT_IN_DEFAULT, tiltDeg: 81 }]), null);
  // What the Live Racing page gets from the server is checked again in the browser
  const set = sanitizeCameraSet({ revision: 'x', defaults: 'bad', custom: [ok, 5, null] });
  assert.deepEqual(set.defaults, null);
  assert.equal(set.custom.length, 4);
  assert.equal(set.custom[1], null);
  assert.equal(sanitizeCameraSet(null), null);
});

test('a reference view: 4:3 like the Live Racing map', () => {
  assert.equal(REFERENCE_VIEW.width / REFERENCE_VIEW.height, 4 / 3);
});
