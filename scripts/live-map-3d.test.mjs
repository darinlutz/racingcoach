// The Live Racing 3D map's geometry (src/lib/liveMap3d.ts): npm run test:track-outlines

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AREA_CAMERA_PITCH, CAMERA_AREAS, CAR_LENGTH, MAX_CAR_SCALE, MIN_CAR_PIXELS, areaCamera, cameraArea, eyeOf, glideCamera, insideOutline, carScaleAt, headingAt, heightAt, heightRange, pixelsPerMeter, imageryTiles, outlineGeometry, placeCar, stretch, toLngLat, toLocal } from '../src/lib/liveMap3d.ts';

const POINTS = 500;
const CENTER = [45.62, 9.28];
// A circle about 1 km across, run counterclockwise from its east side (point i at i / POINTS of the lap)
const circle = Array.from({ length: POINTS }, (_, i) => {
  const a = (2 * Math.PI * i) / POINTS;
  const r = 0.0045;
  return [CENTER[0] + r * Math.sin(a), CENTER[1] + (r * Math.cos(a)) / Math.cos((CENTER[0] * Math.PI) / 180)];
});

test('the outline is in meters round its middle, with its length', () => {
  const g = outlineGeometry(circle);
  assert.ok(g);
  assert.ok(Math.abs(g.origin[0] - CENTER[0]) < 1e-6 && Math.abs(g.origin[1] - CENTER[1]) < 1e-6);
  const radius = 0.0045 * 110_540;
  assert.ok(Math.abs(g.length - 2 * Math.PI * radius) / g.length < 0.01, `length ${g.length}`);
});

test('a bad or too short outline gives none', () => {
  assert.equal(outlineGeometry(circle.slice(0, 5)), null);
  assert.equal(outlineGeometry([...circle.slice(0, 20), [NaN, 1]]), null);
});

test('a car is placed by its share of the lap and points along the track', () => {
  const g = outlineGeometry(circle);
  // At the start it's on the east side, going north (counterclockwise): yaw 90
  const start = placeCar(g, 0);
  assert.ok(start.position[0] > 400 && Math.abs(start.position[1]) < 1);
  assert.ok(Math.abs(start.yaw - 90) < 1, `yaw ${start.yaw}`);
  // A quarter round, on the north side going west: yaw 180 (or -180)
  const quarter = placeCar(g, 0.25);
  assert.ok(quarter.position[1] > 400);
  assert.ok(Math.abs(Math.abs(quarter.yaw) - 180) < 1, `yaw ${quarter.yaw}`);
  // Round the lap and back are the same place
  assert.deepEqual(placeCar(g, 1.1).position.map(Math.round), placeCar(g, 0.1).position.map(Math.round));
  assert.ok(Math.abs(headingAt(g, -0.0001) - headingAt(g, 0.9999)) < 1e-6);
});

test('a focus area across the start/finish line goes round it', () => {
  const g = outlineGeometry(circle);
  const path = stretch(g, 0.98, 0.02);
  assert.ok(path.length >= 20 && path.length <= 22);
  assert.deepEqual(path[Math.floor(path.length / 2)].slice(0, 2).map(Math.round), g.points[0].map(Math.round));
  // Flat without altitudes
  assert.ok(path.every(([, , z]) => z === 0));
});

test('toLocal and toLngLat are each other’s reverse', () => {
  const [lon, lat] = toLngLat(CENTER, toLocal(CENTER, [45.63, 9.29]));
  assert.ok(Math.abs(lat - 45.63) < 1e-9 && Math.abs(lon - 9.29) < 1e-9);
});

test('the imagery is a bounded set of tiles covering the track', () => {
  const tiles = imageryTiles(circle);
  assert.ok(tiles.length > 0 && tiles.length <= 64);
  const z = tiles[0].z;
  assert.ok(tiles.every((tile) => tile.z === z) && z <= 17);
  const [west, south, east, north] = [
    Math.min(...tiles.map((tile) => tile.bounds[0])),
    Math.min(...tiles.map((tile) => tile.bounds[1])),
    Math.max(...tiles.map((tile) => tile.bounds[2])),
    Math.max(...tiles.map((tile) => tile.bounds[3])),
  ];
  for (const [lat, lon] of circle) assert.ok(lat > south && lat < north && lon > west && lon < east);
  assert.ok(imageryTiles(circle, { maxTiles: 4 }).length <= 4);
  // Wider than any zoom allows with so few tiles: none
  assert.deepEqual(imageryTiles([[0, 0], [10, 10]], { maxTiles: 4 }), []);
});

