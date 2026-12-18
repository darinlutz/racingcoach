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
  pointSpread,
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

test('3D Track Analysis follows 3D Map Services’ access, never a hardcoded role', () => {
  const roles = readFileSync(new URL('../src/lib/roles.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(roles, /canUseTrack3dAnalysis/);
  const page = readFileSync(new URL('../src/app/racing/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /track3d=\{await mapFeaturesOf\(user\)\}/);
  const route = readFileSync(new URL('../src/app/api/track3d/config/route.ts', import.meta.url), 'utf8');
  assert.match(route, /\(await mapFeaturesOf\(user\)\)\.length === 0\) return NextResponse\.json\([^)]*\{ status: 404 \}/);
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

  // The figures behind it, which the Track Map Manager's warning shows
  assert.equal(pointSpread(at([0, 250]), outline, SPA), null);
  const line = pointSpread(at([0, 250, 0]), outline, SPA);
  assert.ok(line.spanShare > 0.4 && line.spreadRatio < 0.01, JSON.stringify(line));
  const spread = pointSpread(at([0, 160, 330]), outline, SPA);
  assert.ok(spread.spanShare >= 0.4 && spread.spreadRatio >= 0.1, JSON.stringify(spread));
  assert.ok(pointSpread(at([0, 5, 10]), outline, SPA).spanShare < 0.4);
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

// Phase 4: playback, the two ways of syncing the cars, and the cameras
const playback = await import('../src/lib/track3d/playback.ts');
const rig = await import('../src/lib/track3d/cameraRig.ts');

// A straight lap heading north from 0,0: `n` samples at 60 Hz, lap position from p0 to p1, a constant speed. Its line
// has a point every sample (no simplification), each sample at t = i / 60
function straightLap(n, p0, p1, { speed = 50, headings = null, alts = null } = {}) {
  const dt = 1 / 60;
  const pcts = Array.from({ length: n }, (_, i) => p0 + ((p1 - p0) * i) / (n - 1));
  const times = pcts.map((_, i) => i * dt);
  const metersPerDeg = 111195;
  const points = pcts.map((pct, i) => ({
    index: i, lat: (speed * times[i]) / metersPerDeg, lon: 0, alt: alts ? alts[i] : NaN, pct, t: times[i], speed, throttle: 1, brake: 0, gear: 4,
  }));
  return {
    line: { points, hasAltitude: !!alts, lengthMeters: speed * times[n - 1] },
    times, pcts, speeds: pcts.map(() => speed), headings, headingOffsetDeg: 0,
  };
}

test('elapsed time: both cars run from their own start together; the shorter lap waits at its end', () => {
  const target = straightLap(601, 0, 1); // 10 s
  const compare = straightLap(661, 0, 1); // 11 s
  assert.equal(playback.clockDuration('time', target, compare), 11);
  assert.equal(playback.clockDuration('distance', target, compare), 10);
  const at5 = playback.carsAt('time', 5, target, compare);
  assert.ok(Math.abs(at5.reference.t - 5) < 1e-9 && Math.abs(at5.other.t - 5) < 1e-9);
  // Same time, different places: the slower lap is behind by lap position
  assert.ok(at5.other.pct < at5.reference.pct);
  const at10_5 = playback.carsAt('time', 10.5, target, compare);
  assert.equal(at10_5.reference.state, 'finished');
  assert.equal(at10_5.reference.t, 10);
  assert.equal(at10_5.other.state, 'running');
});

test('track distance: each car is where its own lap was at the same lap position, never the same sample index', () => {
  const target = straightLap(601, 0, 1); // 10 s
  // The Compare lap is slow in its first half: half the lap in 7 s, the rest in 4 s (different sample counts too)
  const first = straightLap(421, 0, 0.5);
  const second = straightLap(241, 0.5, 1);
  const compare = {
    ...first,
    times: [...first.times, ...second.times.slice(1).map((t) => t + 7)],
    pcts: [...first.pcts, ...second.pcts.slice(1)],
    speeds: [...first.speeds, ...second.speeds.slice(1)],
    line: { ...first.line, points: [...first.line.points, ...second.line.points.slice(1).map((p) => ({ ...p, t: p.t + 7 }))] },
  };
  // At the Target lap's 5 s it's half way round; the Compare lap reached half way at 7 s
  const { reference, other } = playback.carsAt('distance', 5, target, compare);
  assert.ok(Math.abs(reference.pct - 0.5) < 1e-6);
  assert.ok(Math.abs(other.t - 7) < 1e-6, `compare at ${other.t}`);
  assert.ok(Math.abs(other.pct - 0.5) < 1e-6);
  // Its gap is time at this lap position
  assert.ok(Math.abs(playback.gapBetween('distance', reference, other, 4000) - 2) < 1e-6);
});

test('track distance: an incomplete lap is held at its nearer end and marked outside', () => {
  const target = straightLap(601, 0, 1);
  const partial = straightLap(301, 0.3, 0.8);
  const early = playback.lapTimeAt('distance', 1, target, partial);
  assert.deepEqual(early, { t: 0, state: 'outside' });
  const late = playback.lapTimeAt('distance', 9.5, target, partial);
  assert.equal(late.state, 'outside');
  assert.equal(late.t, playback.lapDuration(partial));
  assert.equal(playback.gapBetween('distance', playback.poseAt(target, 1), playback.poseAt(partial, 0, 'outside'), 4000), null);
});

test('laps that start before the start/finish line: positions are unwrapped, areas found on the right side of it', () => {
  const short = straightLap(601, -0.01, 0.98);
  assert.ok(Math.abs(playback.unwrapInto(short, 0.995) - -0.005) < 1e-12);
  assert.equal(playback.unwrapInto(short, 0.5), 0.5);
  assert.ok(playback.timeAtPct(short, -0.005) > 0);
  const lap = straightLap(601, -0.01, 1.0);
  // An area over the line runs from its start to the end of the lap
  const over = playback.areaClock(lap, { name: 'T1', start: 0.95, end: 0.05 });
  assert.ok(over && over.end === playback.lapDuration(lap) && over.start > 9);
});

test('poses: interpolated on the drawn line, heading from the lap’s yaw when it has one, never rolled', () => {
  const plain = straightLap(601, 0, 1);
  const pose = playback.poseAt(plain, 5);
  assert.ok(Math.abs(pose.lat - (50 * 5) / 111195) < 1e-9);
  // Travelling north
  assert.ok(pose.heading < 1 || pose.heading > 359);
  assert.equal(pose.slope, 0);
  assert.ok(!('roll' in pose) && !('pitch' in pose));
  // A slide: the car points 20° right of where it's going, turned by the display calibration's rotation
  const sliding = straightLap(601, 0, 1, { headings: Array(601).fill((20 * Math.PI) / 180) });
  sliding.headingOffsetDeg = 1.5;
  assert.ok(Math.abs(playback.poseAt(sliding, 5).heading - 21.5) < 1e-9);
  // An approximate line has no yaw of its own to show
  sliding.line.approximate = true;
  assert.ok(playback.poseAt(sliding, 5).heading < 1 || playback.poseAt(sliding, 5).heading > 359);
  // Uphill: the slope from the lap's own altitude
  const hill = straightLap(601, 0, 1, { alts: Array.from({ length: 601 }, (_, i) => i * (50 / 60) * 0.05) });
  assert.ok(Math.abs(playback.poseAt(hill, 5).slope - 0.05) < 1e-3);
});

test('the clock: loops, stops at the end, and steps through the corners', () => {
  assert.deepEqual(playback.advance(9.9, 0.1, 2, { from: 0, to: 10 }, false), { clock: 10, ended: true });
  const looped = playback.advance(9.9, 0.1, 2, { from: 2, to: 10 }, true);
  assert.ok(!looped.ended && Math.abs(looped.clock - 2.1) < 1e-9);
  const lap = straightLap(601, 0, 1);
  const corners = playback.cornerClocks(lap, [
    { name: 'T3', start: 0.6, end: 0.7 },
    { name: 'T1', start: 0.1, end: 0.2 },
  ]);
  assert.deepEqual(corners.map((c) => c.name), ['T1', 'T3']);
  assert.equal(playback.nextCorner(corners, 0).name, 'T1');
  assert.equal(playback.nextCorner(corners, 1).name, 'T3');
  assert.equal(playback.previousCorner(corners, 6.2).name, 'T1');
  assert.equal(playback.previousCorner(corners, 0.5), null);
  assert.equal(playback.cornerAt(corners, 6.5).name, 'T3');
  assert.deepEqual(playback.PLAYBACK_SPEEDS, [0.25, 0.5, 1, 2, 4, 8]);
  // The trail ends where the car is
  const trail = playback.trailPoints(lap, 5, 1);
  assert.ok(trail.length > 50);
  assert.ok(Math.abs(trail[trail.length - 1].lat - playback.poseAt(lap, 5).lat) < 1e-12);
});

test('cameras: each mode looks at what it should; Free Look is never moved', () => {
  const target = { at: [0, 0, 0], heading: 0, slope: 0 };
  const compare = { at: [20, 0, 0], heading: 0, slope: 0 };
  const input = { target, compare, corner: null };
  const s = (mode, extra = {}) => ({ ...rig.DEFAULT_CAMERA, mode, ...extra });
  assert.equal(rig.rigView(s('free'), input), null);
  const chase = rig.rigView(s('chase'), input);
  assert.ok(chase.eye[1] < 0 && chase.eye[2] > 0, 'behind and above');
  assert.ok(chase.look[1] > 0, 'looking ahead of the car');
  const over = rig.rigView(s('overhead'), input);
  assert.deepEqual([over.eye[0], over.eye[1]], [0, 0]);
  assert.ok(over.eye[2] > 50);
  // Following the Compare car, or both
  assert.equal(rig.rigView(s('overhead', { follow: 'compare' }), input).look[0], 20);
  assert.equal(rig.rigView(s('overhead', { follow: 'both' }), input).look[0], 10);
  // Comparison frames both, further away the further apart they are
  const near = rig.rigView(s('comparison'), input);
  const far = rig.rigView(s('comparison'), { ...input, compare: { ...compare, at: [200, 0, 0] } });
  assert.ok(far.eye[2] > near.eye[2]);
  // The driver's seat looks where the car points, up its slope
  const driver = rig.rigView(s('driver'), { ...input, target: { at: [0, 0, 0], heading: 90, slope: 0.1 } });
  assert.ok(driver.look[0] > driver.eye[0] + 30 && driver.look[2] > driver.eye[2]);
  // Corner Focus frames the corner; Trackside stands outside it, looking at the car
  const corner = Array.from({ length: 30 }, (_, i) => {
    const a = (i / 29) * Math.PI;
    return [100 * Math.cos(a), 100 * Math.sin(a), 0];
  });
  const focus = rig.rigView(s('corner'), { ...input, corner });
  assert.ok(Math.abs(focus.look[0]) < 5);
  const trackside = rig.rigView(s('trackside'), { ...input, corner });
  assert.ok(trackside.eye[1] > 100, 'outside the curve');
  assert.deepEqual(trackside.look.slice(0, 2), [0, 0]);
  // Easing gets there, never past
  const half = rig.easeView(chase, over, rig.easeShare(0.35, 'helicopter'));
  assert.ok(half.eye[2] > chase.eye[2] && half.eye[2] < over.eye[2]);
  // Saved settings are checked
  assert.deepEqual(rig.parseCameraSettings({ mode: 'nope', distance: 99, pitch: 'x' }), { ...rig.DEFAULT_CAMERA, distance: 3 });
});

test('phase 4: cars come from Car Data’s approved models or a labelled fallback, never invented pitch or roll', () => {
  const viewer = readFileSync(new URL('../src/components/track3d/Track3DViewer.tsx', import.meta.url), 'utf8');
  // Cesium's glTF axis correction is off, so the site's own normalization places the model
  assert.match(viewer, /upAxis: Cesium\.Axis\.Z/);
  assert.match(viewer, /forwardAxis: Cesium\.Axis\.X/);
  assert.match(viewer, /liteModelUrl/);
  const source = readFileSync(new URL('../src/lib/track3d/playback.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\broll:/);
});

test('cameras: a chase camera stays outside a car drawn bigger than its true size', () => {
  const input = { target: { at: [0, 0, 0], heading: 0, slope: 0 }, compare: null, corner: null };
  const s = { ...rig.DEFAULT_CAMERA, mode: 'chase' };
  const trueSize = rig.rigView(s, input);
  const big = rig.rigView(s, { ...input, carScale: 5 });
  assert.ok(big.eye[1] < trueSize.eye[1] * 4, 'further behind');
  // Never inside a 4.6 m car drawn 5 times its size
  assert.ok(Math.abs(big.eye[1]) > (4.6 * 5) / 2);
});

test('preferred settings: read back checked, anything stale or hand-edited falls back to the defaults', async () => {
  const prefs = await import('../src/lib/track3d/viewPreferences.ts');
  assert.deepEqual(prefs.parsePreferences(null), prefs.DEFAULT_PREFERENCES);
  assert.deepEqual(prefs.parsePreferences('not json'), prefs.DEFAULT_PREFERENCES);
  const saved = prefs.parsePreferences(JSON.stringify({ camera: { mode: 'chase', follow: 'both' }, cars: { scale: 5, trails: true, labels: 'yes' }, speed: 4, sync: 'time' }));
  assert.equal(saved.camera.mode, 'chase');
  assert.equal(saved.camera.follow, 'both');
  assert.equal(saved.cars.scale, 5);
  assert.equal(saved.cars.trails, true);
  assert.equal(saved.cars.labels, prefs.DEFAULT_CAR_DISPLAY.labels);
  assert.equal(saved.speed, 4);
  assert.equal(saved.sync, 'time');
  const odd = prefs.parsePreferences(JSON.stringify({ cars: { scale: 7 }, speed: 3, sync: 'warp' }));
  assert.equal(odd.cars.scale, 1);
  assert.equal(odd.speed, 1);
  assert.equal(odd.sync, 'distance');
});

// Phase 5: the charts, the elevation profile and the corners
const analysis = await import('../src/lib/track3d/lapAnalysis3d.ts');

// A 1000 m straight north at 50 m/s over a 20 m hill: up 0-300 m (crest), flat, then down into a dip at 700 m
// (compression), and level from 850 m
function hillLap(seconds = 20) {
  const n = 1200; // 1000 m at 50 m/s, 60 Hz
  const length = 1000;
  const alt = (m) => (m < 300 ? (20 * m) / 300 : m < 400 ? 20 : m < 700 ? 20 - (25 * (m - 400)) / 300 : m < 850 ? -5 + (5 * (m - 700)) / 150 : 0);
  const rows = ['LapDistPct,Speed,Brake,Throttle,SteeringWheelAngle,Gear,RPM,Lat,Lon,Alt'];
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const m = p * length;
    rows.push([p, (50 * 20) / seconds, p > 0.45 && p < 0.5 ? 0.8 : 0, p > 0.45 && p < 0.55 ? 0 : 1, 0, 4, 7000, 39.79 + m / 111195, -86.23, 100 + alt(m)].join(','));
  }
  return { samples: lapSamplesFromText(rows.join('\n')), length, seconds };
}

test('charts: peaks survive thinning, scales are shared, values read at a lap position', () => {
  const pcts = Array.from({ length: 1000 }, (_, i) => i / 999);
  const values = pcts.map((_, i) => (i === 500 ? 100 : 0));
  const path = analysis.chartPath(pcts, values, 0, 1, 50);
  assert.ok(path.length <= 100);
  assert.ok(path.some(([, y]) => y === 100), 'the one-sample spike is kept');
  // Zoomed in: samples just before the window (its margin) start a column of their own
  const zoomed = analysis.chartPath(pcts, pcts.map((p) => p * 10), 0.4, 0.6, 50);
  assert.ok(zoomed.length > 0 && zoomed.every(([x]) => x >= 0.4 - 0.004 - 1e-9 && x <= 0.6 + 0.004 + 1e-9));
  assert.deepEqual(analysis.chartScale('throttle', [[5, 20]]), [0, 100]);
  const [lo, hi] = analysis.chartScale('steering', [[-30, 10], [5, 60]]);
  assert.ok(lo === -hi && hi > 60);
  assert.equal(analysis.valueAtPct([0, 0.5, 1], [0, 10, 20], 0.25), 5);
  assert.ok(Number.isNaN(analysis.valueAtPct([0.2, 0.5], [0, 10], 0.1)), 'outside the lap is no value');
  assert.equal(analysis.chartAvailability('tc', null, null), 'noTcChannel');
  assert.equal(analysis.DEFAULT_CHARTS.every((c) => analysis.CHART_CHANNELS.includes(c)), true);
});

test('elevation: highest and lowest, climb and descent, uphill and downhill, a crest and a compression', async () => {
  const { lapChannels3D } = await import('../src/lib/track3d/telemetryWalls.ts');
  const lap = hillLap();
  const ch = lapChannels3D(lap.samples, lap.seconds);
  const profile = analysis.elevationProfile(ch, lap.length);
  assert.ok(Math.abs(profile.highest.alt - 120) < 0.01);
  assert.ok(Math.abs(profile.lowest.alt - 95) < 0.01);
  assert.ok(Math.abs(profile.climb - 25) < 1, `climb ${profile.climb}`);
  assert.ok(Math.abs(profile.descent - 25) < 1, `descent ${profile.descent}`);
  const kinds = profile.sections.map((s) => s.kind);
  assert.deepEqual(kinds, ['uphill', 'downhill', 'uphill']);
  assert.ok(Math.abs(profile.sections[0].maxGradient - 6.67) < 0.2);
  const crest = profile.features.find((f) => f.kind === 'crest');
  const compression = profile.features.find((f) => f.kind === 'compression');
  assert.ok(crest && compression, JSON.stringify(profile.features));
  assert.ok(crest.pct > 0.28 && crest.pct < 0.42, `crest at ${crest.pct}`);
  assert.ok(compression.pct > 0.68 && compression.pct < 0.72, `compression at ${compression.pct}`);
  // The drawing's exaggeration isn't an input: the profile is the lap's own altitude
  assert.equal(analysis.elevationProfile.length, 2);
  // No altitude, no profile
  assert.equal(analysis.elevationProfile({ ...ch, altitude: null, gradient: null }, lap.length), null);
});

test('corners: both laps measured as Lap Compare measures them, delta Compare minus Target, the brakepoint’s gradient', async () => {
  const { lapChannels3D } = await import('../src/lib/track3d/telemetryWalls.ts');
  const lap = hillLap();
  const ch = lapChannels3D(lap.samples, lap.seconds);
  // The Compare lap: the same, 10% slower everywhere
  const slower = hillLap(22);
  const chSlow = lapChannels3D(slower.samples, slower.seconds);
  const area = { name: 'T1', start: 0.4, end: 0.6 };
  const c = analysis.cornerComparison(area, { samples: lap.samples, seconds: lap.seconds, channels: ch }, { samples: slower.samples, seconds: slower.seconds, channels: chSlow });
  assert.ok(Math.abs(c.target.seconds - 4) < 0.05 && Math.abs(c.delta - 0.4) < 0.05);
  assert.ok(Math.abs(c.target.brakePoint - 0.45) < 0.002);
  assert.ok(c.target.maxBrake > 0.79);
  // Braking at 450 m: on the downhill (−25 m over 300 m, about −8.3%)
  assert.ok(c.target.brakeGradient < -7 && c.target.brakeGradient > -9.5, `gradient ${c.target.brakeGradient}`);
  assert.ok(Math.abs(analysis.deltaAtPct(ch, chSlow, 0.5) - 1) < 0.01);
  assert.ok(Math.abs(analysis.pctDistance(0.98, 0.02, 1000) - 40) < 1e-9, 'the short way round the line');
  assert.deepEqual(analysis.cornerZoom({ start: 0.95, end: 0.05 }, 0), { from: 0.95, to: 1.05 });
});

// Phase 6: the findings the AI Race Engineer may point at, and Show on 3D Map
const findingsLib = await import('../src/lib/track3d/findings.ts');
const findingSchema = await import('../src/lib/track3d/findingSchema.ts');

// A 1000 m straight north through one corner (focus area 400-600 m): braking from brakeAt to release, down to minSpeed,
// the steering on from 470 m to 560 m, back on the throttle at throttleAt; ABS on while braking when abs
function cornerLap({ brakeAt = 0.45, release = 0.5, throttleAt = 0.55, minSpeed = 25, steer = 0.3, abs = false } = {}) {
  const n = 1200;
  const rows = ['LapDistPct,Speed,Brake,Throttle,SteeringWheelAngle,Gear,RPM,Lat,Lon,Alt,ABSActive'];
  let seconds = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const braking = p >= brakeAt && p < release;
    let speed = 50;
    if (braking) speed = 50 - ((50 - minSpeed) * (p - brakeAt)) / (release - brakeAt);
    else if (p >= release && p < throttleAt) speed = minSpeed;
    else if (p >= throttleAt && p < 0.65) speed = minSpeed + ((50 - minSpeed) * (p - throttleAt)) / (0.65 - throttleAt);
    seconds += 1000 / n / speed;
    rows.push([p, speed, braking ? 0.8 : 0, braking || (p >= release && p < throttleAt) ? 0 : 1, p >= 0.47 && p < 0.56 ? steer : 0, 3, 6000, 39.79 + (p * 1000) / 111195, -86.23, 100, braking && abs ? 'true' : 'false'].join(','));
  }
  return { samples: lapSamplesFromText(rows.join('\n')), seconds };
}
const AREA = [{ name: 'T1', start: 0.4, end: 0.6 }];
function findingsOf(target, compare, extra = {}) {
  const lap = (l) => ({ samples: l.samples, seconds: l.seconds, channels: lapChannels3D(l.samples, l.seconds) });
  return findingsLib.lapFindings({ areas: AREA, target: lap(target), compare: lap(compare), lapLengthM: 1000, ...extra });
}

test('findings: two identical laps have none; every finding is measured on the laps, with IDs in order', () => {
  assert.deepEqual(findingsOf(cornerLap(), cornerLap()), []);
  const found = findingsOf(cornerLap(), cornerLap({ brakeAt: 0.44, throttleAt: 0.57 }));
  assert.deepEqual(found.map((f) => f.id), found.map((_, i) => `F${i + 1}`));
  assert.ok(found.every((f) => f.area === 'T1' && f.start >= 0 && f.start < 1 && f.end >= 0 && f.end < 1));
});

test('findings: early braking and late throttle, the places on each lap and the braking zone highlighted', () => {
  const found = findingsOf(cornerLap(), cornerLap({ brakeAt: 0.44, throttleAt: 0.57 }));
  const brake = found.find((f) => f.kind === 'brakeEarly');
  assert.ok(brake, JSON.stringify(found.map((f) => f.kind)));
  close(brake.diff, -10, 1, 'brakepoint difference (m)');
  close(brake.at.target, 0.45, 0.002, 'Target brakepoint');
  close(brake.at.compare, 0.44, 0.002, 'Compare brakepoint');
  close(brake.start, 0.44, 0.002, 'braking zone start');
  assert.ok(brake.end >= 0.5 - 0.002, `braking zone end ${brake.end}`);
  assert.equal(brake.metric, 'brake');
  assert.equal(brake.highlight, 'brakingZone');
  assert.equal(brake.camera, 'corner');
  const throttle = found.find((f) => f.kind === 'throttleLate');
  assert.ok(throttle);
  close(throttle.diff, 20, 1.5, 'throttle pickup difference (m)');
  assert.equal(throttle.metric, 'throttle');
  // Later braking is the other kind, and differences under the threshold are no finding
  assert.ok(findingsOf(cornerLap(), cornerLap({ brakeAt: 0.46 })).some((f) => f.kind === 'brakeLate'));
  assert.ok(!findingsOf(cornerLap(), cornerLap({ brakeAt: 0.448 })).some((f) => f.kind.startsWith('brake')));
});

test('findings: trail braking, minimum speed, ABS and the driving line; time lost first', () => {
  const trail = findingsOf(cornerLap(), cornerLap({ release: 0.53, throttleAt: 0.55 }));
  const t = trail.find((f) => f.kind === 'trailBraking');
  assert.ok(t, JSON.stringify(trail.map((f) => f.kind)));
  assert.ok(t.diff >= findingsLib.THRESHOLDS.trailM);
  const slow = findingsOf(cornerLap(), cornerLap({ minSpeed: 22 }));
  const m = slow.find((f) => f.kind === 'minSpeed');
  close(m.diff, -3, 0.2, 'minimum speed difference (m/s)');
  assert.equal(slow[0].kind, 'timeLoss', 'the area’s time loss comes first');
  const abs = findingsOf(cornerLap(), cornerLap({ abs: true })).find((f) => f.kind === 'abs');
  assert.ok(abs && abs.compare > abs.target && abs.unit === 'share');
  const line = findingsOf(cornerLap(), cornerLap({ minSpeed: 22 }), { lines: [{ area: 'T1', secondsDiff: 0.2, maxOffsetM: 1.5, maxOffsetAtPct: 50 }] }).find((f) => f.kind === 'line');
  close(line.at.compare, 0.5, 1e-9, 'where the lines are furthest apart');
  // A faster Compare lap is never told to change its line
  assert.ok(!findingsOf(cornerLap(), cornerLap(), { lines: [{ area: 'T1', secondsDiff: -0.2, maxOffsetM: 3, maxOffsetAtPct: 50 }] }).some((f) => f.kind === 'line'));
  // Traction control is never a finding: no lap file has it
  assert.ok(!findingsLib.FINDING_KINDS.includes('tc'));
});

test('findings: the AI’s facts give no place on the track, and the reference has the spec’s fields', () => {
  const found = findingsOf(cornerLap(), cornerLap({ brakeAt: 0.44, minSpeed: 22, throttleAt: 0.57 }));
  const facts = findingsLib.findingFacts(found, 'standard');
  assert.equal(facts.length, found.length);
  for (const f of facts) {
    assert.match(f.text, /^F\d+ \(T1, Compare [+-]\d+\.\d{3} s in the area\): /);
    assert.doesNotMatch(f.text, /start\/finish|from the line|% of the lap|into the lap/);
  }
  assert.match(facts.find((f) => f.text.includes('braked')).text, /33 ft earlier/);
  const ref = findingsLib.findingReference(found[0], { trackKey: 'monza full', targetLapId: 'a', compareLapId: 'b', lapLengthM: 1000 });
  assert.deepEqual(Object.keys(ref).sort(), ['cornerId', 'endDistance', 'focusAreaId', 'highlightType', 'lapIds', 'layoutId', 'recommendedCameraMode', 'startDistance', 'telemetryMetric', 'trackId']);
});

test('findings: the AI’s references keep only IDs that were sent, of the paragraph’s own area', () => {
  const facts = [
    { id: 'F1', area: 'T1', text: 'x' },
    { id: 'F2', area: 'T1', text: 'x' },
    { id: 'F3', area: 'T2', text: 'x' },
  ];
  const refs = findingSchema.checkedReferences(
    [
      { area: 'T1', findings: ['F1', 'F3', 'F9', 'F1', 'F2'] },
      { area: 'T2', findings: ['F3'] },
      { area: 'T3', findings: ['F1'] },
      'nonsense',
    ],
    facts
  );
  assert.deepEqual(refs, [
    { area: 'T1', findings: ['F1', 'F2'] },
    { area: 'T2', findings: ['F3'] },
    { area: 'T3', findings: [] },
  ]);
  assert.deepEqual(findingSchema.checkedReferences('x', facts), []);
  // A paragraph labelled with an area its text doesn't name keeps none (T12 is not T1-2)
  assert.deepEqual(
    findingSchema.checkedReferences([{ area: 'T1', findings: ['F1'] }, { area: 'T2', findings: ['F3'] }], facts, ['In T1-2 you braked early.', 'In T2 the speed was low.']),
    [{ area: 'T1', findings: [] }, { area: 'T2', findings: ['F3'] }]
  );
  assert.equal(findingsLib.namesArea('In T1-2, brake later.', 'T1-2'), true);
  assert.equal(findingsLib.namesArea('In T12, brake later.', 'T1'), false);
  assert.equal(findingsLib.namesArea('Through s1 (the esses).', 'S1'), true);
  assert.equal(findingSchema.findingFactsSchema.safeParse([{ id: 'F1; drop', area: 'T1', text: 'x' }]).success, false);
  // IDs written into the text are taken out, never a paragraph break or the words around them
  assert.equal(findingSchema.withoutFindingIds('Brake later (F1).\n\n(F2, F3) In T2 the F1 car [F4] lost time.'), 'Brake later.\n\n In T2 the F1 car lost time.');
});

test('phase 6: findings only for 3D Track Analysis users, no zod in the browser, the summary can’t invent places', () => {
  const route = readFileSync(new URL('../src/app/api/lap-summary/route.ts', import.meta.url), 'utf8');
  assert.match(route, /const aiMap = \(await mapFeaturesOf\(user\)\)\.includes\('aiMapIntegration'\);/);
  assert.match(route, /aiMap \? findings\.data : \[\]/);
  for (const file of ['../src/components/LapCompare.tsx', '../src/components/track3d/FindingsList.tsx', '../src/components/track3d/Track3DAnalysis.tsx', '../src/lib/track3d/findings.ts', '../src/lib/practiceItems.ts']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /from 'zod'|import \{[^}]*\} from '@\/lib\/track3d\/findingSchema'/, `${file} must not load zod`);
  }
  const summary = readFileSync(new URL('../src/lib/lapSummary.ts', import.meta.url), 'utf8');
  assert.match(summary, /never make one up/);
  assert.match(summary, /checkedReferences\(answer\.references, findings, paragraphTexts\)/);
});

// Phase 7: 3D Map Services (src/lib/track3d/mapAccess.ts, pure)
const mapAccess = await import('../src/lib/track3d/mapAccess.ts');
const viewPrefs = await import('../src/lib/track3d/viewPreferences.ts');

test('phase 7: access is per membership level, Admins only by default, no mode means nothing', () => {
  const d = mapAccess.DEFAULT_MAP_SERVICES;
  assert.deepEqual(d.access, { Bronze: [], Silver: [], Gold: [] });
  assert.equal(d.providers.google, false);
  const admin = { role: 'Admin', membershipLevel: 'Bronze' };
  const gold = { role: 'User', membershipLevel: 'Gold' };
  const coach = { role: 'Coach', membershipLevel: 'Silver' };
  assert.deepEqual(mapAccess.mapFeaturesFor(admin, d), [...mapAccess.MAP_FEATURES]);
  assert.deepEqual(mapAccess.mapFeaturesFor(gold, d), []);
  assert.deepEqual(mapAccess.mapFeaturesFor(null, d), []);
  const open = mapAccess.parseMapServices({ access: { Silver: ['satellite3d', 'animatedCars'], Gold: ['animatedCars', 'aiMapIntegration'] } });
  // A coach counts as their level
  assert.deepEqual(mapAccess.mapFeaturesFor(coach, open), ['satellite3d', 'animatedCars']);
  // Extras without a map mode give nothing
  assert.deepEqual(mapAccess.mapFeaturesFor(gold, open), []);
  // An unknown level counts as Bronze
  assert.equal(mapAccess.tierOf({ membershipLevel: 'Platinum' }), 'Bronze');
});

test('phase 7: settings read back are checked, unknown features dropped, numbers in range', () => {
  const s = mapAccess.parseMapServices({
    providers: { google: true, esri: 'yes' },
    defaults: { mode: 'hologram', imagery: 'none' },
    access: { Bronze: ['satellite2d', 'teleport', 'satellite2d'] },
    limits: { sessionsPerUserMonth: 0, photorealPerMonth: null, monthlyBudgetUsd: -5 },
    prices: { googlePer1000Roots: 7, esriPer1000Tiles: null },
    fallback: 'photoreal',
  });
  assert.equal(s.providers.google, true);
  assert.equal(s.providers.esri, true);
  assert.equal(s.defaults.mode, 'satellite3d');
  assert.equal(s.defaults.imagery, 'none');
  assert.deepEqual(s.access.Bronze, ['satellite2d']);
  assert.equal(s.limits.sessionsPerUserMonth, null);
  assert.equal(s.limits.photorealPerMonth, null);
  assert.equal(s.limits.monthlyBudgetUsd, 50);
  assert.equal(s.prices.googlePer1000Roots, 7);
  assert.equal(s.fallback, 'satellite3d');
  assert.deepEqual(mapAccess.parseMapServices('garbage'), mapAccess.DEFAULT_MAP_SERVICES);
});

test('phase 7: cost safeguards stop photorealistic tiles at each limit, with the reason', () => {
  const s = mapAccess.parseMapServices({ providers: { google: true }, limits: { photorealPerMonth: 10, photorealPerUserMonth: 2, monthlyBudgetUsd: 20, sessionsPerUserMonth: 5 } });
  const all = [...mapAccess.MAP_FEATURES];
  const usage = { esriTiles: 0, sessions: 0, photorealSessions: 0, userSessions: 0, userPhotorealSessions: 0 };
  assert.equal(mapAccess.photorealAllowed(s, all, usage, 0, true), null);
  assert.equal(mapAccess.photorealAllowed({ ...s, providers: { ...s.providers, google: false } }, all, usage, 0, true), 'off');
  assert.equal(mapAccess.photorealAllowed(s, all, usage, 0, false), 'notConfigured');
  assert.equal(mapAccess.photorealAllowed(s, ['satellite3d'], usage, 0, true), 'notAllowed');
  assert.equal(mapAccess.photorealAllowed(s, all, { ...usage, photorealSessions: 10 }, 0, true), 'siteLimit');
  assert.equal(mapAccess.photorealAllowed(s, all, { ...usage, userPhotorealSessions: 2 }, 0, true), 'userLimit');
  assert.equal(mapAccess.photorealAllowed(s, all, usage, 20, true), 'budget');
  assert.equal(mapAccess.sessionAllowed(s, { ...usage, userSessions: 4 }), null);
  assert.equal(mapAccess.sessionAllowed(s, { ...usage, userSessions: 5 }), 'userLimit');
  // Estimates: Google per root request, Esri per tile (the server default when no price is set), Cesium's plan
  const cost = mapAccess.estimatedMonthCost({ photorealSessions: 2000, esriTiles: 10000 }, s, 0.15);
  assert.equal(cost.google, 12);
  assert.equal(cost.esri, 1.5);
  assert.equal(cost.total, 13.5);
  assert.equal(mapAccess.monthStart(new Date('2026-12-05T13:00:00Z')).toISOString(), '2026-12-01T00:00:00.000Z');
});

test('phase 7: graphics presets, Automatic from the device, saved with the preferences', () => {
  assert.deepEqual(mapAccess.graphicsSettings('ultra', { cores: 2, memoryGb: 2, pixelRatio: 1, mobile: true }).msaa, 8);
  assert.equal(mapAccess.graphicsSettings('auto', { cores: 4, memoryGb: 8, pixelRatio: 1, mobile: false }).resolutionScale, 0.6);
  assert.equal(mapAccess.graphicsSettings('auto', { cores: 6, memoryGb: 8, pixelRatio: 1, mobile: false }).screenSpaceError, 4);
  assert.equal(mapAccess.graphicsSettings('auto', { cores: 12, memoryGb: null, pixelRatio: 2, mobile: false }).resolutionScale, 0.9);
  assert.equal(viewPrefs.parsePreferences(null).graphics, 'auto');
  assert.equal(viewPrefs.parsePreferences(JSON.stringify({ graphics: 'ultra' })).graphics, 'ultra');
  assert.equal(viewPrefs.parsePreferences(JSON.stringify({ graphics: 'insane' })).graphics, 'auto');
});

test('phase 7: stored provider errors hold no key, token, query or email', () => {
  const out = mapAccess.scrubMapError('GET https://tile.googleapis.com/v1/3dtiles/root.json?key=AIzaSyA1234567890abcdefghijklmnop failed for a@b.com');
  assert.doesNotMatch(out, /AIza|key=|a@b\.com/);
  assert.equal(mapAccess.scrubMapError('no tile '.repeat(80)).length, 300);
});

test('phase 7: routes are guarded, keys stay server-side, usage table is additive and covered by privacy', () => {
  const admin = readFileSync(new URL('../src/app/api/admin/map-services/route.ts', import.meta.url), 'utf8');
  assert.equal((admin.match(/if \(!user \|\| !isAdmin\(user\.role\)\) return NextResponse\.json\(\{ error: t\.adminOnly \}, \{ status: 404 \}\)/g) ?? []).length, 2);
  assert.doesNotMatch(admin, /process\.env\.(CESIUM_ION_TOKEN|GOOGLE_MAP_TILES_API_KEY)\b(?!\?\.trim\(\)\))/);
  assert.doesNotMatch(admin, /readJsonLimited\(request, [^)]+\)[^;]*\n[^]*request\.json\(\)/);
  const page = readFileSync(new URL('../src/app/admin/map-services/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /if \(!user \|\| !isAdmin\(user\.role\)\) notFound\(\);/);
  const usage = readFileSync(new URL('../src/app/api/track3d/usage/route.ts', import.meta.url), 'utf8');
  assert.match(usage, /features\.length === 0\) return NextResponse\.json\(\{ error: t\.adminOnly \}, \{ status: 404 \}\)/);
  assert.match(usage, /readJsonLimited\(request, 4 \* 1024\)/);
  assert.match(usage, /limitReached\(key, ABUSE_LIMITS\.mapUsageReportsPerUser\)/);
  assert.doesNotMatch(usage, /request\.json\(\)/);
  // The Google key is sent only when every safeguard is clear
  const services = readFileSync(new URL('../src/lib/track3d/mapServices.ts', import.meta.url), 'utf8');
  assert.match(services, /photoreal: \{ key: blocked \? null : key, blocked \}/);
  assert.match(services, /if \(!\(await meteredServicesOn\(\)\)\)/);
  // Google's tiles are fetched by the browser from Google, never proxied or stored by the site
  assert.match(reportOnlyCsp(), /connect-src [^;]*https:\/\/tile\.googleapis\.com/);
  const schema = readFileSync(new URL('../src/lib/track3d/mapUsageSchema.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(schema, /\b(DROP|ALTER|TRUNCATE)\b|DELETE FROM/);
  assert.match(schema, /user_id INTEGER REFERENCES racingcoach\."Users"\(id\) ON DELETE CASCADE/);
  assert.doesNotMatch(schema, /ip_address|user_agent/);
  const inventory = readFileSync(new URL('../src/lib/personalDataInventory.ts', import.meta.url), 'utf8');
  assert.match(inventory, /tables: \['AiUsage', 'RateLimitOverrides', 'MapUsageEvents'[^\]]*\]/);
  const erasure = readFileSync(new URL('../src/lib/dataErasure.ts', import.meta.url), 'utf8');
  assert.match(erasure, /DELETE FROM racingcoach\."MapUsageEvents" WHERE user_id = \$1/);
  const exportSrc = readFileSync(new URL('../src/lib/personalDataExport.ts', import.meta.url), 'utf8');
  assert.match(exportSrc, /FROM racingcoach\."MapUsageEvents" WHERE user_id = \$1/);
});

test('phase 7: the 3D view follows the features: modes, walls, cars and the AI’s Show on 3D Map', () => {
  const view = readFileSync(new URL('../src/components/track3d/Track3DAnalysis.tsx', import.meta.url), 'utf8');
  assert.match(view, /MAP_MODES\.filter\(\(m\) => features\.includes\(m\)\)/);
  assert.match(view, /advancedWalls \|\| \(BASIC_WALL_MODES as readonly string\[\]\)\.includes\(m\)/);
  assert.match(view, /carDisplay\.show && animatedCars/);
  assert.match(view, /\{aiMap && <FindingsList/);
  const compare = readFileSync(new URL('../src/components/LapCompare.tsx', import.meta.url), 'utf8');
  assert.match(compare, /aiMap && laps3d && summaryReferences/);
  // Photorealistic tiles: Google's own logo and credits on screen, no other geocoder
  const providers = readFileSync(new URL('../src/components/track3d/providers.ts', import.meta.url), 'utf8');
  assert.match(providers, /onlyUsingWithGoogleGeocoder: true/);
  assert.match(providers, /showCreditsOnScreen: true/);
});
