// The 3D Virtual Circuit's engine (src/lib/virtualCircuit/, docs/virtual-circuit.md): npm run test:virtual-circuit.
// Pure: no database, browser or GPU. Road Atlanta's Track Data outline is in scripts/fixtures/road-atlanta-outline.json
// (Track Data is shared, non-personal data); the rest uses made-up circuits whose answers are known exactly.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CylinderGeometry, Group, Matrix4, Mesh } from 'three';
import { fitWheelFaces } from '../src/lib/virtualCircuit/wheelFaces.ts';
import { spokeBlur, steerAngle, wheelRoll, wheelTravel } from '../src/lib/virtualCircuit/wheelMotion.ts';
import { toLocal } from '../src/lib/liveMap3d.ts';
import { directVision, FIXED_EVERY_LAPS } from '../src/lib/virtualCircuit/visionDirector.ts';
import { InstantReplay } from '../src/lib/virtualCircuit/instantReplay.ts';
import { replayCraneShot } from '../src/lib/virtualCircuit/cameras.ts';
import { ROAD_VENUE_REFERENCES } from '../src/lib/virtualCircuit/roadCourseLandscapes.ts';
import { roadVenueId } from '../src/lib/virtualCircuit/roadVenue.ts';
import { decodeLandscape, landscapes } from '../src/lib/virtualCircuit/landscape.ts';

test('replay can start on the first simulated frame and after two seconds of low-rate live frames', () => {
  const sample = seconds => new Map([['driver', { pct: 0.5 + seconds / 100, speed: 40 }]]);
  const demo = new InstantReplay('demo');
  demo.primeDemo(0, sample);
  demo.start('driver');
  const cars = sample(0);
  demo.frame(0, 0.1, cars, false);
  assert.equal(demo.snapshot(), 'playing');
  assert.ok(Math.abs(cars.get('driver').pct - 0.4205) < 1e-6);
  const live = new InstantReplay('live');
  for (const time of [0, 0.5, 1, 1.5, 2]) live.frame(time, 0.1, sample(time), true);
  assert.equal(live.snapshot(), 'ready');
});

test('instant replay interpolates across the line, records independently and returns to current positions', () => {
  const replay = new InstantReplay('demo');
  const frame = pct => new Map([['car', { pct, speed: 45 }]]);
  replay.start('car');
  assert.equal(replay.snapshot(), 'buffering');
  for (let index = 0; index <= 80; index++) replay.frame(index / 10, 0.1, frame(index ? 0.001 : 0.999), true);
  replay.start('car');
  const cars = frame(0.6);
  replay.frame(8.1, 0.1, cars, true);
  assert.ok(cars.get('car').pct < 1e-6);
  assert.equal(replay.snapshot(), 'playing');
  for (let index = 82; index <= 245; index++) replay.frame(index / 10, 0.1, frame(0.6), true);
  assert.equal(replay.snapshot(), 'ready');
  replay.start('car');
  replay.frame(24.6, 0.1, cars, true);
  assert.ok(Math.abs(cars.get('car').pct - 0.6) < 1e-6);
  replay.stop();
  replay.frame(28, 0.1, cars, true);
  assert.equal(replay.snapshot(), 'buffering');
});
import { buildTrackLine, distanceAt, pctAtDistance, poseAt, poser, sideSign, sampleIndexAt } from '../src/lib/virtualCircuit/centerline.ts';
import { buildStrip, mergeMeshes, roadHeight, safeOffset, triangleCount } from '../src/lib/virtualCircuit/meshes.ts';
import { buildTerrainField, horizonHeight, trackIndex, UNDER_ROAD } from '../src/lib/virtualCircuit/terrain.ts';
import { findCorners } from '../src/lib/virtualCircuit/autoLayout.ts';
import { planRacingLine } from '../src/lib/virtualCircuit/racingLine.ts';
import { demoField, demoPitStops, demoPositions, PIT_LIMIT, speedProfile, stepLivePositions, wrapDelta } from '../src/lib/virtualCircuit/carMotion.ts';
import { laneWithinRoad, pitCarOffset, pitEdges, rulesPitRoad, suggestedPitRoad, withPitRoad, withinRange } from '../src/lib/virtualCircuit/pitRoad.ts';
import {
  circularMedian, mergeMeasuredPit, measuredPitComplete, pitDefFromMeasured, pitLaneFromFlags, pitRoadFromPositions, withMeasuredPit,
} from '../src/lib/virtualCircuit/measuredPit.ts';
import { battleShot, broadcastFixedCameras, chaseShot, cinematicShot, fixedShot, follow, onboardShot, overviewShot, pitLaneCameras, pitLaneShot, pitShot, toThree, tracksideShot } from '../src/lib/virtualCircuit/cameras.ts';
import { proposeLayout } from '../src/lib/virtualCircuit/builder.ts';
import { buildCircuit, GRAPHICS_QUALITIES } from '../src/lib/virtualCircuit/generate.ts';
import { sunAt } from '../src/lib/virtualCircuit/lighting.ts';
import { fbm, generateSurfaceTexture, SURFACE_TEXTURE_KINDS, tileableNoise } from '../src/lib/virtualCircuit/proceduralTextures.ts';
import { catalogCircuits, circuitById, circuitForTrackKey, installCatalog, VIRTUAL_CIRCUITS } from '../src/lib/virtualCircuit/registry.ts';
import { circuitIdFromKey } from '../src/lib/virtualCircuit/circuitId.ts';
import { coveringLandscape, landscapeBoxFromPoints, landscapeContains, photoHeight } from '../src/lib/virtualCircuit/landscapeBox.ts';
import { autoVenueObjects, bridgeSites } from '../src/lib/virtualCircuit/autoVenue.ts';
import { draftBuiltCircuit } from '../src/lib/virtualCircuit/buildTrack.ts';
import { validateBuild, validateConfig } from '../src/lib/virtualCircuit/validate.ts';
import { ROAD_ATLANTA } from '../src/lib/virtualCircuit/circuits/roadAtlanta.ts';
import { LIME_ROCK_GP } from '../src/lib/virtualCircuit/circuits/limeRockGp.ts';
import { ROAD_COURSE_SPECS } from '../src/lib/virtualCircuit/circuits/roadCourseSpecs.ts';
import { ROAD_COURSES } from '../src/lib/virtualCircuit/circuits/roadCourses.ts';
import { DIRT_TRACKS } from '../src/lib/virtualCircuit/circuits/dirtTracks.ts';
import { OVAL_TRACKS } from '../src/lib/virtualCircuit/circuits/ovalTracks.ts';
import { MONZA_GP } from '../src/lib/virtualCircuit/circuits/monzaGp.ts';
import { WATKINS_GLEN_BOOT } from '../src/lib/virtualCircuit/circuits/watkinsGlenBoot.ts';
import { venueDetails } from '../src/lib/virtualCircuit/venueDetails.ts';
import { studioConfig, checkStudioBuild } from '../src/lib/virtualCircuit/studio.ts';
import { outlineGeometry } from '../src/lib/liveMap3d.ts';
import { CANONICAL_TO_THREE, transformPoint } from '../src/lib/carModels/matrix.ts';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/road-atlanta-outline.json', import.meta.url), 'utf8'));

test('director holds cuts, follows changes of lead and prioritizes valid pins over commentary', () => {
  const leader = { id: 'one', session: 'race', position: 1, pct: 0.5, speed: 45 };
  const second = { ...leader, id: 'two', position: 2, pct: 0.49 };
  const start = directVision([second, leader], null, null, 0, 4000);
  const changed = [{ ...second, position: 1 }, { ...leader, position: 2 }];
  const held = directVision(changed, start, null, 2, 4000);
  assert.equal(held.subject.id, leader.id);
  assert.equal(directVision(changed, held, null, 3, 4000).subject.id, second.id);
  const cue = { ...second, commentary: true };
  assert.equal(directVision([leader, cue], start, null, 1, 4000).subject.id, second.id);
  assert.equal(directVision([leader, cue], start, leader.id, 1, 4000).subject.id, leader.id);
  assert.equal(directVision([{ ...leader, unavailable: true }, cue], start, leader.id, 1, 4000).subject.id, second.id);
  assert.equal(directVision([], start, null, 1, 4000), null);
});

test('director: the four broadcast cameras take a turn at least every couple of laps', () => {
  const length = 4000;
  let previous = null;
  let lastFixed = null;
  let longest = 0;
  let fixedShots = 0;
  // The leader lapping at 50 m/s (80 s a lap) for ten laps, the director asked four times a second
  for (let seconds = 0; seconds < 800; seconds += 0.25) {
    const run = (seconds * 50) / length;
    const leader = { id: 'one', session: 'race', position: 1, lap: Math.floor(run), pct: run % 1, speed: 50 };
    previous = directVision([leader], previous, null, seconds, length);
    if (/^cam[1-4]$/.test(previous.shot)) {
      if (previous.since === seconds) {
        fixedShots += 1;
        // The camera whose quarter the car is in halfway through the shot
        const mid = (run + (4 * 50) / length) % 1;
        assert.equal(previous.shot, `cam${Math.floor(mid * 4) + 1}`);
      }
      lastFixed = run;
    } else if (lastFixed != null) longest = Math.max(longest, run - lastFixed);
  }
  assert.ok(fixedShots >= 4, `${fixedShots} broadcast camera shots`);
  assert.ok(longest <= FIXED_EVERY_LAPS + 0.25, `${longest.toFixed(2)} laps without one`);
});

test('director: the followed driver on pit road gets the pit lane cameras until they leave it', () => {
  const leader = { id: 'one', session: 'race', position: 1, pct: 0.5, speed: 45 };
  const followed = { id: 'two', session: 'race', position: 4, pct: 0.97, speed: 20, commentary: true, onPitRoad: true, unavailable: true };
  const pit = directVision([leader, followed], null, null, 0, 4000);
  assert.equal(pit.shot, 'pit');
  assert.equal(pit.subject.id, 'two');
  assert.equal(pit.reason, 'pit');
  // Held, with its start time kept, while they stay on pit road; even an announcer's cue about another car waits
  const later = directVision([leader, { ...followed, pct: 0.99 }], pit, null, 20, 4000, { id: 1, kind: 'overtake', carId: 'one', rivalId: null });
  assert.equal(later.shot, 'pit');
  assert.equal(later.since, 0);
  // A pinned car on pit road gets them too; a car nobody follows on pit road doesn't
  assert.equal(directVision([leader, { ...followed, commentary: false }], null, 'two', 0, 4000).shot, 'pit');
  assert.notEqual(directVision([leader, { ...followed, commentary: false }], null, null, 0, 4000).shot, 'pit');
  // Back on track: the rotation again
  const out = directVision([leader, { ...followed, onPitRoad: false, unavailable: false, pct: 0.05 }], later, null, 21, 4000);
  assert.equal(out.reason, 'rotation');
  assert.notEqual(out.shot, 'pit');
});