test('cars are real size close up and larger, in powers of 2, further out', () => {
  // Close up (Follow's zoom) a car is plenty large: real size
  assert.equal(carScaleAt(18.6, 45), 1);
  // A whole circuit: at least MIN_CAR_PIXELS long on screen
  for (const zoom of [12, 13.5, 15, 16.2]) {
    const scale = carScaleAt(zoom, 45);
    assert.equal(Math.log2(scale) % 1, 0);
    assert.ok(scale === MAX_CAR_SCALE || CAR_LENGTH * scale * pixelsPerMeter(zoom, 45) >= MIN_CAR_PIXELS - 1e-6, `zoom ${zoom}`);
    // ...and no more than twice that
    assert.ok(CAR_LENGTH * scale * pixelsPerMeter(zoom, 45) < MIN_CAR_PIXELS * 2 + 1e-6 || scale === 1);
  }
  assert.ok(carScaleAt(15, 45) > carScaleAt(16, 45));
  assert.equal(carScaleAt(3, 45), MAX_CAR_SCALE);
  assert.equal(carScaleAt(NaN, 45), 1);
});

test('heights are above the lowest point, and a car is pitched with the road', () => {
  // Climbing 40 m over the first half of the lap and back down over the second
  const alts = Array.from({ length: POINTS }, (_, i) => 300 + 40 * (i < 250 ? i / 250 : (500 - i) / 250));
  const g = outlineGeometry(circle, alts);
  assert.ok(Math.abs(heightAt(g, 0)) < 1, `${heightAt(g, 0)}`);
  assert.ok(Math.abs(heightRange(g) - 40) < 1);
  // Uphill: nose up (negative pitch, as deck.gl's is positive nose down), and the height scaled
  const up = placeCar(g, 0.2, 2);
  assert.ok(up.pitch < 0);
  assert.ok(Math.abs(up.position[2] - heightAt(g, 0.2) * 2) < 1e-9);
  // The grade: 40 m over half of a ~3.1 km lap, drawn twice as steep
  const grade = (40 / (g.length / 2)) * 2;
  assert.ok(Math.abs(Math.tan((-up.pitch * Math.PI) / 180) - grade) < 0.01, `${up.pitch}`);
  assert.ok(placeCar(g, 0.7).pitch > 0);
  // The focus areas' stretches carry the heights too
  assert.ok(stretch(g, 0.4, 0.45, 1).every(([, , z]) => z > 25));
  // Flat without altitudes, or with the wrong number of them
  assert.equal(outlineGeometry(circle).heights, null);
  assert.equal(outlineGeometry(circle, alts.slice(1)).heights, null);
  assert.equal(placeCar(outlineGeometry(circle), 0.2).pitch === 0 || Object.is(placeCar(outlineGeometry(circle), 0.2).pitch, -0), true);
});

test('Overview\'s four cameras: a quarter of the lap each, and Auto Switch by where the leader is', () => {
  assert.equal(CAMERA_AREAS, 4);
  assert.equal(cameraArea(0), 0);
  assert.equal(cameraArea(0.2499), 0);
  assert.equal(cameraArea(0.25), 1);
  assert.equal(cameraArea(0.6), 2);
  assert.equal(cameraArea(0.99), 3);
  assert.equal(cameraArea(1), 0); // back over the line
  assert.equal(cameraArea(-0.1), 3);
});

