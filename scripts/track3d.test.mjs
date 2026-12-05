// Lap Compare's 3D Track Analysis (docs/track-3d-analysis.md): the lap geometry (src/lib/track3d/geometry.ts) and the
// guards around it: npm run test:track3d

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  approximateLine,
  boundsOf,
  calibratedLine,
  clampExaggeration,
  distanceMeters,
  drawnHeight,
  groundOffset,
  heightModel,
  lapLine3D,
  MAX_POINTS,
  MIN_STEP_M,
  outlineLine,
  stretch,
} from '../src/lib/track3d/geometry.ts';
import {
  calibrationState,
  enuFrame,
  fitTransform,
  fromEcef,
  identityTransform,
  nearestOnPolyline,
  pointAlong,
  pointsSpread,
  preciseLinesAllowed,
  residuals,
  rotatedBy,
  toEcef,
  trackMapStatus,
  transformer,
  transformInBounds,
  verifyProblems,
  VERIFY_MAX_RMS_M,
} from '../src/lib/track3d/calibration.ts';
import { reportOnlyCsp } from '../security-headers.mjs';

// A lap round a circle of radius r meters near Spa, n samples, with a braking zone and the altitude rising 100 m
function circleLap({ n = 3600, r = 1100, alts = true, zeros = 0 } = {}) {
  const lat0 = 50.437;
  const lon0 = 5.971;
  const s = { pcts: [], lats: [], lons: [], alts: [], speeds: [], throttles: [], brakes: [], gears: [] };
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    const braking = i >= 1000 && i < 1060;
    s.pcts.push(i / n);
    s.lats.push(i < zeros ? 0 : lat0 + ((r * Math.sin(a)) / 6371008.8) * (180 / Math.PI));
    s.lons.push(i < zeros ? 0 : lon0 + ((r * Math.cos(a)) / (6371008.8 * Math.cos((lat0 * Math.PI) / 180))) * (180 / Math.PI));
    s.alts.push(alts ? 380 + 100 * Math.sin(a / 2) : NaN);
    s.speeds.push(braking ? 30 : 60);
    s.throttles.push(braking ? 0 : 1);
    s.brakes.push(braking ? 0.9 : 0);
    s.gears.push(braking ? 3 : 5);
  }
  return s;
}

test('a lap becomes a line through its own positions, downsampled for drawing only', () => {
  const samples = circleLap();
  const line = lapLine3D(samples, 120);
  assert.ok(line);
  assert.ok(Math.abs(line.lengthMeters - 2 * Math.PI * 1100) < 5, `length ${line.lengthMeters}`);
  assert.ok(line.points.length < samples.pcts.length);
  assert.ok(line.points.length <= MAX_POINTS + 50);
  assert.equal(line.hasAltitude, true);
  // Every kept point is one of the lap's own samples, unmoved
  for (const p of line.points) {
    assert.equal(p.lat, samples.lats[p.index]);
    assert.equal(p.lon, samples.lons[p.index]);
    assert.equal(p.alt, samples.alts[p.index]);
    assert.ok(Math.abs(p.t - (p.index * 120) / samples.pcts.length) < 1e-9);
  }
  // Points are no further apart than the step, except across a gap in positions
  for (let i = 1; i < line.points.length; i++) {
    assert.ok(distanceMeters(line.points[i - 1], line.points[i]) <= MIN_STEP_M + 2.5);
  }
});

test('the braking zone keeps its exact start and end', () => {
  const line = lapLine3D(circleLap(), 120);
  const indexes = new Set(line.points.map((p) => p.index));
  assert.ok(indexes.has(1000), 'brake on');
  assert.ok(indexes.has(1060), 'brake off');
});

test('0, 0 and missing positions are left out, and too few positions give no line', () => {
  const line = lapLine3D(circleLap({ zeros: 500 }), 120);
  assert.ok(line.points.every((p) => p.index >= 500));
  const none = circleLap();
  none.lats = none.lats.map(() => NaN);
  assert.equal(lapLine3D(none, 120), null);
});