test('director: an announcer cue cuts to its car and shot while it holds', () => {
  const leader = { id: 'one', session: 'race', position: 1, pct: 0.5, speed: 45 };
  const rival = { id: 'two', session: 'race', position: 2, pct: 0.495, speed: 45 };
  const far = { id: 'three', session: 'race', position: 3, pct: 0.1, speed: 45, commentary: true };
  const rotation = directVision([leader, rival, far], null, null, 0, 4000);
  assert.equal(rotation.subject.id, 'three');
  const pass = directVision([leader, rival, far], rotation, null, 1, 4000, { id: 7, kind: 'overtake', carId: 'two', rivalId: 'one' });
  assert.equal(pass.subject.id, 'two');
  assert.equal(pass.shot, 'battle');
  assert.equal(pass.rivalId, 'one');
  assert.equal(pass.cueId, 7);
  assert.equal(directVision([leader, rival, far], pass, null, 3, 4000, { id: 7, kind: 'overtake', carId: 'two', rivalId: 'one' }).since, 1);
  assert.equal(directVision([leader, rival, far], null, null, 0, 4000, { id: 8, kind: 'incident', carId: 'one', rivalId: null }).shot, 'helicopter');
  assert.equal(directVision([leader, rival, far], null, null, 0, 4000, { id: 9, kind: 'start', carId: null, rivalId: null }).shot, 'blimp');
  // An unknown car: the cue is ignored
  assert.equal(directVision([leader, rival, far], rotation, null, 1, 4000, { id: 10, kind: 'leader', carId: 'gone', rivalId: null }).reason, 'rotation');
  // When the cue ends the rotation starts again rather than holding the cued shot
  assert.equal(directVision([leader, rival, far], pass, null, 12, 4000, null).reason, 'rotation');
});

test('pit lane cameras: on the pit wall, the next one the car comes to, zoomed on it', () => {
  const line = roadAtlanta();
  const pit = ROAD_ATLANTA.pitRoad;
  const cameras = pitLaneCameras(line, pit);
  assert.equal(cameras.length, 3);
  for (const camera of cameras) {
    assert.ok(camera.eye.every(Number.isFinite));
    assert.ok(withinRange(camera.pct, pit.lane));
  }
  const at = (pct, stopped = false) => pitLaneShot(cameras, { pct, position: poseAt(line, pct).position, stopped });
  assert.equal(at(pit.lane.from).label, 'pit:1');
  assert.equal(at((cameras[0].pct + 0.002) % 1).label, 'pit:2');
  assert.equal(at((cameras[2].pct + 0.002) % 1).label, 'pit:3');
  assert.equal(at((cameras[1].pct + 0.001) % 1, true).label, 'pit:2');
  const shot = at(cameras[1].pct - 0.004);
  assert.ok(shot.fov >= 8 && shot.fov <= 50);
  assert.equal(pitLaneShot([], { pct: 0, position: [0, 0, 0], stopped: false }), null);
});

test('director frames a battle across the line but excludes lapped and unrelated cars', () => {
  const leader = { id: 'one', session: 'demo', position: 1, pct: 0.002, lap: 2, speed: 50 };
  const rival = { ...leader, id: 'two', position: 2, pct: 0.998, lap: 1 };
  const start = directVision([leader], null, null, 0, 4000);
  const battle = directVision([leader, rival], start, null, 8, 4000);
  assert.equal(battle.shot, 'battle');
  assert.equal(directVision([leader], battle, null, 9, 4000).shot, 'chase');
  for (const other of [{ ...rival, session: 'other' }, { ...rival, lap: 2 }]) {
    assert.notEqual(directVision([leader, other], start, null, 8, 4000).shot, 'battle');
  }
});

