import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createEnhancedInstance } from '../src/components/car3d/enhancedRuntime.ts';
import { acquireModel, releaseModel } from '../src/components/car3d/threeModels.ts';
import { adaptiveCap, availableLods, deviceCap, selectCarLod } from '../src/lib/carEnhancement/lod.ts';
import { wheelTravel } from '../src/lib/virtualCircuit/wheelMotion.ts';

const motion = { distance: 0.34, curvature: 0, delta: 1 / 60, brake: 0, headlights: false };
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-6, x + ' vs ' + y);
function fixture() {
  const scene = new THREE.Group();
  const asset = { revisionId: 2, urls: { ultra: 'u', medium: 'm', minimal: 'tiny' }, rigged: true, wheels: {} };
  const geometry = new THREE.BoxGeometry();
  for (const corner of ['LF', 'RF', 'LR', 'RR']) {
    const steer = new THREE.Group(), spin = new THREE.Group();
    steer.name = 'RC_' + corner + '_Steer';
    spin.name = 'RC_' + corner + '_Spin';
    const x = corner[1] === 'F' ? 1.4 : -1.4, y = corner[0] === 'L' ? .84 : -.84;
    steer.position.set(x, .34, -y);
    asset.wheels[corner] = { center: [x, y, .34], radius: .34, width: .3 };
    const rim = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ name: 'RC_Rim' }));
    spin.add(rim);
    steer.add(spin);
    scene.add(steer);
  }
  const texture = new THREE.Texture();
  texture.colorSpace = THREE.SRGBColorSpace;
  for (const name of ['RC_Paint', 'RC_Paint_Livery', 'RC_Glass', 'RC_Brake', 'RC_Rain', 'RC_Headlight']) {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshPhysicalMaterial({ name, clearcoat: .9, map: name.endsWith('Livery') ? texture : null }));
    mesh.name = name;
    scene.add(mesh);
  }
  return { scene, asset };
}

test('actual pivots in the canonical frame, signed motion, Ackermann and phase across LOD changes', () => {
  const { scene, asset } = fixture();
  const a = createEnhancedInstance(scene, asset);
  assert.equal(a.rigged, true);
  const node = name => a.root.getObjectByName('RC_' + name);
  const world = node('LF_Spin').getWorldPosition(new THREE.Vector3());
  asset.wheels.LF.center.forEach((value, i) => near(world.toArray()[i], value));
  a.update(motion);
  near(node('LF_Spin').rotation.z, -1);
  assert.equal(node('LF_Spin').children[1].visible, true);
  a.update({ ...motion, distance: -.34 });
  near(a.phase.LF, 0);
  a.update({ ...motion, steering: .27 });
  assert.ok(node('LF_Steer').rotation.y > node('RF_Steer').rotation.y);
  near(node('LR_Steer').rotation.y, 0);
  assert.ok(a.phase.LF < a.phase.RF);
  const b = createEnhancedInstance(scene, asset, undefined, { blur: false });
  Object.assign(b.phase, a.phase);
  for (const input of [{ delta: 0 }, { distance: 300 }, { distance: NaN }, { delta: 1 }]) {
    b.update({ ...motion, ...input });
    assert.deepEqual(b.phase, a.phase);
  }
  b.update({ ...motion, wheelSpeeds: { LF: 0 } });
  near(b.phase.LF, a.phase.LF);
  near(b.phase.RF, a.phase.RF + 1);
  near(wheelTravel(3999.8, .1, 4000, .016), .3);
  near(wheelTravel(10, 3000, 4000, .016), 0);
  near(scene.getObjectByName('RC_LF_Spin').rotation.z, 0);
  a.dispose();
  b.dispose();
});

test('preserves maps, colors, PBR and shared resources, isolates lamps and disposes owned finishes', () => {
  const { scene, asset } = fixture();
  const car = createEnhancedInstance(scene, asset, '#0000ff', { bloom: true, reflections: 1.2 });
  const material = name => car.root.getObjectByName(name).material;
  const original = name => scene.getObjectByName(name).material;
  assert.equal(material('RC_Paint').color.getHex(), 0x0000ff);
  assert.equal(material('RC_Paint').clearcoat, .9);
  assert.equal(material('RC_Paint').envMapIntensity, 1.2);
  assert.equal(material('RC_Paint_Livery').map, original('RC_Paint_Livery').map);
  assert.equal(material('RC_Paint_Livery').color.getHex(), 0xffffff);
  assert.equal(material('RC_Paint_Livery').map.colorSpace, THREE.SRGBColorSpace);
  assert.equal(material('RC_Glass'), original('RC_Glass'));
  car.update({ ...motion, brake: .6, headlights: true, rain: true });
  for (const name of ['RC_Brake', 'RC_Headlight', 'RC_Rain']) assert.ok(material(name).emissiveIntensity > 1);
  assert.ok(material('RC_Paint').roughness < original('RC_Paint').roughness);
  car.update(motion);
  near(material('RC_Brake').emissiveIntensity, 0);
  near(original('RC_Brake').emissiveIntensity, 1);
  let disposed = 0;
  material('RC_Paint').addEventListener('dispose', () => disposed++);
  original('RC_Glass').addEventListener('dispose', () => assert.fail('shared material disposed prematurely'));
  car.dispose();
  car.dispose();
  assert.equal(disposed, 1);
});