test('without altitude the line lies flat', () => {
  const line = lapLine3D(circleLap({ alts: false }), 120);
  assert.equal(line.hasAltitude, false);
  const model = heightModel([line]);
  assert.equal(model.hasAltitude, false);
  assert.equal(drawnHeight(line.points[10].alt, model, 3, 0, 0.4), 0.4);
});

test('two laps share one height reference, and exaggeration changes only the drawn height', () => {
  const a = lapLine3D(circleLap(), 120);
  const lower = circleLap();
  lower.alts = lower.alts.map((x) => x - 10);
  const b = lapLine3D(lower, 121);
  const model = heightModel([a, b]);
  assert.equal(model.reference, Math.min(...b.points.map((p) => p.alt)));
  const p = a.points[200];
  const before = { ...p };
  const h1 = drawnHeight(p.alt, model, 1, 0, 0);
  const h3 = drawnHeight(p.alt, model, 3, 0, 0);
  assert.ok(Math.abs(h3 - 3 * h1) < 1e-9);
  assert.deepEqual(p, before);
  assert.equal(clampExaggeration(5), 3);
  assert.equal(clampExaggeration(0), 1);
  assert.equal(clampExaggeration(NaN), 1);
});

test('the ground offset is a median, so stray terrain samples do not move the track', () => {
  const model = { reference: 400, hasAltitude: true };
  const samples = Array.from({ length: 21 }, (_, i) => ({ alt: 400 + i, terrain: 450 + i }));
  samples[3].terrain = 9000;
  samples[7].terrain = -500;
  samples[9].terrain = NaN;
  assert.equal(groundOffset(samples, model), 450);
  assert.ok(Number.isNaN(groundOffset([], model)));
});

test('a focus area over the start/finish line takes both ends of the lap', () => {
  const line = lapLine3D(circleLap(), 120);
  const area = stretch(line, 0.95, 0.05);
  assert.ok(area.length > 0);
  assert.ok(area.every((p) => p.pct >= 0.95 || p.pct <= 0.05));
  assert.ok(area.some((p) => p.pct >= 0.95) && area.some((p) => p.pct <= 0.05));
  const b = boundsOf(line.points);
  assert.ok(b.north > b.south && b.east > b.west);
});

test('3D Track Analysis is Admins only while it is built', () => {
  // roles.ts's imports can't load in Node, so the rule is checked as written
  const roles = readFileSync(new URL('../src/lib/roles.ts', import.meta.url), 'utf8');
  assert.match(roles, /export const canUseTrack3dAnalysis = \(user: \{ role: string \} \| null \| undefined\) => !!user && isAdmin\(user\.role\);/);
  const page = readFileSync(new URL('../src/app/racing/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /track3d=\{canUseTrack3dAnalysis\(user\)\}/);
  const route = readFileSync(new URL('../src/app/api/track3d/config/route.ts', import.meta.url), 'utf8');
  assert.match(route, /canUseTrack3dAnalysis\(user\)\) return NextResponse\.json\([^)]*\{ status: 404 \}/);
});

test('no Cesium ion default token: the browser only gets the configured restricted one', () => {
  const viewer = readFileSync(new URL('../src/components/track3d/Track3DViewer.tsx', import.meta.url), 'utf8');
  assert.match(viewer, /Ion\.defaultAccessToken = configRef\.current\.terrain\.ionToken \?\? ''/);
  assert.match(viewer, /baseLayer: false/);
  assert.match(viewer, /geocoder: false/);
  assert.match(reportOnlyCsp(), /connect-src [^;]*https:\/\/assets\.ion\.cesium\.com/);
});

// ---- Phase 2: calibration (src/lib/track3d/calibration.ts) ----

const SPA = { lat: 50.437, lon: 5.971 };
// A circle outline of 500 points round SPA, radius r m
function circleOutline(r = 1100, n = 500) {
  const f = enuFrame(SPA.lat, SPA.lon);
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    const g = f.fromEnu(r * Math.cos(a), r * Math.sin(a), 0);
    return [g.lat, g.lon];
  });
}
const close = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);