test('venue details follow placed dimensions and scale with graphics quality', () => {
  const { objects } = buildCircuit(ROAD_ATLANTA, fixture, 'high');
  for (const asset of ['pitBuilding', 'garageRow', 'grandstand']) {
    const placed = objects.filter((object) => object.asset === asset);
    assert.ok(placed.length, asset);
    for (const object of placed) {
      assert.deepEqual(venueDetails(object, 'low'), []);
      const medium = venueDetails(object, 'medium');
      const high = venueDetails(object, 'high');
      assert.ok(medium.length > 0 && high.length > medium.length);
      assert.deepEqual(venueDetails(object, 'ultra'), high);
      const [length, depth, height] = object.size;
      for (const { at, size } of high) {
        assert.ok(size.every((value) => Number.isFinite(value) && value > 0));
        assert.ok(Math.abs(at[0]) + size[0] / 2 <= length / 2 + 1);
        assert.ok(Math.abs(at[1]) + size[1] / 2 <= depth / 2 + 1);
        assert.ok(at[2] - size[2] / 2 >= -0.01 && at[2] + size[2] / 2 <= height + 1);
      }
    }
  }
});
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message ?? ''} ${a} vs ${b} (±${tolerance})`);

test('wheels roll by signed distance across the seam and freeze for pauses and jumps', () => {
  near(wheelTravel(3999.8, 0.3, 4000, 1 / 60), 0.5, 1e-9);
  near(wheelTravel(0.3, 3999.8, 4000, 1 / 60), -0.5, 1e-9);
  assert.equal(wheelTravel(40, 40, 4000, 0.05), 0);
  assert.equal(wheelTravel(80, 1700, 4000, 0.05), 0);
  near(wheelRoll(2 * Math.PI * 0.34, 0.34, 0.83, 0, 0), 2 * Math.PI, 1e-10);
  assert.equal(spokeBlur(0), 0);
  assert.equal(spokeBlur(-2), 1);
});

test('inside front wheel steers further but covers less ground', () => {
  const inner = steerAngle(0.05, 2.7, 0.83);
  const outer = steerAngle(0.05, 2.7, -0.83);
  assert.ok(inner > outer && outer > 0);
  near(steerAngle(-0.05, 2.7, -0.83), -inner, 1e-9);
  assert.ok(wheelRoll(1, 0.34, 0.83, 0.05, inner) < wheelRoll(1, 0.34, -0.83, 0.05, outer));
});

test('wheel faces require verified anchors and circular support in normalized geometry', () => {
  const scene = new Group();
  const anchors = {};
  for (const corner of ['LF', 'RF', 'LR', 'RR']) {
    const axle = corner.endsWith('F') ? 1.35 : -1.35;
    const lateral = corner.startsWith('L') ? 0.83 : -0.83;
    anchors[corner] = { x: axle, y: lateral, z: 0.34, verified: true };
    const mesh = new Mesh(new CylinderGeometry(0.25, 0.25, 0.31, 48));
    mesh.position.set(axle - 1, lateral, 0.34);
    mesh.updateMatrix();
    scene.add(mesh);
  }
  const matrix = new Matrix4().makeTranslation(1, 0, 0);
  const faces = fitWheelFaces(scene, matrix, anchors);
  assert.equal(faces.length, 4);
  near(faces[0].face, 0.158, 1e-6);
  assert.deepEqual(fitWheelFaces(scene, new Matrix4(), anchors), []);
  anchors.LF.verified = false;
  assert.deepEqual(fitWheelFaces(scene, matrix, anchors), []);
});

test('Studio rejects unsafe edits and preserves the registered layout and sources', () => {
  const draft = (patch) => studioConfig(ROAD_ATLANTA, { ...ROAD_ATLANTA, ...patch });
  assert.equal(draft({ width: 150 }), null);
  assert.equal(draft({ objects: [{ ...ROAD_ATLANTA.objects[0], asset: 'unknown' }] }), null);
  assert.equal(draft({ banking: [{ pct: 0, degrees: 1 }, { pct: 1, degrees: 3 }] }), null);
  assert.equal(draft({ extraCurbs: [{ from: 0, to: 1, side: 'left', width: 1, height: 0.1, provenance: 'provisional' }] }), null);
  const config = draft({ trackKeys: ['other'], id: 'other', status: 'published', sources: [] });
  assert.equal(config.status, 'draft');
  assert.equal(config.id, ROAD_ATLANTA.id);
  assert.deepEqual(config.trackKeys, ROAD_ATLANTA.trackKeys);
  assert.equal(config.sources.at(-1).provenance, 'provisional');
  const dual = { ...ROAD_ATLANTA, secondaryPitRoad: { ...ROAD_ATLANTA.pitRoad, from: 0.4, to: 0.55, lane: { from: 0.42, to: 0.53 } } };
  const withoutBack = { ...dual };
  delete withoutBack.secondaryPitRoad;
  assert.equal(studioConfig(dual, withoutBack).secondaryPitRoad, undefined, 'a save without a backstretch pit does not copy it from the built-in layout');
});

test('Studio moves the road and car together through the seam and clears banked terrain at every quality', () => {
  const config = studioConfig(ROAD_ATLANTA, { ...ROAD_ATLANTA, adjustments: [{ pct: 0, east: 2, north: -1, up: 3 }], banking: [{ pct: 0, degrees: 5 }] });
  const before = buildCircuit(ROAD_ATLANTA, fixture, 'medium');
  const after = buildCircuit(config, fixture, 'medium');
  const start = poseAt(before.line, 0).position;
  const moved = poseAt(after.line, 1).position;
  [2, -1, 3].forEach((delta, index) => near(moved[index] - start[index], delta, 1e-6));
  assert.deepEqual(poseAt(after.line, 0.5).position, poseAt(before.line, 0.5).position);
  assert.equal(checkStudioBuild(config, fixture), null);
});

// A circle of radius r m round (34, -83), 500 points, anticlockwise from the east unless clockwise; heights a slow
// sine of amplitude `hill` m
function circle({ r = 300, clockwise = false, hill = 0, n = 500 } = {}) {
  const [lat0, lon0] = [34, -83];
  const points = [];
  const alts = [];
  for (let i = 0; i < n; i++) {
    const a = ((clockwise ? -1 : 1) * 2 * Math.PI * i) / n;
    const east = r * Math.cos(a);
    const north = r * Math.sin(a);
    points.push([lat0 + north / 110_540, lon0 + east / (111_320 * Math.cos((lat0 * Math.PI) / 180))]);
    alts.push(250 + hill * Math.sin((2 * Math.PI * i) / n));
  }
  return { points, alts };
}

const roadAtlanta = () => buildTrackLine(fixture.points, fixture.alts, { width: ROAD_ATLANTA.width, smoothing: ROAD_ATLANTA.smoothing, spacing: 2.5 });

test('coordinate transform: the same local frame as the Live Racing 3D map, and three.js y-up', () => {
  const [east, north] = toLocal([34, -83], [34 + 100 / 110_540, -83]);
  near(east, 0, 1e-9);
  near(north, 100, 1e-9);
  // ENU (east, north, up) to three.js (x, y up, z towards the viewer): the car models' matrix, the same mapping
  assert.deepEqual(toThree([1, 2, 3]), [1, 3, -2]);
  const p = transformPoint(CANONICAL_TO_THREE, [1, 2, 3]);
  [1, 3, -2].forEach((v, i) => near(p[i], v, 1e-12));
});

test('track line: a closed loop of the right length, direction and sampling', () => {
  const { points, alts } = circle({ r: 300 });
  const line = buildTrackLine(points, alts, { width: 12, spacing: 2 });
  assert.ok(line);
  near(line.length, 2 * Math.PI * 300, 2 * Math.PI * 300 * 0.002, 'circumference');
  assert.equal(line.clockwise, false);
  const cw = buildTrackLine(circle({ clockwise: true }).points, null, { width: 12 });
  assert.equal(cw.clockwise, true);
  // Closed: the last sample leads back to the first at the same spacing as the others
  const s = line.samples;
  const step = line.length / s.length;
  const gap = Math.hypot(s[0].position[0] - s.at(-1).position[0], s[0].position[1] - s.at(-1).position[1]);
  near(gap, step, step * 0.1, 'closing gap');
  // Curvature of a circle is 1/r
  near(Math.abs(s[100].curvature), 1 / 300, 0.0002, 'curvature');
  // Inside is the left of travel when anticlockwise, right when clockwise
  assert.equal(sideSign(line, 'inside'), 1);
  assert.equal(sideSign(cw, 'inside'), -1);
});

test('track line: a start/finish lateral mismatch is closed so the 3D road meets', () => {
  const { points, alts } = circle({ r: 300 });
  const origin = [34, -83];
  const local = points.map((p) => toLocal(origin, p));
  const n = local.length;
  const dx = local[n - 1][0] - local[n - 2][0];
  const dy = local[n - 1][1] - local[n - 2][1];
  const h = Math.hypot(dx, dy) || 1;
  const nx = -dy / h;
  const ny = dx / h;
  const suffix = new Array(n).fill(0);
  for (let i = n - 2; i >= 0; i--) suffix[i] = suffix[i + 1] + Math.hypot(local[i + 1][0] - local[i][0], local[i + 1][1] - local[i][1]);
  const W = 80;
  const latlon = local.map((p, i) => {
    const d = suffix[i];
    const w = d >= W ? 0 : 0.5 * (1 + Math.cos((Math.PI * d) / W));
    const east = p[0] + nx * 10 * w;
    const north = p[1] + ny * 10 * w;
    return [origin[0] + north / 110_540, origin[1] + east / (111_320 * Math.cos((origin[0] * Math.PI) / 180))];
  });
  const closed = buildTrackLine(latlon, alts, { width: 12, spacing: 2, smoothing: 0 });
  assert.ok(closed);
  const samples = closed.samples;
  const closedStep = closed.length / samples.length;
  const closedGap = Math.hypot(samples[0].position[0] - samples.at(-1).position[0], samples[0].position[1] - samples.at(-1).position[1]);
  near(closedGap, closedStep, closedStep * 0.15, 'closed 3D seam');
});

test('track line: invalid or missing outlines give null, never a partial circuit', () => {
  assert.equal(buildTrackLine([], null, { width: 12 }), null);
  assert.equal(buildTrackLine([[34, -83], [34, -83]], null, { width: 12 }), null);
  const bad = circle().points.map((p, i) => (i === 7 ? [Number.NaN, p[1]] : p));
  assert.equal(buildTrackLine(bad, null, { width: 12 }), null);
  // Too small to be a circuit (under 100 m round)
  assert.equal(buildTrackLine(circle({ r: 10 }).points, null, { width: 12 }), null);
});

test('distance and lap position map onto each other both ways, round the line too', () => {
  const line = roadAtlanta();
  for (const pct of [0, 0.001, 0.25, 0.5, 0.731, 0.999]) near(pctAtDistance(line, distanceAt(line, pct)), pct, 1e-4, `pct ${pct}`);
  near(distanceAt(line, 0), 0, 1e-9);
  near(pctAtDistance(line, line.length + 10), pctAtDistance(line, 10), 1e-6, 'wraps');
  near(pctAtDistance(line, -10), pctAtDistance(line, line.length - 10), 1e-6, 'negative wraps');
  assert.equal(sampleIndexAt(line, 1), 0);
});

test('elevation: heights follow the outline altitudes, interpolated smoothly between points', () => {
  const hill = 20;
  const line = buildTrackLine(circle({ hill }).points, circle({ hill }).alts, { width: 12 });
  assert.equal(line.hasAltitudes, true);
  near(line.baseAltitude, 250 - hill, 0.5, 'base altitude');
  // Heights above the lowest point: the sine's top at a quarter lap is 2 × hill above its bottom at three quarters
  near(poseAt(line, 0.25).position[2], 2 * hill, 0.6, 'top');
  near(poseAt(line, 0.75).position[2], 0, 0.6, 'bottom');
  // Between two outline points, halfway between their heights
  const a = poseAt(line, 100 / 500).position[2];
  const b = poseAt(line, 101 / 500).position[2];
  const mid = poseAt(line, 100.5 / 500).position[2];
  near(mid, (a + b) / 2, 0.01, 'midpoint');
  // Pitched up the slope at the start, down after the top
  assert.ok(poseAt(line, 0.05).pitch > 0);
  assert.ok(poseAt(line, 0.45).pitch < 0);
  // No altitudes: flat, and said so
  const flat = buildTrackLine(circle().points, null, { width: 12 });
  assert.equal(flat.hasAltitudes, false);
  assert.ok(flat.samples.every((s) => s.position[2] === 0));
});

test('car pose: along the road, heading the way it drives, left of it to the left', () => {
  const line = buildTrackLine(circle().points, null, { width: 12 });
  const pose = poser(line);
  // Anticlockwise from the east: at the start the car is east of the middle heading north
  const p = pose(0);
  near(p.position[0], 300, 1, 'east');
  near(p.heading, Math.PI / 2, 0.01, 'heading north');
  near(p.left[0], -1, 1e-6, 'left points to the middle');
  // A quarter lap on: north of the middle heading west
  near(pose(0.25).heading, Math.PI, 0.01);
  // The car frame (+x forward, +y left) turned by the heading lines up with the tangent
  const [fx, fy] = [Math.cos(p.heading), Math.sin(p.heading)];
  near(fx, p.tangent[0], 1e-9);
  near(fy, p.tangent[1], 1e-9);
  // Wraps
  near(pose(1.25).heading, pose(0.25).heading, 1e-9);
});

test('meshes: a closed road strip with no folds, facing up, the right width', () => {
  const line = roadAtlanta();
  const road = buildStrip(line, { columns: (s) => [-s.width / 2, s.width / 2], repeatAlong: 10, repeatAcross: 12 });
  const n = line.samples.length;
  assert.equal(triangleCount(road), n * 2, 'two triangles per sample, closed round');
  assert.ok(road.positions.every(Number.isFinite));
  let down = 0;
  for (let i = 0; i < road.indices.length; i += 3) {
    const [a, b, c] = [road.indices[i], road.indices[i + 1], road.indices[i + 2]].map((k) => [road.positions[k * 3], road.positions[k * 3 + 1]]);
    // Anticlockwise seen from above (positive area) means the face points up: a fold would flip one
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (area <= 0) down++;
  }
  assert.equal(down, 0, 'triangles facing down (folds)');
  for (let k = 0; k < road.normals.length; k += 3) assert.ok(road.normals[k + 2] > 0.5, 'normals point up');
  // Width across each pair of vertices
  const w = Math.hypot(road.positions[0] - road.positions[3], road.positions[1] - road.positions[4]);
  near(w, ROAD_ATLANTA.width, 0.5, 'width');
  // An offset on a corner's inside is limited, so a strip never crosses itself
  assert.equal(safeOffset(1 / 10, 50), 9);
  assert.equal(safeOffset(1 / 10, -50), -50);
  assert.equal(safeOffset(0, 50), 50);
  const merged = mergeMeshes([road, road]);
  assert.equal(triangleCount(merged), 2 * triangleCount(road));
  assert.ok(merged.indices.every((i) => i < merged.positions.length / 3));
  assert.equal(roadHeight(0, 0, line.samples[0], 5), line.samples[0].position[2]);
});

test('terrain: never above the road, under it by a little, and heightAt matches the mesh', () => {
  const line = roadAtlanta();
  const field = buildTerrainField(line, ROAD_ATLANTA.terrain, 9, trackIndex(line), 1);
  for (let k = 0; k < line.samples.length; k += 7) {
    const s = line.samples[k];
    const h = field.heightAt(s.position[0], s.position[1]);
    assert.ok(h <= s.position[2] + 1e-6, `land over the road at sample ${k}: ${h} > ${s.position[2]}`);
    assert.ok(h >= s.position[2] - 3, `land far under the road at sample ${k}`);
  }
  // At a grid node heightAt is exactly the node's height
  const [i, j] = [10, 12];
  near(field.heightAt(field.minX + i * field.cell, field.minY + j * field.cell), field.heights[j * field.cols + i], 1e-6);
  assert.ok(UNDER_ROAD > 0);
  assert.ok(field.heights.every(Number.isFinite));
});

const limeRockFixture = JSON.parse(readFileSync(new URL('./fixtures/lime-rock-gp-outline.json', import.meta.url), 'utf8'));
const watkinsGlenFixture = JSON.parse(readFileSync(new URL('./fixtures/watkins-glen-boot-outline.json', import.meta.url), 'utf8'));
const monzaFixture = JSON.parse(readFileSync(new URL('./fixtures/monza-gp-outline.json', import.meta.url), 'utf8'));
const bakedLandscape = (path, id) => {
  const data = readFileSync(new URL(`../public/assets/circuits/${path}/ground.bin`, import.meta.url));
  return { id, buffer: data.buffer.slice(data.byteOffset, data.byteOffset + data.length) };
};

test('venue references provide terrain without registering substitute layouts', () => {
  for (const [id, source] of ROAD_VENUE_REFERENCES) {
    const path = source.base.replace('/assets/circuits/', '');
    assert.ok(decodeLandscape(id, bakedLandscape(path, id).buffer), id);
    assert.equal(circuitById(id), null);
  }
  assert.equal(roadVenueId('california competition'), 'auto-club');
  assert.equal(roadVenueId('oran north'), 'oran-gp');
  assert.equal(circuitForTrackKey('oran north'), null);
  assert.equal(roadVenueId('unknown venue'), null);
});

test('aerial road drafts keep layout-specific pits and landmarks', () => {
  for (const spec of ROAD_COURSE_SPECS) {
    const config = circuitForTrackKey(spec.key);
    assert.equal(config.status, 'draft');
    assert.ok(config.objects.length >= 4, spec.id);
    assert.equal(Boolean(config.pitRoad), !['roadamerica-2026-west', 'winton-club'].includes(spec.id), spec.id);
  }
});

// Raw surface models include canopies, buildings and overpasses. Bound the observed peaks
// separately from the typical error and always check the rendered road clearance below.
const surfacePeakMeters = new Map(Object.entries({
  adelaide: 9, 'barcelona-historic': 8, 'brandshatch-grandprix': 15, 'cadwell-full': 23,
  'chicago-2023': 8, 'cota-gp': 11, 'lemans-full': 16, montreal: 10, mosport: 11,
  'nurburgring-nordschleife': 16, 'nurburgring-nordschleifetourist': 16, 'okayama-full': 8,
  'spa-2024-bike': 14, 'suzuka-grandprix': 11, 'twinring-fullrc': 9, 'zolder-gp': 11,
  // Ovals: Monza's banked curves stand on raised embankments above the bare-earth model, and Rockingham's 25° banking
  // puts the outer edge well above the driven line
  'oval-monza-oval': 10, 'oval-monza-ovalleft': 10, 'oval-rockingham-oval': 10, 'oval-rockingham-2025-oval': 10,
}));
const expansion = new Set(ROAD_COURSE_SPECS.map(spec => spec.id));

// CI splits the per-circuit checks, which take most of this file's time, across its test jobs:
// VIRTUAL_CIRCUIT_SHARD=<index>/<total> (from 1) runs every total-th circuit; unset runs them all
const [shardIndex, shardTotal] = (process.env.VIRTUAL_CIRCUIT_SHARD ?? '1/1').split('/').map(Number);
assert.ok(shardTotal >= 1 && shardIndex >= 1 && shardIndex <= shardTotal, 'VIRTUAL_CIRCUIT_SHARD is <index>/<total>');
const inShard = (_, index) => index % shardTotal === shardIndex - 1;

for (const [config, outline, path, graded, kindsKnown] of [
  [ROAD_ATLANTA, fixture, 'road-atlanta/v2', false, false],
  [LIME_ROCK_GP, limeRockFixture, 'lime-rock/v1', true, true],
  [WATKINS_GLEN_BOOT, watkinsGlenFixture, 'watkins-glen/v1', true, true],
  // Summer (leaf-on) imagery: every tree green, so the kinds stay a mix
  [MONZA_GP, monzaFixture, 'monza/v1', false, false],
  ...ROAD_COURSES.map(config => {
    const outline = JSON.parse(readFileSync(new URL(`./fixtures/${config.id}-outline.json`, import.meta.url), 'utf8'));
    assert.equal(circuitForTrackKey(outline.trackKey), config);
    assert.equal(outline.alts.length, outline.points.length);
    const source = landscapes.get(config.id);
    return [config, outline, source.base.replace('/assets/circuits/', ''), source.graded === 'summer', expansion.has(config.id) ? null : source.graded === 'summer'];
  }),
  ...[...DIRT_TRACKS, ...OVAL_TRACKS].map(config => {
    const outline = JSON.parse(readFileSync(new URL(`./fixtures/${config.id}-outline.json`, import.meta.url), 'utf8'));
    assert.equal(circuitForTrackKey(outline.trackKey), config);
    assert.equal(outline.alts.length, outline.points.length);
    const graded = landscapes.get(config.id).graded === 'summer';
    return [config, outline, landscapes.get(config.id).base.replace('/assets/circuits/', ''), graded, null];
  }),
].filter(inShard)) {
  test(`${config.name}: Track Studio accepts the registered layout`, () => {
    const draft = studioConfig(config, config);
    assert.ok(draft);
    assert.equal(checkStudioBuild(draft, outline), null);
  });

  test(`${config.name}: baked DEM stays aligned and below the road at every quality`, () => {
    const { buffer } = bakedLandscape(path, config.id);
    const landscape = decodeLandscape(config.id, buffer);
    assert.ok(landscape);
    assert.equal(landscape.graded, graded);
    // Evergreens are told from hardwoods only in leaf-off imagery
    // Dirt tracks: whether both kinds of tree were seen depends on the photograph (null: not asserted)
    if (kindsKnown !== null) assert.equal(landscape.kindsKnown, kindsKnown);
    assert.equal(decodeLandscape('unknown', buffer), null);
    assert.equal(decodeLandscape(config.id, buffer.slice(2)), null);
    const wrongMagic = buffer.slice(0);
    new Uint8Array(wrongMagic)[0] = 0;
    assert.equal(decodeLandscape(config.id, wrongMagic), null);
    for (const quality of GRAPHICS_QUALITIES) {
      const build = buildCircuit(config, { ...outline, landscape }, quality);
      const { terrain, line, trees } = build;
      if (expansion.has(config.id)) {
        const placed = new Set(build.objects.map(object => object.id));
        for (const object of config.objects) assert.ok(placed.has(object.id), `${config.id} ${quality} ${object.id}`);
      }
      assert.ok(terrain.landscape);
      assert.ok(terrain.heights.every(Number.isFinite));
      assert.ok(trees.every(tree => terrain.landscape.wooded(...tree.position)));
      // St Petersburg runs along an airport and a marina, with little woodland on either end; dirt tracks are often
      // fairgrounds and stadiums with few trees, so only the trees' placement is checked there.
      if (DIRT_TRACKS.includes(config) || OVAL_TRACKS.includes(config) || expansion.has(config.id)) {
        if (landscape.kindsKnown) assert.ok(trees.every(tree => (tree.kind === 'pine') === terrain.landscape.evergreen(...tree.position)));
      } else if (config.id === 'st-petersburg-gp') {
        assert.ok(trees.length > 0);
        assert.ok(trees.length < 250);
      } else {
        assert.ok(trees.some(tree => tree.position[1] > line.bounds.maxY));
        assert.ok(trees.some(tree => tree.position[1] < line.bounds.minY));
      }
      if (kindsKnown) {
        assert.ok(trees.every(tree => (tree.kind === 'pine') === terrain.landscape.evergreen(...tree.position)));
        assert.ok(trees.every(tree => tree.hue > 0.1 && tree.hue < 0.4));
      }
      const errors = [];
      for (const sample of line.samples) {
        const [east, north, road] = sample.position;
        assert.ok(terrain.heightAt(east, north) <= road + 1e-5);
        // At Monza the old oval crosses above the GP road. Bound the raw height discrepancy
        // only in that cutting, while still checking the rendered ground at every sample.
        const cutting = config === MONZA_GP && sample.pct >= 0.605 && sample.pct <= 0.636;
        // GLO-30 measures the canopy too. At Spa, trees border the road at Kemmel and Blanchimont.
        const wooded = config.id === 'spa-gp-pits' &&
          ((sample.pct >= 0.215 && sample.pct <= 0.235) || (sample.pct >= 0.89 && sample.pct <= 0.95));
        // At Barcelona the rallycross joker runs beside the main grandstand, which GLO-30 measures as ground.
        const stands = config.id === 'barcelona-rallycross' && sample.pct >= 0.01 && sample.pct <= 0.1;
        const tolerance = cutting ? 12 : wooded || stands ? 14 : surfacePeakMeters.get(config.id) ?? 7;
        errors.push(Math.abs(terrain.landscape.heightAt(east, north) - road));
        assert.ok(errors.at(-1) < tolerance, `${config.id} ${quality}: DEM ${terrain.landscape.heightAt(east, north).toFixed(1)} vs road ${road.toFixed(1)} at ${sample.pct.toFixed(3)}`);
      }
      if (surfacePeakMeters.has(config.id)) {
        errors.sort((a, b) => a - b);
        assert.ok(errors[Math.floor(errors.length / 2)] < 3, config.id);
      }
    }
  });
}

test('auto layout: Road Atlanta has twelve corners, each on a consistent side', () => {
  const line = roadAtlanta();
  const corners = findCorners(line);
  assert.equal(corners.length, 12);
  for (const c of corners) {
    assert.ok(c.minRadius < 160 && c.lengthMeters >= 18);
    assert.ok(c.sign === 1 || c.sign === -1);
  }
});

test('paved ovals have one smooth outside-inside-outside arc at each end', () => {
  for (const config of OVAL_TRACKS.filter(c => !c.id.includes('figure'))) {
    const outline = JSON.parse(readFileSync(new URL(`./fixtures/${config.id}-outline.json`, import.meta.url), 'utf8'));
    const { line, racingLine } = buildCircuit(config, outline, GRAPHICS_QUALITIES[0]);
    const inside = line.clockwise ? -1 : 1;
    const offsets = line.samples.map(({ position, left, width }, i) => {
      const [x, y] = racingLine.samples[i].position;
      return inside * ((x - position[0]) * left[0] + (y - position[1]) * left[1]) / width;
    });
    let crossings = 0;
    let travel = 0;
    let side = 0;
    const start = offsets.findIndex(x => x < -1 / 6);
    assert.ok(start >= 0, config.id);
    for (let i = start; i <= start + offsets.length; i++) {
      const x = offsets[i % offsets.length];
      if (Math.abs(x) >= 1 / 6 && Math.sign(x) !== side) {
        if (side) crossings++;
        side = Math.sign(x);
      }
      if (i > start) travel += Math.abs(x - offsets[(i - 1) % offsets.length]);
    }
    assert.equal(crossings, 4, config.id);
    assert.ok(travel <= 4 * (2 / 3) + 0.001, config.id);
  }
});

test('racing line approaches wide, clips both left and right apexes, and unwinds outside', () => {
  const line = roadAtlanta();
  const { offsets, path } = planRacingLine(line);
  const corners = findCorners(line);
  for (const turn of corners) {
    const apex = turn.from + turn.lengthMeters / (2 * line.length);
    const relative = meters => turn.sign * offsets[sampleIndexAt(line, apex + meters / line.length)];
    assert.ok(relative(0) > 2, `inside apex ${apex}`);
    assert.ok(relative(-75) < -1, `outside entry ${apex}`);
    assert.ok(relative(75) < -1, `outside exit ${apex}`);
  }
  const first = poser(path)(0);
  const last = poser(path)(1 - 1e-7);
  assert.ok(Math.hypot(...first.position.map((value, index) => value - last.position[index])) < 0.001);
  near(first.tangent[0], last.tangent[0], 1e-4);
  assert.ok(speedProfile(path).lapTime > 60 && speedProfile(path).lapTime < 110);
});

test('racing line adapts to changing width, banking and wide-radius layouts without manual hints', () => {
  const { points } = circle({ r: 600 });
  const oval = points.map(([lat, lon]) => [points[0][0] + (lat - points[0][0]) * 0.65, lon]);
  const road = buildTrackLine(oval, null, { width: [{ pct: 0, width: 5 }, { pct: 0.2, width: 14 }], banking: [{ pct: 0, degrees: 8 }] });
  const { path, offsets } = planRacingLine(road);
  assert.ok(Math.max(...offsets) > 2 && Math.min(...offsets) < -2);
  road.samples.forEach((sample, index) => {
    assert.ok(Math.abs(offsets[index]) <= sample.width / 2 - 1.8 + 1e-6);
    near(path.samples[index].position[2], sample.position[2] + offsets[index] * Math.tan(sample.bank), 1e-8);
    near(path.samples[index].pct, sample.pct, 1e-10);
  });
  const round = buildTrackLine(points, null, { width: 10 });
  assert.equal(planRacingLine(round).path, round);
});

test('live corrections preserve forward motion and agree across frame rates through the lap seam', () => {
  const results = [30, 60, 120].map(fps => {
    const positions = new Map();
    const velocities = new Map();
    const car = { id: 'driver', pct: 0.995, speed: 40, moving: true, sampledAt: 0 };
    stepLivePositions(positions, [car], 0, 0, 4000, velocities);
    for (let frame = 1; frame <= 2 * fps; frame++) {
      const previous = positions.get(car.id);
      if (frame === fps + 1) Object.assign(car, { pct: 0.003, sampledAt: 1000 });
      stepLivePositions(positions, [car], frame * 1000 / fps, 1 / fps, 4000, velocities);
      const speed = wrapDelta(previous, positions.get(car.id)) * fps * 4000;
      assert.ok(speed > 24 && speed < 41, `correction speed: ${speed}`);
    }
    return positions.get(car.id);
  });
  near(Math.max(...results), Math.min(...results), 1e-9);
});

test('live positions: moved on at the last pace, eased to updates, snapped after a jump, dropped when gone', () => {
  const positions = new Map();
  const lap = 4000;
  const car = { id: 'a', pct: 0.5, speed: 40, sampledAt: 0, moving: true };
  stepLivePositions(positions, [car], 0, 0.016, lap);
  assert.equal(positions.get('a'), 0.5);
  // A second later with no new update: predicted 40 m on
  stepLivePositions(positions, [car], 1000, 1, lap);
  near(positions.get('a'), 0.5 + 40 / lap, 1e-9, 'predicted');
  // Never more than 2 s ahead of the last update
  stepLivePositions(positions, [car], 60_000, 1, lap);
  near(positions.get('a'), 0.5 + (2 * 40) / lap, 1e-9, 'capped');
  // A small correction is eased, not jumped
  const p0 = positions.get('a');
  stepLivePositions(positions, [{ ...car, pct: p0 + 0.002, sampledAt: 60_000 }], 60_000, 0.016, lap);
  const p1 = positions.get('a');
  assert.ok(p1 > p0 && p1 < p0 + 0.002);
  // A big one (a tow, a reset) snaps
  stepLivePositions(positions, [{ ...car, pct: 0.1, sampledAt: 60_000 }], 60_000, 0.016, lap);
  near(positions.get('a'), 0.1, 1e-12, 'snapped');
  // Across the line the short way round
  near(wrapDelta(0.99, 0.01), 0.02, 1e-12);
  near(wrapDelta(0.01, 0.99), -0.02, 1e-12);
  // Off track or gone: removed
  stepLivePositions(positions, [{ ...car, pct: null }], 60_000, 0.016, lap);
  assert.equal(positions.has('a'), false);
  // The rate round the lap wins over speed when given
  stepLivePositions(positions, [{ id: 'b', pct: 0, speed: 0, rate: 0.01, sampledAt: 0, moving: true }], 1000, 1, lap);
  near(positions.get('b'), 0.01, 1e-12);
});

test('demo: a believable GT3 lap of Road Atlanta, cars a pure function of time', () => {
  const line = roadAtlanta();
  const profile = speedProfile(line);
  assert.ok(profile.lapTime > 75 && profile.lapTime < 95, `lap ${profile.lapTime}`);
  const speeds = [...profile.speeds];
  assert.ok(Math.max(...speeds) <= 74.0001 && Math.min(...speeds) > 15);
  // Times only go forward
  for (let k = 1; k < profile.times.length; k++) assert.ok(profile.times[k] > profile.times[k - 1]);
  const field = demoField(12);
  assert.equal(field.length, 12);
  assert.ok(field.every((c) => /^Sim \d\d$/.test(c.name)), 'never real drivers');
  assert.equal(new Set(field.map((c) => c.id)).size, 12);
  const a = demoPositions(profile, field, 123.4);
  const b = demoPositions(profile, field, 123.4);
  assert.deepEqual(a, b, 'deterministic');
  for (const p of a) assert.ok(p.pct >= 0 && p.pct < 1);
  // A lap later the leader car (pace 1 would be exactly a lap) has moved on about a lap
  const one = [{ ...field[0], pace: 1, start: 0 }];
  near(demoPositions(profile, one, 10).find(() => true).pct, demoPositions(profile, one, 10 + profile.lapTime)[0].pct, 1e-6);
});

test('straight oval pit roads follow the entry-exit chord through start/finish regardless of gap', () => {
  for (const id of ['oval-california-oval', 'oval-daytona-oval']) {
    const base = OVAL_TRACKS.find(c => c.id === id);
    const pit = { ...base.pitRoad, straight: true };
    const config = studioConfig(base, { ...base, pitRoad: pit });
    assert.equal(config.pitRoad.straight, true);
    const outline = JSON.parse(readFileSync(new URL(`./fixtures/${id}-outline.json`, import.meta.url)));
    const { line, meshes } = buildCircuit(config, outline, 'low');
    const sign = sideSign(line, pit.side);
    const center = pct => {
      const pose = poseAt(line, pct);
      const edges = pitEdges(line, pit, pct, pose.width);
      assert.deepEqual(edges, pitEdges(line, { ...pit, offset: 2 }, pct, pose.width));
      const offset = sign * (edges[0] + edges[1]) / 2;
      return pose.position.slice(0, 2).map((v, i) => v + offset * pose.left[i]);
    };
    const [x, y] = center(pit.from);
    const [endX, endY] = center(pit.to);
    // The surface is the chord alone, carried on a little past each end into the track: nothing is paved between the
    // chord and the track
    const vertices = meshes.pitRoad.positions;
    const trackDistance = (vx, vy) => Math.min(...line.samples.map(t => Math.hypot(vx - t.position[0], vy - t.position[1]) - t.width / 2));
    const fromChord = (vx, vy) => Math.abs(((vx - x) * (endY - y) - (vy - y) * (endX - x)) / Math.hypot(endX - x, endY - y));
    const rows = vertices.length / 9;
    for (let r = 0; r < rows; r++) {
      for (const c of [0, 6]) near(fromChord(vertices[r * 9 + c], vertices[r * 9 + c + 1]), pit.width / 2, 0.05);
    }
    for (const r of [0, rows - 1]) {
      const inner = Math.min(trackDistance(vertices[r * 9], vertices[r * 9 + 1]), trackDistance(vertices[r * 9 + 6], vertices[r * 9 + 7]));
      assert.ok(inner < 0, 'past each end the pit road runs into the track');
    }
    for (let i = 1; i < 20; i++) {
      const pct = (pit.from + ((pit.to - pit.from + 1) % 1) * i / 20) % 1;
      const [cx, cy] = center(pct);
      near(((cx - x) * (endY - y) - (cy - y) * (endX - x)) / Math.hypot(endX - x, endY - y), 0, 0.001);
    }
  }
});

test('pit road: the pit lane lies within it, painted and coned, with cars on the right half', () => {
  const pit = ROAD_ATLANTA.pitRoad;
  assert.ok(laneWithinRoad(pit));
  assert.ok(!laneWithinRoad({ ...pit, lane: { from: 0.93, to: 0.045 } }), 'lane starting before pit road');
  assert.ok(!laneWithinRoad({ ...pit, lane: { from: 0.955, to: 0.07 } }), 'lane ending after pit road');
  assert.ok(validateConfig({ ...ROAD_ATLANTA, pitRoad: { ...pit, lane: { from: 0.93, to: 0.045 } } }).some((p) => p.code === 'pitLaneOutsidePitRoad'));
  assert.equal(studioConfig(ROAD_ATLANTA, { ...ROAD_ATLANTA, pitRoad: { ...pit, lane: { from: 0.93, to: 0.045 } } }), null);

  const build = buildCircuit(ROAD_ATLANTA, fixture, 'medium');
  assert.ok(build.meshes.pitRoad && build.meshes.pitMarkings?.colors, 'pit road and its painted markings');
  assert.deepEqual(build.pitCones.map((c) => c.kind), ['laneStart', 'laneEnd']);
  near(build.pitCones[0].pct, pit.lane.from, 1e-9);
  near(build.pitCones[1].pct, pit.lane.to, 1e-9);
  const line = build.line;
  const sign = sideSign(line, pit.side);
  // Each cone just beyond pit road's far edge
  for (const cone of build.pitCones) {
    const pose = poseAt(line, cone.pct);
    const across = (cone.position[0] - pose.position[0]) * pose.left[0] + (cone.position[1] - pose.position[1]) * pose.left[1];
    near(across * sign, pitEdges(line, pit, cone.pct, pose.width)[1] + 0.6, 0.05);
  }
  // Mid pit lane: moving on the track-side half, stopped on the far half; off pit road, nowhere
  const mid = 0;
  const [near0, far0] = pitEdges(line, pit, mid, poseAt(line, mid).width);
  const moving = pitCarOffset(line, pit, mid, false) * sign;
  const stopped = pitCarOffset(line, pit, mid, true) * sign;
  assert.ok(moving > near0 && moving < (near0 + far0) / 2, `moving ${moving}`);
  assert.ok(stopped > (near0 + far0) / 2 && stopped < far0, `stopped ${stopped}`);
  assert.equal(pitCarOffset(line, pit, 0.5, false), null);
  // Stopped outside the pit lane (still on pit road): the track-side half
  near(pitCarOffset(line, pit, 0.948, true), pitCarOffset(line, pit, 0.948, false), 1e-9);
  // Leaving and rejoining the track: from the racing line, not a jump
  assert.ok(Math.abs(pitCarOffset(line, pit, pit.from, false)) < 1e-6);
  assert.ok(Math.abs(pitCarOffset(line, pit, pit.to, false)) < 1e-6);

  // Joined to the track at its entry and exit points: its surface starts under the track, inside its edge, and is
  // below the track's surface there, so the track is drawn over it
  for (const pct of [pit.from, pit.to]) {
    const width = poseAt(line, pct).width;
    const [entryNear, entryFar] = pitEdges(line, pit, pct, width);
    assert.ok(entryNear < width / 2 - 0.5, `pit road starts under the track at ${pct}: ${entryNear}`);
    assert.ok(entryFar >= width / 2, `and reaches the track's edge: ${entryFar}`);
  }
  const positions = build.meshes.pitRoad.positions;
  let underTrack = 0;
  for (let k = 0; k < positions.length; k += 3) {
    const nearest = line.samples.reduce((best, s) => {
      const d = Math.hypot(s.position[0] - positions[k], s.position[1] - positions[k + 1]);
      return d < best.d ? { d, s } : best;
    }, { d: Infinity, s: null });
    if (nearest.d < nearest.s.width / 2 - 0.2) {
      underTrack++;
      const { s } = nearest;
      const offset = (positions[k] - s.position[0]) * s.left[0] + (positions[k + 1] - s.position[1]) * s.left[1];
      assert.ok(positions[k + 2] < s.position[2] + Math.tan(s.bank) * offset - 0.03, 'below the track');
    }
  }
  assert.ok(underTrack > 0, 'pit road overlaps the track where it joins it');

  // An older layout's single pitLane becomes pit road with a lane inside it
  const legacy = { ...ROAD_ATLANTA, pitLane: { from: 0.94, to: 0.06, side: 'inside', offset: 9, width: 12, blend: 140, provenance: 'provisional' } };
  delete legacy.pitRoad;
  const converted = withPitRoad(legacy);
  assert.equal(converted.pitLane, undefined);
  assert.ok(laneWithinRoad(converted.pitRoad));
  assert.equal(validateConfig(converted).length, 0);
});