test('a lamp shines at full colour whatever faint glow the lights agent baked into its emissive factor', () => {
  const { scene, asset } = fixture();
  scene.getObjectByName('RC_Brake').material.emissive.setRGB(.12, .00036, .00024);
  const car = createEnhancedInstance(scene, asset);
  const brake = car.root.getObjectByName('RC_Brake').material;
  near(brake.emissive.r, 1);
  near(brake.emissive.g, .003);
  near(scene.getObjectByName('RC_Brake').material.emissive.r, .12);
  car.update({ ...motion, brake: .6 });
  assert.ok(brake.emissiveIntensity * brake.emissive.r > 3);
  car.dispose();
});

test('missing pivots disable actual rig animation and allow simulated faces', () => {
  const { scene, asset } = fixture();
  scene.getObjectByName('RC_LF_Spin').removeFromParent();
  const car = createEnhancedInstance(scene, asset);
  car.update(motion);
  assert.equal(car.rigged, false);
  near(car.phase.RF, 0);
  car.dispose();
});

test('LOD fallback, visibility, focus, hysteresis, hardware and sustained frame time', () => {
  const { asset } = fixture();
  assert.deepEqual(availableLods(asset, 'high'), ['medium', 'minimal', 'ultra']);
  assert.deepEqual(availableLods({ ...asset, urls: {} }, 'ultra'), []);
  assert.equal(selectCarLod(510, true, false, 'ultra'), 'minimal');
  assert.equal(selectCarLod(48, true, true, 'balanced'), 'medium');
  assert.equal(selectCarLod(48, false, true, 'balanced'), 'low');
  assert.equal(selectCarLod(220, false, true, 'high', 'medium'), 'medium');
  assert.equal(selectCarLod(199, false, true, 'high', 'high'), 'high');
  assert.equal(selectCarLod(900, true, true, 'performance'), 'low');
  assert.equal(deviceCap(8, 2), 'low');
  const adapt = adaptiveCap('high');
  for (let i = 0; i < 41; i++) adapt(.05);
  assert.equal(adapt(0), 'medium');
  for (let i = 0; i < 385; i++) adapt(1 / 60);
  assert.equal(adapt(0), 'high');
});