test('WGS84 to ECEF and back, and ENU round trips, to the millimetre', () => {
  const [x, y, z] = toEcef(50.437, 5.971, 412.5);
  const g = fromEcef(x, y, z);
  close(g.lat, 50.437, 1e-9, 'lat');
  close(g.lon, 5.971, 1e-9, 'lon');
  close(g.h, 412.5, 1e-3, 'h');
  const f = enuFrame(SPA.lat, SPA.lon);
  const [e, n, u] = f.toEnu(50.44, 5.98, 0);
  const back = f.fromEnu(e, n, u);
  close(back.lat, 50.44, 1e-9, 'lat');
  close(back.lon, 5.98, 1e-9, 'lon');
  // ~0.003 degrees of latitude is ~334 m north
  close(n, 334, 2, 'north');
});

test('the transform rotates clockwise, moves, and inverts exactly', () => {
  const t = { ...identityTransform(SPA), rotationDeg: 90, eastM: 10, northM: -5 };
  const tr = transformer(t);
  const f = enuFrame(SPA.lat, SPA.lon);
  const north = f.fromEnu(0, 100, 0);
  const [lat, lon] = tr.apply(north.lat, north.lon);
  const [e, n] = f.toEnu(lat, lon, 0);
  // 100 m north turned 90 degrees clockwise is 100 m east, then moved
  close(e, 110, 0.01, 'east');
  close(n, -5, 0.01, 'north');
  const [lat2, lon2] = tr.invert(lat, lon);
  close(lat2, north.lat, 1e-10, 'lat');
  close(lon2, north.lon, 1e-10, 'lon');
  assert.equal(rotatedBy(t, 100).rotationDeg, -170);
});

test('best fit recovers a rigid transform from control points, and reports zero error', () => {
  const outline = circleOutline();
  const truth = { ...identityTransform(SPA), rotationDeg: 1.5, eastM: 3.2, northM: -2.1 };
  const tr = transformer(truth);
  const points = [0, 120, 250, 380].map((i, k) => ({ id: `p${k}`, source: outline[i], target: tr.apply(...outline[i]) }));
  const fit = fitTransform(points, identityTransform(SPA));
  close(fit.rotationDeg, 1.5, 1e-6, 'rotation');
  close(fit.eastM, 3.2, 1e-3, 'east');
  close(fit.northM, -2.1, 1e-3, 'north');
  assert.equal(fit.scale, 1);
  const r = residuals(points, fit);
  assert.ok(r.rms < 1e-3 && r.max < 1e-3);
  // With scale allowed it finds the scale too; without, it stays rigid
  const scaled = transformer({ ...truth, scale: 1.01 });
  const sp = points.map((p) => ({ ...p, target: scaled.apply(...p.source) }));
  close(fitTransform(sp, identityTransform(SPA), true).scale, 1.01, 1e-6, 'scale');
  assert.equal(fitTransform(sp, identityTransform(SPA), false).scale, 1);
  assert.equal(fitTransform(points.slice(0, 1), identityTransform(SPA)), null);
});

test('residuals measure each point, the RMS and the largest', () => {
  const outline = circleOutline();
  const f = enuFrame(SPA.lat, SPA.lon);
  const off = (latLon, de) => {
    const [e, n] = f.toEnu(latLon[0], latLon[1], 0);
    const g = f.fromEnu(e + de, n, 0);
    return [g.lat, g.lon];
  };
  const points = [
    { id: 'a', source: outline[0], target: off(outline[0], 3) },
    { id: 'b', source: outline[200], target: off(outline[200], 4) },
  ];
  const r = residuals(points, identityTransform(SPA));
  close(r.perPoint[0], 3, 0.01, 'a');
  close(r.perPoint[1], 4, 0.01, 'b');
  close(r.rms, Math.sqrt(12.5), 0.01, 'rms');
  close(r.max, 4, 0.01, 'max');
});