test('measured pit road from car position and pit lane from OnPitRoad flags', () => {
  const origin = [34.1, -83.8];
  const n = 500;
  const radius = 800;
  const metersToLat = 1 / 110_540;
  const metersToLon = 1 / (111_320 * Math.cos((origin[0] * Math.PI) / 180));
  const outline = Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return [origin[0] + Math.sin(a) * radius * metersToLat, origin[1] + Math.cos(a) * radius * metersToLon];
  });
  const sample = (pct, leftMeters) => {
    const a = 2 * Math.PI * pct;
    const lat = origin[0] + Math.sin(a) * radius * metersToLat;
    const lon = origin[1] + Math.cos(a) * radius * metersToLon;
    const leftLat = -Math.sin(a) * leftMeters * metersToLat;
    const leftLon = -Math.cos(a) * leftMeters * metersToLon;
    return { pct, lat: lat + leftLat, lon: lon + leftLon };
  };
  const samples = [];
  for (let i = 0; i <= 400; i++) {
    const pct = i / 400;
    const onPit = pct >= 0.94 || pct <= 0.06;
    samples.push(sample(pct, onPit ? 12 : 0));
  }
  const road = pitRoadFromPositions(outline, samples);
  assert.ok(road.from > 0.92 && road.from < 0.97, `road.from ${road.from}`);
  assert.ok(road.to > 0.04 && road.to < 0.09, `road.to ${road.to}`);
  assert.equal(road.side, 'left');
  const lane = pitLaneFromFlags({ entryPct: 0.955, exitPct: 0.045 });
  const measured = mergeMeasuredPit(road, lane);
  assert.equal(measuredPitComplete(measured), true);
  const rules = { from: 0.94, to: 0.06, side: 'inside', offset: 9, width: 12, blend: 80, lane: { from: 0.955, to: 0.045 }, provenance: 'provisional' };
  const applied = pitDefFromMeasured(2 * Math.PI * radius, measured, rules);
  assert.equal(applied.provenance, 'measured');
  assert.equal(applied.side, 'left');
  assert.equal(withMeasuredPit(rules, { from: 0.96, to: 0.05, side: 'left', lane: { from: 0.94, to: 0.05 } }), null);

  // Pit road across the start/finish line is split over two lap files. The in-lap ends inside pit road: only its
  // entry is real. The out lap starts in the pit stall: only its exit is real (never the stall as the entry).
  const inLap = [];
  for (let i = 0; i <= 400; i++) {
    const pct = 0.001 + (i / 400) * 0.998;
    inLap.push(sample(pct, pct >= 0.94 ? 12 : 0));
  }
  const entryOnly = pitRoadFromPositions(outline, inLap);
  assert.ok(entryOnly.from > 0.92 && entryOnly.from < 0.97, `in-lap from ${entryOnly.from}`);
  assert.equal(entryOnly.to, undefined, 'the in-lap ending is not the pit road exit');
  assert.equal(entryOnly.side, 'left');
  const outLap = [];
  for (let i = 0; i <= 400; i++) {
    const pct = 0.985 + (i / 400) * 1.01; // starts in the stall before the line
    outLap.push(sample(pct % 1, (pct % 1 >= 0.985 || pct % 1 <= 0.06) && pct < 1.5 ? 12 : 0));
  }
  const exitOnly = pitRoadFromPositions(outline, outLap);
  assert.equal(exitOnly.from, undefined, 'the pit stall is not the pit road entry');
  assert.ok(exitOnly.to > 0.04 && exitOnly.to < 0.09, `out lap to ${exitOnly.to}`);
  const combined = mergeMeasuredPit(mergeMeasuredPit(exitOnly, pitLaneFromFlags({ exitPct: 0.045 })), mergeMeasuredPit(entryOnly, pitLaneFromFlags({ entryPct: 0.955 })));
  assert.equal(measuredPitComplete(combined), true);
  assert.equal(measuredPitComplete({ ...combined, from: 0.5 }), false, 'pit road longer than half the lap');
  assert.equal(measuredPitComplete({
    from: 0.77, to: 0.25, side: 'left', lane: { from: 0.84, to: 0.25 },
  }), true, 'short-oval pit road wrapping the start/finish line');
  assert.equal(circularMedian([0.98, 0.99, 0.01]), 0.99, 'median round the line');
  assert.equal(circularMedian([]), null);
  // A lap entirely beside the racing line says nothing
  assert.deepEqual(pitRoadFromPositions(outline, Array.from({ length: 100 }, (_, i) => sample(i / 100, 12))), {});

  // An in-lap that also runs wide on the backstretch: the mid-lap run is not pit road
  const inLapWide = [];
  for (let i = 0; i <= 400; i++) {
    const pct = 0.001 + (i / 400) * 0.998;
    const wide = (pct >= 0.56 && pct <= 0.69) || pct >= 0.77;
    inLapWide.push(sample(pct, wide ? 12 : 0));
  }
  const wideIgnored = pitRoadFromPositions(outline, inLapWide, { from: 0.84 });
  assert.ok(wideIgnored.from > 0.75 && wideIgnored.from < 0.80, `in-lap wide from ${wideIgnored.from}`);
  assert.equal(wideIgnored.to, undefined, 'the backstretch run is not the pit road exit');

  // An out lap that stays wide long after the green cone: the cone is the pit road exit
  const outLapWide = [];
  for (let i = 0; i <= 400; i++) {
    const pct = 0.23 + (i / 400) * 0.77;
    outLapWide.push(sample(pct, pct < 0.68 ? 12 : 0));
  }
  const coneExit = pitRoadFromPositions(outline, outLapWide, { to: 0.25 });
  assert.equal(coneExit.from, undefined, 'the pit stall is not the pit road entry');
  assert.equal(coneExit.to, 0.25);
  const richmond = mergeMeasuredPit(
    mergeMeasuredPit(coneExit, pitLaneFromFlags({ exitPct: 0.25 })),
    mergeMeasuredPit(wideIgnored, pitLaneFromFlags({ entryPct: 0.84 })),
  );
  assert.equal(measuredPitComplete(richmond), true);
  assert.equal(mergeMeasuredPit({ from: 0.56, to: 0.69, side: 'left', lane: { from: 0.84, to: 0.25 } }, richmond).from, richmond.from);
});