test('each camera stands inside the circuit near its quarter, low down, looking out at it', () => {
  const g = outlineGeometry(circle);
  const view = { width: 800, height: 600 };
  const radius = 0.0045 * 110_540;
  // The circle runs counterclockwise from its east side: the first quarter is the north-east, then north-west,
  // south-west and south-east
  const expected = [45, 315, 225, 135];
  const eyes = [];
  for (let q = 0; q < 4; q++) {
    const cam = areaCamera(g, q, view);
    const off = Math.abs(((cam.bearing - expected[q] + 540) % 360) - 180);
    assert.ok(off < 2, `Cam ${q + 1} bearing ${cam.bearing}`);
    assert.equal(cam.pitch, AREA_CAMERA_PITCH);
    // Its own place: inside the circuit, out from the middle toward its quarter
    assert.ok(insideOutline(g, cam.eye), `Cam ${q + 1} eye outside`);
    const out = Math.hypot(...cam.eye);
    assert.ok(out > radius * 0.3 && out < radius, `Cam ${q + 1} eye ${out} m out`);
    eyes.push(cam.eye);
    // looking at the track straight ahead of it
    assert.ok(Math.abs(Math.hypot(...cam.center) - radius) < 15, `Cam ${q + 1} looks at ${Math.hypot(...cam.center)} m out`);
    // low: the camera is under 150 m up for a 1 km circle
    const distance = (1.5 * view.height) / pixelsPerMeter(cam.zoom, g.origin[0]);
    const up = distance * Math.cos((cam.pitch * Math.PI) / 180);
    assert.ok(up > 20 && up < 150, `Cam ${q + 1} ${up} m up`);
    assert.ok(cam.zoom >= 12 && cam.zoom <= 19.5, `Cam ${q + 1} zoom ${cam.zoom}`);
  }
  // Every camera has its own place
  for (let q = 1; q < 4; q++) assert.ok(Math.hypot(eyes[q][0] - eyes[0][0], eyes[q][1] - eyes[0][1]) > 100);
  // A smaller view shows the same width of track, so it zooms out; never past the limits
  assert.ok(areaCamera(g, 0, { width: 400, height: 300 }).zoom < areaCamera(g, 0, view).zoom);
  assert.ok(areaCamera(g, 0, { width: 1, height: 1 }).zoom >= 12);
  // On hills, the camera looks at the quarter's height
  const alts = Array.from({ length: POINTS }, (_, i) => 300 + 40 * (i < 250 ? i / 250 : (500 - i) / 250));
  assert.ok(areaCamera(outlineGeometry(circle, alts), 1, { ...view, heightScale: 2 }).height > 40);
});

test('gliding between cameras moves the camera in a straight line, never zooming out on the way', () => {
  const g = outlineGeometry(circle);
  const view = { width: 800, height: 600 };
  const [a, b] = [areaCamera(g, 0, view), areaCamera(g, 1, view)];
  // deck.gl gives the end bearing the nearest way round
  const to = { ...b, bearing: a.bearing + ((((b.bearing - a.bearing) % 360) + 540) % 360) - 180 };
  const start = glideCamera(g, a, to, 0, view.height);
  const end = glideCamera(g, a, to, 1, view.height);
  assert.ok(Math.hypot(start.center[0] - a.center[0], start.center[1] - a.center[1]) < 1e-6);
  assert.ok(Math.hypot(end.center[0] - b.center[0], end.center[1] - b.center[1]) < 1e-6);
  let lastEye = null;
  for (let i = 0; i <= 20; i++) {
    const p = glideCamera(g, a, to, i / 20, view.height);
    assert.ok(p.zoom >= Math.min(a.zoom, b.zoom) - 1e-9, `zoomed out at ${i / 20}`);
    const eye = eyeOf(g, p.center, p.bearing, p.zoom, p.pitch, view.height);
    // on the straight line between the two cameras' places
    const [dx, dy] = [b.eye[0] - a.eye[0], b.eye[1] - a.eye[1]];
    const cross = (eye[0] - a.eye[0]) * dy - (eye[1] - a.eye[1]) * dx;
    assert.ok(Math.abs(cross) / Math.hypot(dx, dy) < 1e-6, `off the line at ${i / 20}`);
    if (lastEye) assert.ok(Math.hypot(eye[0] - lastEye[0], eye[1] - lastEye[1]) < Math.hypot(dx, dy) / 10 + 1e-6);
    lastEye = eye;
  }
});