test('control points must be spread round the circuit, not clustered or on one line', () => {
  const outline = circleOutline();
  const at = (idx) => idx.map((i, k) => ({ id: String(k), source: outline[i], target: outline[i] }));
  assert.equal(pointsSpread(at([0, 160, 330]), outline, SPA), true);
  assert.equal(pointsSpread(at([0, 5, 10]), outline, SPA), false, 'clustered');
  assert.equal(pointsSpread(at([0, 250, 0]), outline, SPA), false, 'on one line');
  assert.equal(pointsSpread(at([0, 250]), outline, SPA), false, 'too few');
});

test('verification needs 3 spread points within tolerance; status follows verification and enabling', () => {
  const outline = circleOutline();
  const base = identityTransform(SPA);
  const good = [0, 160, 330].map((i, k) => ({ id: String(k), source: outline[i], target: outline[i] }));
  assert.deepEqual(verifyProblems({ points: good.slice(0, 2), transform: base, extent: outline }), ['tooFewPoints']);
  assert.deepEqual(verifyProblems({ points: good, transform: base, extent: outline }), []);
  const far = { ...base, eastM: VERIFY_MAX_RMS_M + 3 };
  assert.deepEqual(verifyProblems({ points: good, transform: far, extent: outline }), ['errorTooLarge']);
  const summary = { points: good, transform: base, extent: outline, isVerified: false, isEnabled: false, exists: true, disabledByAdmin: false };
  assert.equal(trackMapStatus(null), 'notConfigured');
  assert.equal(trackMapStatus(summary), 'calibrated');
  assert.equal(trackMapStatus({ ...summary, points: [] }), 'calibrationRequired');
  assert.equal(trackMapStatus({ ...summary, isVerified: true }), 'verified');
  assert.equal(trackMapStatus({ ...summary, isVerified: true, isEnabled: true }), 'enabled');
  assert.equal(trackMapStatus({ ...summary, isVerified: true, disabledByAdmin: true }), 'disabled');
  assert.equal(calibrationState(null), 'notConfigured');
});

test('precise lines only for Admins, or on a verified and enabled track', () => {
  assert.equal(preciseLinesAllowed(null, true), true);
  assert.equal(preciseLinesAllowed(null, false), false);
  assert.equal(preciseLinesAllowed({ isVerified: true, isEnabled: false }, false), false);
  assert.equal(preciseLinesAllowed({ isVerified: true, isEnabled: true }, false), true);
});

test('a calibration moves only the drawn copy of a line, never the lap', () => {
  const line = lapLine3D(circleLap(), 120);
  const before = JSON.stringify(line);
  const moved = calibratedLine(line, { ...identityTransform(SPA), eastM: 5, altitudeM: 2 });
  assert.equal(JSON.stringify(line), before);
  assert.notEqual(moved.points[0].lon, line.points[0].lon);
  assert.equal(moved.points[0].alt, line.points[0].alt + 2);
  assert.equal(moved.points[0].brake, line.points[0].brake);
  assert.equal(calibratedLine(line, null), line);
});

test('the approximate line lies on the centerline by lap position and says so', () => {
  const outline = circleOutline();
  const samples = circleLap({ alts: false });
  samples.lats = samples.lats.map(() => NaN);
  const line = approximateLine(samples, 120, outline);
  assert.equal(line.approximate, true);
  assert.equal(line.hasAltitude, false);
  const p = line.points.find((q) => Math.abs(q.pct - 0.25) < 0.002);
  const expected = outline[125];
  assert.ok(distanceMeters(p, { lat: expected[0], lon: expected[1] }) < 15);
  assert.equal(approximateLine(samples, 120, null), null);
  assert.equal(outlineLine(outline).points.length, 500);
});

