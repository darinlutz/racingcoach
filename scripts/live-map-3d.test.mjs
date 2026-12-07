// The Live Racing 3D map's geometry (src/lib/liveMap3d.ts): npm run test:track-outlines

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AREA_CAMERA_PITCH, CAMERA_AREAS, CAR_LENGTH, MAX_CAR_SCALE, MIN_CAR_PIXELS, areaCamera, CAMERA_FOVY, cameraArea, cameraBearings, carScaleAt, headingAt, heightAt, heightRange, pixelsPerMeter, imageryTiles, outlineGeometry, placeCar, stretch, toLngLat, toLocal } from '../src/lib/liveMap3d.ts';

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

test('the four cameras stand at the circuit\'s middle and look out at their quarters, a quarter turn apart', () => {
  const g = outlineGeometry(circle);
  const view = { width: 800, height: 600 };
  // The circle runs counterclockwise from its east side: the first quarter is the north-east, then north-west,
  // south-west and south-east, so the cameras turn 90° counterclockwise each time
  const expected = [45, 315, 225, 135];
  const middle = cameraBearings(g).middle;
  for (let q = 0; q < 4; q++) {
    const cam = areaCamera(g, q, view);
    const off = Math.abs(((cam.bearing - expected[q] + 540) % 360) - 180);
    assert.ok(off < 2, `Cam ${q + 1} bearing ${cam.bearing}`);
    assert.equal(cam.pitch, AREA_CAMERA_PITCH);
    // Every camera stands at the same point
    assert.deepEqual(cam.eye, middle);
    // and looks at a point on its quarter's side of that point, along its bearing
    const b = (cam.bearing * Math.PI) / 180;
    const [dx, dy] = [cam.center[0] - middle[0], cam.center[1] - middle[1]];
    assert.ok(dx * Math.sin(b) + dy * Math.cos(b) > 50, `Cam ${q + 1} center ${cam.center}`);
    assert.ok(Math.abs(dx * Math.cos(b) - dy * Math.sin(b)) < 1e-6, `Cam ${q + 1} off its bearing`);
    // From the middle, at the camera's height, the whole quarter is in its wider lens: inside the top and bottom, and
    // the sides at each point's depth
    const half = (CAMERA_FOVY / 2) * (Math.PI / 180);
    const tilt = (cam.pitch * Math.PI) / 180;
    const distance = ((0.5 / Math.tan(half)) * view.height) / pixelsPerMeter(cam.zoom, g.origin[0]);
    const lift = distance * Math.cos(tilt);
    for (let i = Math.round(q * 125); i < (q + 1) * 125; i += 5) {
      const [x, y] = g.points[i];
      const [u, v] = [(x - middle[0]) * Math.cos(b) - (y - middle[1]) * Math.sin(b), (x - middle[0]) * Math.sin(b) + (y - middle[1]) * Math.cos(b)];
      const angle = Math.atan2(v, lift);
      assert.ok(angle > tilt - half && angle < tilt + half, `Cam ${q + 1} point ${i} out of the top or bottom`);
      assert.ok(Math.abs(u) < (v * Math.sin(tilt) + lift * Math.cos(tilt)) * Math.tan(half) * (view.width / view.height), `Cam ${q + 1} point ${i} out of the side`);
    }
    assert.ok(cam.zoom >= 12 && cam.zoom <= 19, `Cam ${q + 1} zoom ${cam.zoom}`);
  }
  // Each switch is a quarter turn
  for (let q = 0; q < 4; q++) {
    const a = areaCamera(g, q, view).bearing;
    const b = areaCamera(g, (q + 1) % 4, view).bearing;
    assert.ok(Math.abs(Math.abs(((b - a + 540) % 360) - 180) - 90) < 1e-6, `Cam ${q + 1} to ${((q + 1) % 4) + 1}`);
  }
  // A track going round the other way turns the other way
  const reversed = outlineGeometry([...circle].reverse());
  const turn = (areaCamera(reversed, 1, view).bearing - areaCamera(reversed, 0, view).bearing + 360) % 360;
  assert.ok(Math.abs(turn - 90) < 1e-6, `reversed turn ${turn}`);
  // A smaller view zooms out, never past the limits
  assert.ok(areaCamera(g, 0, { width: 400, height: 300 }).zoom < areaCamera(g, 0, view).zoom);
  assert.ok(areaCamera(g, 0, { width: 1, height: 1 }).zoom >= 12);
  // On hills, the camera looks at the quarter's height
  const alts = Array.from({ length: POINTS }, (_, i) => 300 + 40 * (i < 250 ? i / 250 : (500 - i) / 250));
  assert.ok(areaCamera(outlineGeometry(circle, alts), 1, { ...view, heightScale: 2 }).height > 40);
});