test('pit road proposals: rules round the start/finish straight, AI suggestions checked', () => {
  const build = buildCircuit(ROAD_ATLANTA, fixture, 'medium');
  const rules = rulesPitRoad(build.line, build.corners, 0);
  assert.ok(withinRange(0, rules) && laneWithinRoad(rules));
  for (const corner of build.corners) assert.ok(!withinRange(corner.from, rules) && !withinRange(corner.to, rules), 'no corner inside pit road');
  const good = { side: 'right', roadEntry: 95, laneStart: 96, laneEnd: 4, roadExit: 5 };
  const suggested = suggestedPitRoad(build.line, good, 0);
  assert.deepEqual([suggested.from, suggested.lane.from, suggested.lane.to, suggested.to, suggested.side], [0.95, 0.96, 0.04, 0.05, 'right']);
  assert.equal(suggestedPitRoad(build.line, { ...good, laneStart: 94 }, 0), null, 'lane before pit road');
  assert.equal(suggestedPitRoad(build.line, { ...good, roadEntry: 40, laneStart: 41, laneEnd: 44, roadExit: 45 }, 0), null, 'not at the line');
  assert.equal(suggestedPitRoad(build.line, { ...good, roadExit: 'x' }, 0), null);
  const noPit = { ...ROAD_ATLANTA, pitRoad: undefined };
  const fromAi = proposeLayout(noPit, build, JSON.stringify({ featureCorners: [1], angle: 'low', asset: 'none', pit: good }), true);
  assert.equal(fromAi.plan.pitSource, 'local');
  assert.equal(fromAi.config.pitRoad.lane.from, 0.96);
  const fallback = proposeLayout(noPit, build, JSON.stringify({ featureCorners: [1], angle: 'low', asset: 'none', pit: { side: 'up' } }), true);
  assert.equal(fallback.plan.pitSource, 'rules');
  assert.equal(checkStudioBuild(studioConfig(ROAD_ATLANTA, fallback.config), fixture), null);
  assert.equal(proposeLayout(ROAD_ATLANTA, build, null).config.pitRoad, ROAD_ATLANTA.pitRoad, 'kept unless asked');
});