test('a source point snaps to the drawn outline and maps back to the same place on the raw one', () => {
  const outline = circleOutline();
  const t = { ...identityTransform(SPA), eastM: 8, rotationDeg: 0.7 };
  const tr = transformer(t);
  const drawn = outline.map(([lat, lon]) => tr.apply(lat, lon));
  const click = drawn[77];
  const near = nearestOnPolyline(drawn, click, SPA);
  assert.ok(near.distance < 0.01);
  const source = pointAlong(outline, near.segment, near.fraction);
  assert.ok(distanceMeters({ lat: source[0], lon: source[1] }, { lat: outline[77][0], lon: outline[77][1] }) < 0.01);
});

test('a calibration may correct imagery, never move a track elsewhere', () => {
  const base = identityTransform(SPA);
  assert.equal(transformInBounds({ ...base, eastM: 20 }), true);
  assert.equal(transformInBounds({ ...base, eastM: 600 }), false);
  assert.equal(transformInBounds({ ...base, scale: 1.2 }), false);
  assert.equal(transformInBounds({ ...base, altitudeM: NaN }), false);
});

test('track maps: Admin-only routes, an additive table, and the privacy inventory', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  for (const route of ['src/app/api/admin/track-maps/route.ts', 'src/app/api/admin/track-maps/[trackId]/route.ts']) {
    assert.match(read(route), /isAdmin\(user\.role\)/, route);
    assert.match(read(route), /status: 404/, route);
  }
  assert.match(read('src/app/admin/track-maps/page.tsx'), /if \(!user \|\| !isAdmin\(user\.role\)\) notFound\(\);/);
  const schema = read('src/lib/track3d/trackMapSchema.ts');
  assert.doesNotMatch(schema, /DROP|ALTER TABLE/i);
  assert.match(schema, /CHECK \(NOT is_enabled OR is_verified\)/);
  assert.match(schema, /verified_by INTEGER REFERENCES racingcoach\."Users"\(id\) ON DELETE SET NULL/);
  assert.match(read('src/lib/personalDataInventory.ts'), /'TrackMapConfigurations'/);
  // The server works out every error figure itself
  assert.match(read('src/lib/track3d/trackMapStore.ts'), /const r = residuals\(input\.points, input\.transform\)/);
});

// Phase 3: telemetry walls (src/lib/track3d/telemetryWalls.ts)

import { lapSamplesFromText } from '../src/lib/lapData.ts';
import {
  STANDARD_GRAVITY,
  WALL_COLORS,
  deltaRates,
  gradients,
  inArea,
  intensify,
  lapChannels3D,
  lateralOffset,
  modeAvailability,
  modeValues,
  pointAtPct,
  referencePoints,
  sharedScale,
  smooth,
  timeDeltas,
  wallPoint,
  wallRuns,
  wallShape,
} from '../src/lib/track3d/telemetryWalls.ts';

// A lap CSV heading north from Indianapolis, climbing, with a braking zone in the middle; columns as the collector
// writes them (ABSActive true/false)
function lapCsv({ n = 600, extra = true, slower = 1 } = {}) {
  const header = ['LapDistPct', 'Speed', 'Brake', 'Throttle', 'SteeringWheelAngle', 'Gear', 'RPM', 'Lat', 'Lon', 'Alt', 'YawRate', 'VelocityX', 'VelocityY'];
  if (extra) header.push('ABSActive', 'LatAccel', 'LongAccel');
  const rows = [header.join(',')];
  for (let i = 0; i < n; i++) {
    const pct = i / n;
    const braking = i >= 250 && i < 300;
    const row = [
      pct,
      (braking ? 30 : 50) / slower,
      braking ? 0.8 : 0,
      braking ? 0 : 1,
      i >= 300 && i < 350 ? -0.5 : 0.2, // a right turn after the braking (iRacing: left positive)
      braking ? 3 : 4,
      braking ? 5000 : 7000,
      39.79 + (i * 2) / 111320, // 2 m a sample, north
      -86.23,
      200 + i * 0.1, // 5% climb
      0.1,
      50,
      0,
    ];
    if (extra) row.push(braking && i % 2 ? 'true' : 'false', 4.9, braking ? -9.80665 : 2);
    rows.push(row.join(','));
  }
  return rows.join('\n');
}

