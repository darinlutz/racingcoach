import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { WebMercatorViewport } from '@deck.gl/core';
import { carScreenBox, placeDriverTag, tagSpriteScale, TAG_MAX_WIDTH } from '../src/lib/driverTag.ts';

for (const [view, fov, eye, height] of [
  ['Camera 1', 24, [25, 75, 11], 720],
  ['Broadcast Cam at minimum FOV', 6, [-350, 10, 30], 2160],
  ['close chase', 50, [-7, 0, 3], 1080],
  ['overhead', 45, [0, 0, 12], 480],
]) {
  test(view + ' keeps the entire tag above the car at a fixed pixel size', () => {
    const camera = new PerspectiveCamera(fov, 16 / 9, 0.1, 5000);
    camera.up.set(0, 0, 1);
    camera.position.set(...eye);
    camera.lookAt(0, 0, 0.8);
    camera.updateMatrixWorld();
    const project = point => {
      const { x, y, z } = new Vector3(...point).project(camera);
      return [(1 + x) * height * camera.aspect / 2, (1 - y) * height / 2, z];
    };
    const car = carScreenBox({ min: [-3, -1, 0], max: [3, 1, 2] }, project);
    const tag = placeDriverTag(car, TAG_MAX_WIDTH, [car]);
    for (const x of [-3, 0, 3]) for (const y of [-1, 1]) for (const z of [0, 2]) {
      assert.ok(tag.bottom <= project([x, y, z])[1] - 4);
    }
    const [sx, sy] = tagSpriteScale(height, camera.projectionMatrix.elements[5], TAG_MAX_WIDTH);
    assert.equal(Math.round(sy * camera.projectionMatrix.elements[5] * height / 2), 16);
    assert.equal(Math.round(sx * camera.projectionMatrix.elements[0] * height * camera.aspect / 2), 44);
  });
}

test('the live 3D map accounts for zoom and pitch', () => {
  const origin = [5, 30, 0];
  for (const zoom of [15, 19, 21]) {
    const view = new WebMercatorViewport({ longitude: 5, latitude: 30, width: 1280, height: 720, pitch: 65, zoom });
    const project = p => view.project(view.addMetersToLngLat(origin, p));
    const car = carScreenBox(undefined, project);
    const tag = placeDriverTag(car, TAG_MAX_WIDTH, [car]);
    assert.ok(tag.bottom < project([0, 1, 1.5])[1]);
  }
});

test('hide tags that would cover another car, a prior tag or cross the top edge', () => {
  const car = { left: 50, right: 80, top: 90, bottom: 130 };
  const occupied = [car];
  assert.equal(placeDriverTag(car, 40, [car, { ...car, top: 60, bottom: 75 }]), null);
  assert.ok(placeDriverTag(car, 40, occupied));
  assert.equal(placeDriverTag(car, 40, occupied), null);
  assert.equal(placeDriverTag({ ...car, top: 10 }, 40, []), null);
  assert.equal(carScreenBox(undefined, () => [0, 0, 1.1]), null);
});