test('demo pit stops: through pit road at the limit, stopped in the pit lane, other laps unchanged', () => {
  const build = buildCircuit(ROAD_ATLANTA, fixture, 'medium');
  const profile = speedProfile(build.line);
  const pits = demoPitStops(build.line, ROAD_ATLANTA.pitRoad, profile);
  const car = { ...demoField(1)[0], pace: 1, start: 0, pitEvery: 3, pitPhase: 0 };
  const plain = { ...car, pitEvery: undefined };
  let onPit = 0;
  let stoppedInLane = 0;
  let previous = null;
  const cycle = 2 * pits.lap.lapTime + pits.pitLap.lapTime;
  for (let t = 0; t < cycle * 2; t += 0.25) {
    const [p] = demoPositions(profile, [car], t, pits);
    if (p.onPitRoad) {
      onPit++;
      assert.ok(withinRange(p.pct, ROAD_ATLANTA.pitRoad));
      if (withinRange(p.pct, ROAD_ATLANTA.pitRoad.lane)) assert.ok(p.speed <= PIT_LIMIT + 1e-3, `speed ${p.speed}`);
      if (p.speed < 0.5) stoppedInLane++;
    }
    if (previous) assert.ok(p.lap + p.pct >= previous - 1e-9, 'never goes backwards');
    previous = p.lap + p.pct;
  }
  assert.ok(onPit > 0 && stoppedInLane >= 80, `${onPit} on pit road, ${stoppedInLane} stopped`);
  // Before its first pit lap it's where a car that never pits is
  const [early] = demoPositions(profile, [car], 30, pits);
  const [same] = demoPositions(profile, [plain], 30, pits);
  near(early.pct, same.pct, 0.003);
});