test('the lap reader takes ABSActive, LatAccel and LongAccel; walls get them in their own units', () => {
  const samples = lapSamplesFromText(lapCsv());
  assert.equal(samples.absActive[251], 1);
  assert.equal(samples.absActive[250], 0);
  const ch = lapChannels3D(samples, 60);
  assert.equal(ch.longG[260], -1);
  assert.ok(Math.abs(ch.latG[0] - 4.9 / STANDARD_GRAVITY) < 1e-9);
  // Steering right positive, like Lap Compare's steering chart (iRacing's is left positive)
  assert.ok(ch.steering[310] > 0 && ch.steering[0] < 0);
  assert.ok(Math.abs(ch.times[60] - 6) < 1e-9);
  // The 5% climb, from the lap's own Alt and positions
  assert.ok(Math.abs(ch.gradient[300] - 5) < 0.2, `gradient ${ch.gradient[300]}`);
  assert.ok(ch.frontSlip && ch.balance);

  // Without the columns: no channel, never zeros
  const bare = lapChannels3D(lapSamplesFromText(lapCsv({ extra: false })), 60);
  assert.equal(bare.abs, null);
  assert.equal(bare.longG, null);
  assert.equal(bare.latG, null);
});

test('a mode with no channel is unavailable with its reason; traction control always is', () => {
  const full = lapChannels3D(lapSamplesFromText(lapCsv()), 60);
  const bare = lapChannels3D(lapSamplesFromText(lapCsv({ extra: false })), 60);
  assert.equal(modeAvailability('tc', { target: full, compare: full }), 'noTcChannel');
  assert.equal(modeAvailability('abs', { target: bare, compare: bare }), 'noChannel');
  // One lap having it is enough to draw (the other is told it has none)
  assert.equal(modeAvailability('abs', { target: bare, compare: full }), null);
  assert.equal(modeAvailability('delta', { target: full, compare: null }), 'oneLap');
  const noAlt = { ...bare, altitude: null, gradient: null };
  assert.equal(modeAvailability('elevation', { target: noAlt, compare: noAlt }), 'noAltitude');
  assert.equal(modeAvailability('pedals', { target: bare, compare: null }), null);
});

test('time delta is Compare minus Target at the same lap position; gaining is green, losing red', () => {
  const target = lapChannels3D(lapSamplesFromText(lapCsv()), 60);
  const compare = lapChannels3D(lapSamplesFromText(lapCsv({ slower: 1.1 })), 66);
  const d = timeDeltas(compare, target);
  assert.ok(Math.abs(d[300] - 3) < 0.05, `delta ${d[300]}`);
  const rates = deltaRates(d, compare.pcts, 1200);
  assert.ok(rates[300] > 0);
  assert.equal(wallPoint('delta', rates[300], { min: 0, max: rates[300] }).c, WALL_COLORS.loss);
  assert.equal(wallPoint('delta', -0.1, { min: 0, max: 1 }).c, WALL_COLORS.gain);
});