test('shared downloads, bounded concurrency, failed requests, release during loading and last-user disposal', async t => {
  let active = 0, maximum = 0, disposed = 0, loads = 0;
  t.mock.method(GLTFLoader.prototype, 'loadAsync', async url => {
    loads++;
    active++;
    maximum = Math.max(maximum, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (url === 'missing') throw new Error('missing');
    const scene = new THREE.Group();
    const mesh = new THREE.Mesh();
    mesh.geometry.addEventListener('dispose', () => disposed++);
    scene.add(mesh);
    return { scene };
  });
  const urls = ['a', 'a', 'b', 'c', 'd', 'e'];
  const requests = urls.map(acquireModel);
  releaseModel('b');
  const cars = await Promise.all(requests);
  assert.equal(loads, 5);
  assert.equal(maximum, 3);
  assert.equal(disposed, 1);
  assert.equal(cars[0].children[0].geometry, cars[1].children[0].geometry);
  releaseModel('a');
  assert.equal(disposed, 1);
  for (const key of ['a', 'c', 'd', 'e']) releaseModel(key);
  assert.equal(disposed, 5);
  await assert.rejects(acquireModel('missing'));
  releaseModel('missing');
});

test('rejects an empty GLB scene so the loader can try the next variant', () => {
  assert.throws(() => createEnhancedInstance(new THREE.Group(), fixture().asset), /no renderable meshes/);
});

// Optional integration with the Blender worker's output for the separate-wheel fixture.
// Report CPU animation cost only. Browser GPU/renderer measurements belong to Studio.
test('Blender output keeps real pivots across all five variants and a 60-car field', {
  skip: !process.env.CAR_RUNTIME_FIXTURE_DIR,
}, async t => {
  const { readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const read = name => readFile(join(process.env.CAR_RUNTIME_FIXTURE_DIR, name));
  const { inspection } = JSON.parse(await read('report.json'));
  const cars = [];
  const levels = ['ultra', 'high', 'medium', 'low', 'minimal'];
  for (const level of levels) {
    const bytes = await read(level + '.glb');
    const { scene } = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
    for (let i = 0; i < 12; i++) {
      const car = createEnhancedInstance(scene, inspection, '#a83e28', { blur: ['ultra', 'high'].includes(level) });
      assert.ok(car.rigged);
      for (const [corner, wheel] of Object.entries(inspection.wheels)) {
        const point = car.root.getObjectByName('RC_' + corner + '_Spin').getWorldPosition(new THREE.Vector3());
        assert.ok(point.distanceTo(new THREE.Vector3(...wheel.center)) < .003);
      }
      cars.push(car);
    }
  }
  const input = { ...motion, curvature: .06, headlights: true, brake: .9 };
  const start = performance.now();
  for (let i = 0; i < 300; i++) for (const car of cars) car.update(input);
  t.diagnostic('60 cars, CPU animation only, mean milliseconds per step ' + ((performance.now() - start) / 300).toFixed(3));
  for (const car of cars) {
    near(car.phase.LF, cars[0].phase.LF);
    assert.notEqual(car.phase.LF, car.phase.RF);
    car.dispose();
  }
});

test('body hue: the most common saturated hue of a livery, the driver colour swapped in only there', async () => {
  const { dominantHue, swapTexel, rgbToHsv, sharedModelKeys, modelKey } = await import('../src/lib/carModels/bodyHue.ts');
  // 60% lime body, 25% black livery, 10% white numbers, 5% red decals
  const pixel = (r, g, b, n) => Array.from({ length: n }, () => [r, g, b, 255]).flat();
  const livery = [...pixel(140, 200, 30, 60), ...pixel(10, 10, 10, 25), ...pixel(245, 245, 245, 10), ...pixel(220, 20, 20, 5)];
  const body = dominantHue(livery);
  near(Math.round(body.h * 360), 81);
  assert.ok(body.s > .8 && body.v > .7);
  // No body colour in a black-and-white car, or one in many colours
  assert.equal(dominantHue([...pixel(10, 10, 10, 50), ...pixel(240, 240, 240, 50)]), null);
  const target = rgbToHsv(.1, .3, 1);
  const green = swapTexel(rgbToHsv(140 / 255, 200 / 255, 30 / 255), body, target);
  near(green.weight, 1);
  near(green.color.h, target.h);
  const shaded = swapTexel(rgbToHsv(70 / 255, 100 / 255, 15 / 255), body, target);
  assert.ok(shaded.weight > .99 && Math.abs(shaded.color.v - target.v / 2) < .02);
  for (const [r, g, b] of [[10, 10, 10], [245, 245, 245], [220, 20, 20]]) {
    assert.equal(swapTexel(rgbToHsv(r / 255, g / 255, b / 255), body, target).weight, 0);
  }
  // Red's hue wraps at 0: a red car's body is found either side of it
  near(dominantHue([...pixel(230, 10, 25, 50), ...pixel(230, 25, 10, 50)]).s > .8 ? 1 : 0, 1);
  // Repainted only when another car in the session has the same model
  const shared = sharedModelKeys([{ carKey: 'lamborghini temerario', carName: null }, { carKey: 'Lamborghini Temerario', carName: 'x' },
    { carKey: 'mclaren 720s', carName: null }, { carKey: null, carName: null }]);
  assert.ok(shared.has(modelKey({ carKey: 'lamborghini temerario', carName: null })));
  assert.ok(!shared.has(modelKey({ carKey: 'mclaren 720s', carName: null })));
});

test('a textured body is repainted in the shader only when asked, its texture shared and untouched', () => {
  const { scene, asset } = fixture();
  const livery = scene.getObjectByName('RC_Paint_Livery').material.map;
  const data = new Uint8Array(16 * 4);
  for (let i = 0; i < 16; i++) data.set(i < 11 ? [140, 200, 30, 255] : [10, 10, 10, 255], i * 4);
  livery.image = { data, width: 4, height: 4 };
  const plain = createEnhancedInstance(scene, asset, '#1040ff');
  const repainted = createEnhancedInstance(scene, asset, '#1040ff', { repaint: true });
  const material = (car) => car.root.getObjectByName('RC_Paint_Livery').material;
  assert.equal(material(repainted).map, livery);
  assert.equal(material(repainted).color.getHex(), 0xffffff);
  assert.equal(material(repainted).customProgramCacheKey(), 'rcHueSwap');
  assert.notEqual(material(plain).customProgramCacheKey?.(), 'rcHueSwap');
  const shader = { uniforms: {}, fragmentShader: '#include <map_fragment>\n', vertexShader: '' };
  material(repainted).onBeforeCompile(shader);
  assert.match(shader.fragmentShader, /rcTarget/);
  near(Math.round(shader.uniforms.rcBody.value.x * 360), 81);
  // An untextured body takes the colour as before, without a shader change
  assert.equal(material(repainted) === material(plain), false);
  assert.equal(repainted.root.getObjectByName('RC_Paint').material.color.getHex(), 0x1040ff);
  plain.dispose();
  repainted.dispose();
});
