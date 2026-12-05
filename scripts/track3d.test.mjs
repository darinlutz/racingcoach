// Lap Compare's 3D Track Analysis (docs/track-3d-analysis.md): the lap geometry (src/lib/track3d/geometry.ts) and the
// guards around it: npm run test:track3d

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  boundsOf,
  clampExaggeration,
  distanceMeters,
  drawnHeight,
  groundOffset,
  heightModel,
  lapLine3D,
  MAX_POINTS,
  MIN_STEP_M,
  stretch,
} from '../src/lib/track3d/geometry.ts';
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