test('both laps share one scale, and each wall point is that lap’s own sample at the point', () => {
  const samples = lapSamplesFromText(lapCsv());
  const ch = lapChannels3D(samples, 60);
  const line = lapLine3D(samples, 60);
  const fast = modeValues('speed', { channels: ch }, 0, 1200);
  const slow = modeValues('speed', { channels: lapChannels3D(lapSamplesFromText(lapCsv({ slower: 2 })), 120) }, 0, 1200);
  const scale = sharedScale('speed', [fast, slow]);
  assert.deepEqual(scale, { min: 15, max: 50 });
  const shape = wallShape('speed', line.points, fast, scale).main;
  line.points.forEach((p, i) => assert.equal(shape.heights[i], (ch.speed[p.index] - 15) / 35));

  // Pedals: a red brake wall and a green throttle wall, as pressed (0-1)
  const pedals = wallShape('pedals', line.points, modeValues('pedals', { channels: ch }, 0, 1200), { min: 0, max: 1 });
  const braking = line.points.findIndex((p) => p.index >= 250 && p.index < 300);
  assert.equal(pedals.main.heights[braking], 0.8);
  assert.equal(pedals.main.colors[braking], WALL_COLORS.brake);
  assert.equal(pedals.second.heights[braking], 0);
  assert.equal(pedals.second.colors[0], WALL_COLORS.throttle);
});

test('smoothing averages either side but never invents a value; discrete channels aren’t smoothed', () => {
  assert.deepEqual(smooth([0, 0, 3, 0, 0], 1), [0, 1, 1, 1, 0]);
  const withGap = smooth([1, NaN, 3], 1);
  assert.ok(Number.isNaN(withGap[1]));
  assert.equal(withGap[0], 1);
  const ch = lapChannels3D(lapSamplesFromText(lapCsv()), 60);
  assert.equal(modeValues('gear', { channels: ch }, 30, 1200).values, ch.gear);
  assert.equal(modeValues('abs', { channels: ch }, 30, 1200).values, ch.abs);
});

test('walls are drawn in runs of one color, and nothing where the value is zero', () => {
  const runs = wallRuns({ heights: [0, 0, 1, 1, 1, 0, 0, 1, 1], colors: ['a', 'a', 'a', 'a', 'b', 'b', 'b', 'b', 'b'] });
  assert.deepEqual(runs, [
    { from: 1, to: 4, color: 'a' },
    { from: 4, to: 5, color: 'b' },
    { from: 6, to: 8, color: 'b' },
  ]);
});

test('line separation: signed meters from the Target line, left of travel positive', () => {
  const samples = lapSamplesFromText(lapCsv());
  const line = lapLine3D(samples, 60);
  const mid = line.points[Math.floor(line.points.length / 2)];
  const east = { lat: mid.lat, lon: mid.lon + 2 / (111320 * Math.cos((mid.lat * Math.PI) / 180)), pct: mid.pct };
  const off = lateralOffset(line, east);
  assert.ok(Math.abs(off + 2) < 0.05, `offset ${off}`);
  assert.equal(pointAtPct(line, mid.pct), mid);
});

test('colors, areas over the line and reference points', () => {
  assert.equal(intensify('#22c55e', 1), '#22c55e');
  const grey = intensify('#ff0000', 0);
  assert.equal(grey.slice(1, 3), grey.slice(3, 5));
  assert.ok(inArea(0.98, 0.95, 0.05) && inArea(1.02, 0.95, 0.05) && !inArea(0.5, 0.95, 0.05));
  const refs = referencePoints(lapSamplesFromText(lapCsv()), 60, [{ name: 'T1', start: 0.35, end: 0.65 }]);
  const brake = refs.find((r) => r.kind === 'brakePoint');
  assert.ok(brake && Math.abs(brake.pct - 250 / 600) < 0.01, JSON.stringify(refs));
  assert.equal(gradients([1, 1], [1, 1], [NaN, NaN]), null);
});

test('phase 3: walls are drawn only from recorded channels, and the viewer draws them as primitives', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const walls = read('src/lib/track3d/telemetryWalls.ts');
  // Traction control has no channel anywhere: never drawn from something else
  assert.match(walls, /case 'tc':\s*\n\s*return null;/);
  const viewer = read('src/components/track3d/Track3DViewer.tsx');
  assert.match(viewer, /WallGeometry/);
  assert.match(viewer, /PerInstanceColorAppearance/);
});