test('builder limits model choices, preserves manual cameras and never publishes', () => {
  const build = buildCircuit(ROAD_ATLANTA, fixture, 'medium');
  const manual = { id: 'manual', kind: 'trackside', at: { pct: 0, side: 'left', offset: 10 }, height: 6, provenance: 'provisional' };
  const config = { ...ROAD_ATLANTA, cameras: [manual], status: 'published' };
  const answer = JSON.stringify({ featureCorners: [1, 3], angle: 'low', asset: 'none' });
  const result = proposeLayout(config, build, answer);
  assert.equal(result.config.status, 'draft');
  assert.equal(result.config.cameras[0], manual);
  assert.equal(result.config.builderSource, 'local');
  assert.deepEqual(proposeLayout(result.config, build, answer), result);
  assert.equal(config.cameras.length, 1);
  assert.throws(() => proposeLayout(config, build, answer.replace('[1,3]', '[999]')));
  assert.throws(() => proposeLayout(config, build, answer.replace('{', '{"status":"published",')));
  const rules = proposeLayout(config, build, null);
  assert.equal(rules.config.builderSource, 'rules');
  assert.equal(checkStudioBuild(studioConfig(ROAD_ATLANTA, rules.config), fixture), null);
});

test('cameras: shots look at the car, glide frame-rate independently, broadcast cameras come from the Camera Manager', () => {
  const line = roadAtlanta();
  const pose = poseAt(line, 0.3);
  const chase = chaseShot(pose);
  assert.deepEqual(battleShot(pose, null), chase);
  const rival = poseAt(line, 0.301);
  near(battleShot(pose, rival).target[0], (pose.position[0] + rival.position[0]) / 2, 1e-6);
  assert.ok(onboardShot(pose).eye[2] > pose.position[2]);
  assert.ok(pitShot(line, ROAD_ATLANTA.pitRoad).eye.every(Number.isFinite));
  assert.notDeepEqual(cinematicShot(pose, 0).eye, cinematicShot(pose, 5).eye);
  const opening = replayCraneShot(pose, 0.68);
  const closing = replayCraneShot(pose, 1);
  assert.deepEqual(opening.target, closing.target);
  assert.ok(closing.eye[2] > opening.eye[2] && closing.fov > opening.fov);
  // Behind the car (against its direction of travel) and above it
  const back = (chase.eye[0] - pose.position[0]) * pose.tangent[0] + (chase.eye[1] - pose.position[1]) * pose.tangent[1];
  assert.ok(back < -5);
  assert.ok(chase.eye[2] > pose.position[2]);
  const overview = overviewShot(line, 0, 16 / 9);
  assert.ok(overview.eye[2] > 300);
  assert.equal(tracksideShot([], pose), null);
  const shot = tracksideShot([{ id: 'x', eye: [pose.position[0] + 30, pose.position[1], pose.position[2] + 8], label: 'TV 1' }], pose);
  assert.equal(shot.label, 'TV 1');
  assert.ok(shot.fov > 4 && shot.fov <= 55);
  // follow: two half-steps equal one whole step
  const one = follow([0, 0, 0], [10, 0, 0], 3, 0.2);
  const two = follow(follow([0, 0, 0], [10, 0, 0], 3, 0.1), [10, 0, 0], 3, 0.1);
  near(one[0], two[0], 1e-9);
  // Four broadcast cameras, built in when the track has none of its own
  const geometry = outlineGeometry(fixture.points, fixture.alts);
  const cams = broadcastFixedCameras(geometry, null);
  assert.equal(cams.length, 4);
  for (const c of cams) {
    assert.equal(fixedShot(c).fov, c.fov);
    assert.deepEqual(fixedShot(c).eye, c.eye);
    assert.ok(c.eye.every(Number.isFinite));
    near(Math.hypot(...c.direction), 1, 1e-9);
  }
});

test('daylight: rises in the east, highest at midday in the south, sets in the west', () => {
  assert.equal(Math.round(sunAt(6).azimuth), 90);
  assert.equal(Math.round(sunAt(13).azimuth), 180);
  assert.equal(Math.round(sunAt(20).azimuth), 270);
  near(sunAt(13, 60).elevation, 60, 1e-9);
  assert.ok(sunAt(5).elevation < 0 && sunAt(5).intensity === 0);
  near(Math.hypot(...sunAt(15).direction), 1, 1e-9);
});

test('procedural textures: tileable, deterministic, every surface', () => {
  const noise = tileableNoise(32, 8, 3);
  assert.equal(noise.length, 32 * 32);
  // Tileable: the noise is periodic, so the left column continues from the right one as within the image
  const edge = Math.abs(noise[0] - noise[31]);
  assert.ok(edge < 0.5);
  const f = fbm(32, 1, 4, 4);
  assert.ok(Math.min(...f) >= 0 && Math.max(...f) <= 1);
  for (const kind of SURFACE_TEXTURE_KINDS) {
    const t = generateSurfaceTexture(kind, 64, 5);
    assert.equal(t.albedo.length, 64 * 64 * 4);
    assert.deepEqual(t.albedo, generateSurfaceTexture(kind, 64, 5).albedo);
  }
  assert.throws(() => generateSurfaceTexture('asphalt', 100), RangeError);
  assert.throws(() => generateSurfaceTexture('asphalt', 8), RangeError);
});

test('configuration: Road Atlanta is valid, and bad configurations are refused with reasons', () => {
  assert.deepEqual(validateConfig(ROAD_ATLANTA), []);
  assert.equal(circuitById('road-atlanta-full'), ROAD_ATLANTA);
  assert.equal(circuitForTrackKey('roadatlanta full'), ROAD_ATLANTA);
  // Every registered layout is valid, with its own id and track keys (Watkins Glen Boot, Lime Rock Grand Prix)
  for (const circuit of VIRTUAL_CIRCUITS) assert.deepEqual(validateConfig(circuit), [], circuit.id);
  assert.equal(new Set(VIRTUAL_CIRCUITS.map((c) => c.id)).size, VIRTUAL_CIRCUITS.length);
  assert.equal(circuitForTrackKey('watkinsglen 2021 fullcourse')?.id, 'watkins-glen-boot');
  assert.equal(circuitForTrackKey('limerock 2019 gp')?.id, 'lime-rock-gp');
  // Only the exact layout: the short course is another circuit
  assert.equal(circuitForTrackKey('roadatlanta short')?.id, 'roadatlanta-short');
  assert.equal(circuitForTrackKey('roadatlanta unknown'), null);
  assert.equal(circuitForTrackKey(null), null);
  const codes = (c) => validateConfig(c).map((p) => p.code);
  assert.ok(codes({ ...ROAD_ATLANTA, format: 2 }).includes('format'));
  assert.ok(codes({ ...ROAD_ATLANTA, id: 'Road Atlanta!' }).includes('id'));
  assert.ok(codes({ ...ROAD_ATLANTA, trackKeys: [] }).includes('trackKeys'));
  assert.ok(codes({ ...ROAD_ATLANTA, width: 2 }).includes('width'));
  assert.ok(codes({ ...ROAD_ATLANTA, banking: [{ pct: 0.2, degrees: 60 }] }).includes('banking'));
  assert.ok(codes({ ...ROAD_ATLANTA, sources: [] }).includes('sources'));
  assert.ok(codes({ ...ROAD_ATLANTA, objects: [...ROAD_ATLANTA.objects, ROAD_ATLANTA.objects[0]] }).includes('duplicateId'));
  const other = { ...ROAD_ATLANTA.objects[0], id: 'x', assetUrl: 'https://example.com/a.glb' };
  assert.ok(codes({ ...ROAD_ATLANTA, objects: [other] }).includes('assetUrl'), 'assets only through the site');
  assert.ok(codes({ ...ROAD_ATLANTA, terrain: { ...ROAD_ATLANTA.terrain, mode: 'heightmap' } }).includes('heightmap'));
  assert.ok(codes({ ...ROAD_ATLANTA, curbs: [{ from: 0.1, to: 1.5, side: 'left', provenance: 'measured' }] }).includes('range'));
});

test('build: Road Atlanta at every quality, sound and within budget', () => {
  let previous = 0;
  for (const quality of GRAPHICS_QUALITIES) {
    const build = buildCircuit(ROAD_ATLANTA, fixture, quality);
    const { colors, positions } = build.meshes.road;
    const path = build.racingLine;
    assert.notEqual(path, build.line);
    path.samples.forEach((sample, index) => {
      const road = build.line.samples[index];
      const lateral = (sample.position[0] - road.position[0]) * road.left[0] + (sample.position[1] - road.position[1]) * road.left[1];
      assert.ok(Math.abs(lateral) < road.width / 2 - 1.7);
      assert.ok(Math.abs(sample.curvature) < 0.06);
      for (let axis = 0; axis < 3; axis++) near(positions[index * 27 + 12 + axis], sample.position[axis], 0.001);
    });
    assert.equal(colors.length, positions.length);
    assert.ok(colors[9] < colors[0]);
    assert.deepEqual(colors.slice(0, 27), colors.slice(-27));
    const horizon = horizonHeight(build.terrain);
    assert.ok(build.terrain.heights.every((height) => height > horizon));
    assert.ok(build.line.samples.every((sample) => sample.position[2] > horizon));
    assert.ok(build, quality);
    assert.deepEqual(validateBuild(build), [], quality);
    // The line is Track Data's, within half a percent of iRacing's own length
    near(build.line.length, fixture.lengthFeet * 0.3048, fixture.lengthFeet * 0.3048 * 0.005, `${quality} length`);
    assert.equal(build.corners.length, 12);
    assert.ok(build.stats.triangles > previous, 'more detail at each step');
    previous = build.stats.triangles;
    assert.ok(build.stats.triangles < 1_000_000, `${quality} ${build.stats.triangles} triangles`);
    assert.ok(build.objects.every((o) => o.position.every(Number.isFinite)));
    // Provenance: the line and elevation are measured; everything generated says it's provisional
    assert.equal(build.provenance.geometry, 'measured');
    assert.equal(build.provenance.elevation, 'measured');
    assert.equal(build.provenance.curbs, 'provisional');
    assert.equal(build.provenance.runoff, 'provisional');
    // No object stands on the road
    for (const o of build.objects) {
      if (o.asset === 'bridge' || o.asset === 'gantry') continue;
      for (const s of build.line.samples) assert.ok(Math.hypot(o.position[0] - s.position[0], o.position[1] - s.position[1]) > s.width / 2, `${o.id} on the road`);
    }
    assert.ok(build.trees.length > 0);
  }
  // A bad outline builds nothing
  assert.equal(buildCircuit(ROAD_ATLANTA, { points: [], alts: null }, 'low'), null);
  // No altitudes: built flat, and said so
  const flat = buildCircuit(ROAD_ATLANTA, { points: fixture.points, alts: null }, 'low');
  assert.equal(flat.provenance.elevation, 'none');
});

test('weather: dry stays dry, iRacing wetness drives puddles, rain and a drying line', async () => {
  const { sceneWeather, weatherFor, DRY, overcastLight } = await import('../src/lib/virtualCircuit/weather.ts');
  assert.deepEqual(sceneWeather(null), DRY);
  assert.deepEqual(weatherFor('live', null), DRY);
  const dry = sceneWeather({ wetness: 1, precipitation: 0, skies: 0 });
  assert.equal(dry.wetness, 0);
  assert.equal(dry.puddles, 0);
  assert.equal(dry.rain, 0);
  // Lightly wet, no rain: wet but no standing water, racing line drying
  const drying = sceneWeather({ wetness: 3, precipitation: 0, skies: 2 });
  assert.ok(drying.wetness > 0.2 && drying.wetness < 0.5);
  assert.equal(drying.puddles, 0);
  assert.ok(drying.dryLine > 0.5);
  assert.equal(drying.rain, 0);
  // Puddles grow with wetness, and rain is drawn
  const moderate = sceneWeather({ wetness: 5, precipitation: 0.4, skies: 3 });
  const soaked = sceneWeather({ wetness: 7, precipitation: 0.9, skies: 3 });
  assert.ok(moderate.puddles > 0 && soaked.puddles > moderate.puddles && soaked.puddles <= 1);
  assert.ok(moderate.rain > 0 && soaked.rain > moderate.rain);
  assert.equal(soaked.wetness, 1);
  assert.ok(soaked.cloud >= 0.85);
  // Unknown wetness (ACC, AC): the rain alone makes the track wet
  const accRain = sceneWeather({ wetness: 0, precipitation: 0.5 });
  assert.ok(accRain.wetness > 0 && accRain.puddles > 0);
  // The wind leans the rain the way it blows: from the north (0) towards the south
  const northerly = sceneWeather({ wetness: 5, precipitation: 0.5, windDir: 0, windSpeed: 9 });
  near(northerly.windToward[1], -1, 1e-9);
  assert.ok(northerly.slant > 0 && northerly.slant <= 0.6);
  // Presets go through the same rules, labelled as previews
  assert.equal(weatherFor('storm', { wetness: 1, precipitation: 0 }).source, 'preset');
  assert.ok(weatherFor('storm', null).puddles > weatherFor('wet', null).puddles);
  assert.equal(weatherFor('dry', null).wetness, 0);
  // Cloud dims the sun and pulls the fog in
  assert.ok(overcastLight(soaked).sun < overcastLight(dry).sun);
  assert.ok(overcastLight(soaked).fogFar < overcastLight(dry).fogFar);
});

test('camera cues: the announcers\' cue resolves to the followed driver and cars in their own session only', async () => {
  const { createCueResolver } = await import('../src/components/virtualCircuit/sceneCue.ts');
  const resolve = createCueResolver();
  const car = (id, session, idx) => ({ id, session, idx, pct: 0.5, speed: 40, rate: null, sampledAt: 0, moving: true });
  const cars = [car('driver:7', 's:1', 3), car('car:s:1:5', 's:1', 5), car('car:s:2:5', 's:2', 5)];
  assert.equal(resolve(null, cars), null);
  const pit = { driverId: 7, at: Date.now(), cue: { kind: 'pit', user: true, carIdx: 3, rivalIdx: null, holdMs: 12000 } };
  const scene = resolve(pit, cars);
  assert.equal(scene.kind, 'pit');
  assert.equal(scene.carId, 'driver:7');
  assert.ok(scene.until > performance.now());
  // The same cue keeps its id; a car index is found in the followed driver's session, never another race's
  const battle = { driverId: 7, at: Date.now(), cue: { kind: 'battle', user: false, carIdx: 5, rivalIdx: 3, holdMs: 10000 } };
  const next = resolve(battle, cars);
  assert.equal(next.carId, 'car:s:1:5');
  assert.equal(next.rivalId, 'driver:7');
  assert.notEqual(next.id, scene.id);
  assert.equal(resolve(battle, [...cars]).id, next.id);
  // A cue whose hold is over is nothing
  assert.equal(resolve({ ...battle, at: Date.now() - 20000 }, cars), null);
});

test('director: a new-leader cue with no car shows the leader of the followed driver\'s session', () => {
  const entries = [
    { id: 'driver:1', session: 's:1', position: 3, distance: 100, commentary: true },
    { id: 'car:s:1:4', session: 's:1', position: 1, distance: 900 },
    { id: 'car:s:2:4', session: 's:2', position: 1, distance: 500 },
  ];
  const programme = directVision(entries, null, null, 10, 3000, { id: 1, kind: 'leader', carId: null, rivalId: null });
  assert.equal(programme.reason, 'cue');
  assert.equal(programme.subject.id, 'car:s:1:4');
});

test('Build Track: circuit ids, landscape boxes and a generated layout from an outline', () => {
  assert.equal(circuitIdFromKey('lemans bugatti'), 'lemans-bugatti');
  assert.equal(circuitIdFromKey('Circuit Bugatti'), 'circuit-bugatti');
  const box = landscapeBoxFromPoints(fixture.points);
  assert.ok(box);
  assert.equal(photoHeight(box.cols, box.rows), Math.round(photoHeight(box.cols, box.rows)));
  assert.ok(Math.abs((box.east - box.west) / box.cols - (box.north - box.south) / box.rows) < 1e-9);
  assert.ok(landscapeContains(landscapes.get('road-atlanta-full'), fixture.points, 80));
  assert.equal(coveringLandscape(fixture.points, landscapes)?.source.base, '/assets/circuits/road-atlanta/v2');
  assert.equal(coveringLandscape(fixture.points, [['lime-rock-gp', landscapes.get('lime-rock-gp')]]), null);
  const generated = draftBuiltCircuit({
    id: 'road-atlanta-full-clone',
    name: 'Road Atlanta (Full)',
    key: 'roadatlanta full',
    category: 'Road Course',
    points: fixture.points,
    alts: fixture.alts,
    landscape: landscapes.get('road-atlanta-full'),
    sharedFrom: 'road-atlanta-full',
  });
  assert.deepEqual(validateConfig(generated), []);
  assert.ok(generated.pitRoad);
  assert.ok(generated.objects.some(object => object.asset === 'gantry'));
  assert.ok(generated.objects.some(object => object.asset === 'grandstand' || object.asset === 'bleachers'));
  assert.ok(generated.cameras.length > 0);
  const line = buildTrackLine(fixture.points, fixture.alts, { width: 12, spacing: 2.5 });
  assert.ok(autoVenueObjects(line, generated.pitRoad, 'Road Atlanta').length >= 4);
  assert.ok(Array.isArray(bridgeSites(line)));
  const previous = catalogCircuits();
  installCatalog([generated], true);
  assert.equal(circuitById('road-atlanta-full-clone')?.name, generated.name);
  installCatalog(previous, true);
});

// Rallycross: dirt sections and jumps (src/lib/virtualCircuit/rallycross.ts)
test('rallycross: readings become dirt sections only when the lap has both dirt and pavement', async () => {
  const { sectionsFromReadings, parseSurfaceAnswer, dirtSectionsProblem, readingPositions } = await import('../src/lib/virtualCircuit/rallycross.ts');
  assert.equal(parseSurfaceAnswer('{"surface":"dirt","confidence":"high"}'), 'dirt');
  assert.equal(parseSurfaceAnswer('```json\n{"surface":"paved","confidence":"medium"}\n```'), 'paved');
  assert.equal(parseSurfaceAnswer('{"surface":"dirt","confidence":"low"}'), 'unsure');
  assert.equal(parseSurfaceAnswer('no idea'), 'unsure');
  const pcts = readingPositions(20);
  assert.equal(pcts.length, 20);
  const read = (fn) => pcts.map((pct, i) => ({ pct, surface: fn(i) }));
  assert.equal(sectionsFromReadings(read(() => 'paved')), null, 'all pavement is not a rallycross surface');
  assert.equal(sectionsFromReadings(read(() => 'dirt')), null, 'all dirt is not a rallycross surface');
  const one = sectionsFromReadings(read((i) => (i >= 5 && i < 10 ? 'dirt' : 'paved')));
  assert.equal(one.length, 1);
  assert.ok(Math.abs(one[0].from - 0.25) < 1e-3 && Math.abs(one[0].to - 0.5) < 1e-3, JSON.stringify(one));
  // Dirt across the finish line is one section that wraps, and an unsure reading takes its neighbour's surface
  const wrap = sectionsFromReadings(read((i) => (i === 18 ? 'unsure' : i >= 17 || i < 3 ? 'dirt' : 'paved')));
  assert.equal(wrap.length, 1);
  assert.ok(wrap[0].from > 0.8 && wrap[0].to < 0.2, JSON.stringify(wrap));
  assert.equal(dirtSectionsProblem(wrap), null);
  assert.ok(dirtSectionsProblem([{ from: 0.1, to: 0.3, provenance: 'provisional' }, { from: 0.2, to: 0.4, provenance: 'provisional' }]));
});

test('rallycross: a jump rises to its height at the crest and back to the road either side', async () => {
  const { jumpRise, jumpsRiseAt, jumpsProblem } = await import('../src/lib/virtualCircuit/rallycross.ts');
  const jump = { id: 'j', pct: 0.5, height: 1.5, length: 20, provenance: 'provisional' };
  assert.equal(jumpRise(jump, 0), 1.5);
  assert.equal(jumpRise(jump, -20), 0);
  assert.equal(jumpRise(jump, 12), 0);
  assert.ok(jumpRise(jump, -10) > 0.5 && jumpRise(jump, -10) < 1);
  assert.equal(jumpsRiseAt([jump], 0.5, 1000), 1.5);
  assert.equal(jumpsRiseAt([jump], 0.1, 1000), 0);
  assert.equal(jumpsProblem([jump]), null);
  assert.ok(jumpsProblem([{ ...jump, height: 9 }]));
  assert.ok(jumpsProblem([jump, { ...jump, id: 'k', pct: 0.505 }]));
});

test('rallycross: dirt sections and jumps build, save and validate in Track Studio', () => {
  const plain = buildCircuit(ROAD_ATLANTA, fixture, 'low');
  const config = {
    ...ROAD_ATLANTA,
    dirtSections: [{ from: 0.2, to: 0.35, provenance: 'provisional' }],
    jumps: [{ id: 'jump-1', pct: 0.1, height: 1.5, length: 20, provenance: 'provisional' }],
  };
  const build = buildCircuit(config, fixture, 'low');
  assert.equal(plain.meshes.dirt, null);
  assert.ok(build.meshes.dirt && build.meshes.dirt.indices.length > 0);
  assert.ok(build.meshes.jumpBanks && build.meshes.jumpBanks.indices.length > 0);
  const at = (b) => b.line.samples.reduce((best, s) => (Math.abs(s.pct - 0.1) < Math.abs(best.pct - 0.1) ? s : best));
  const rise = at(build).position[2] - at(plain).position[2];
  assert.ok(Math.abs(rise - 1.5) < 0.2, `the crest rises 1.5 m (got ${rise})`);
  const saved = studioConfig(ROAD_ATLANTA, config);
  assert.ok(saved, 'Track Studio accepts dirt sections and jumps');
  assert.deepEqual(saved.dirtSections, config.dirtSections);
  assert.deepEqual(saved.jumps, config.jumps);
  assert.equal(studioConfig(ROAD_ATLANTA, { ...config, jumps: [{ ...config.jumps[0], height: 8 }] }), null);
  assert.equal(studioConfig(ROAD_ATLANTA, { ...ROAD_ATLANTA }).dirtSections, undefined);
});
