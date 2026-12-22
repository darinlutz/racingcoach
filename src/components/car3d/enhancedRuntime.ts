import * as THREE from 'three';
import type { EnhancedAsset } from '../../lib/carEnhancement/contracts.ts';
import { CORNERS, type Corner } from '../../lib/carModels/modelRules.ts';
import { spokeBlur, steerAngle, wheelRoll } from '../../lib/virtualCircuit/wheelMotion.ts';

export type EnhancedMotion = {
  distance: number;
  curvature: number;
  delta: number;
  brake: number;
  headlights: boolean;
  rain?: boolean;
  steering?: number; // road wheel angle, radians, positive left
  wheelSpeeds?: Partial<Record<Corner, number>>; // signed tread speed, m/s
};
type Options = { reflections?: number; bloom?: boolean; blur?: boolean };

const up = new THREE.Vector3(0, 1, 0);
const axle = new THREE.Vector3(0, 0, -1);

// A small local halo for lamps. No full-frame postprocessing or change to track exposure.
function halo(mesh: THREE.Mesh, material: THREE.MeshStandardMaterial) {
  const glow = new THREE.SpriteMaterial({ color: material.emissive, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  glow.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
      '#include <map_fragment>\nfloat r = length(vUv - 0.5); diffuseColor.a *= pow(max(0.0, 1.0 - 2.0 * r), 3.0);');
  };
  glow.defines = { USE_UV: '' };
  const sprite = new THREE.Sprite(glow);
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  sprite.position.copy(mesh.geometry.boundingSphere!.center);
  sprite.scale.setScalar(Math.min(0.65, mesh.geometry.boundingSphere!.radius * 4));
  mesh.add(sprite);
  return glow;
}

// Only the mesh hierarchy and mutable finishes belong to this instance. Geometry, texture maps,
// and untouched materials belong to the GLB cache (or the comparison viewer).
export function createEnhancedInstance(scene: THREE.Object3D, asset: EnhancedAsset, color?: string, options: Options = {}) {
  const root = new THREE.Group();
  const model = scene.clone(true);
  model.rotateX(Math.PI / 2); // glTF Y up, -Z left -> canonical Z up, Y left
  root.add(model);
  const owned = new Set<THREE.Material>();
  const finishes = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  const paint: { material: THREE.MeshStandardMaterial; dry: number }[] = [];
  const lamps: { material: THREE.MeshStandardMaterial; glow?: THREE.SpriteMaterial }[] = [];
  function finish(source: THREE.Material) {
    if (!(source instanceof THREE.MeshStandardMaterial) || !/^RC_(Paint|Brake|Headlight|Rain)/i.test(source.name)) return source;
    const existing = finishes.get(source);
    if (existing) return existing;
    const material = source.clone();
    owned.add(material);
    finishes.set(source, material);
    if (/^RC_Paint/i.test(source.name)) {
      if (color && !material.map) material.color.set(color);
      material.envMapIntensity = options.reflections ?? material.envMapIntensity;
      paint.push({ material, dry: material.roughness });
    } else {
      // A lamp's emissive factor is only its hue: the lights agent bakes a faint glow into it (Brake 0.12) for its
      // still renders, which at the intensities below would barely tint the lens. Lit, it shines at full colour
      const peak = Math.max(material.emissive.r, material.emissive.g, material.emissive.b);
      if (peak > 0) material.emissive.multiplyScalar(1 / peak);
      else material.emissive.setHex(/^RC_Headlight/i.test(source.name) ? 0xfff3d9 : 0xff1406);
    }
    return material;
  }
  let renderable = false;
  model.traverse(mesh => {
    if (!(mesh instanceof THREE.Mesh)) return;
    if (mesh.geometry.getAttribute('position')?.count >= 3) renderable = true;
    const apply = (source: THREE.Material) => {
      const material = finish(source);
      if (material instanceof THREE.MeshStandardMaterial && /^RC_(Brake|Headlight|Rain)/i.test(material.name)) {
        const glow = options.bloom ? halo(mesh, material) : undefined;
        if (glow) owned.add(glow);
        lamps.push({ material, glow });
      }
      return material;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(apply) : apply(mesh.material);
  });
  if (!renderable) {
    for (const material of owned) material.dispose();
    throw new Error('Car variant has no renderable meshes');
  }
  const phase = { LF: 0, RF: 0, LR: 0, RR: 0 };
  const wheels = CORNERS.flatMap(corner => {
    const data = asset.wheels[corner];
    const front = corner.endsWith('F');
    const steer = model.getObjectByName('RC_' + corner + '_Steer');
    const spin = model.getObjectByName('RC_' + corner + '_Spin');
    if (!asset.rigged || !data || !(data.radius > 0) || !spin || (front && !steer)) return [];
    return [{ corner, front, data, steer, spin, rest: spin.quaternion.clone(), straight: steer?.quaternion.clone() }];
  });
  const rigged = wheels.length === 4;
  const wheelbase = rigged ? Math.abs(wheels[0].data.center[0] - wheels[2].data.center[0]) : 0;

  // Integrate two trailing samples of the actual spokes around the axle. Limit this to
  // detailed LODs. Rotors, tires and the stationary caliper are never copied.
  const trails = wheels.map(({ spin }) => {
    const samples: { pivot: THREE.Group; material: THREE.Material; fraction: number }[] = [];
    if (!rigged || options.blur === false) return samples;
    spin.updateWorldMatrix(true, true);
    const inverse = spin.matrixWorld.clone().invert();
    spin.traverse(mesh => {
      if (!(mesh instanceof THREE.Mesh) || !/^RC_(Rim|Spoke)/i.test(mesh.material.name)) return;
      for (const fraction of [0.33, 0.67]) {
        const material = mesh.material.clone() as THREE.Material;
        material.transparent = true;
        material.depthWrite = false;
        owned.add(material);
        const sample = new THREE.Mesh(mesh.geometry, material);
        sample.matrixAutoUpdate = false;
        sample.matrix.multiplyMatrices(inverse, mesh.matrixWorld);
        const pivot = new THREE.Group();
        pivot.add(sample);
        pivot.visible = false;
        samples.push({ pivot, material, fraction });
      }
    });
    for (const sample of samples) spin.add(sample.pivot);
    return samples;
  });

  function update(input: EnhancedMotion) {
    for (const { material, glow } of lamps) {
      const head = /^RC_Headlight/i.test(material.name);
      const lit = head ? input.headlights : /^RC_Rain/i.test(material.name) ? input.rain : input.brake > 0.03;
      material.emissiveIntensity = lit ? (head ? 5 : 3.5) : input.headlights && !head ? 0.25 : 0;
      if (glow) glow.opacity = lit ? 0.65 : 0;
    }
    for (const { material, dry } of paint) material.roughness = input.rain ? dry * 0.72 : dry;
    if (!rigged) return;
    const curvature = Number.isFinite(input.steering) && wheelbase > 0
      ? Math.tan(THREE.MathUtils.clamp(input.steering!, -0.65, 0.65)) / wheelbase
      : Number.isFinite(input.curvature) ? THREE.MathUtils.clamp(input.curvature, -0.3, 0.3) : 0;
    const moving = input.delta > 0 && input.delta <= 0.5 && Math.abs(input.distance) <= 0.2 + input.delta * 440;
    wheels.forEach(({ corner, front, data, spin, steer, straight, rest }, index) => {
      const lateral = data.center[1];
      const angle = front ? steerAngle(curvature, wheelbase, lateral) : 0;
      if (steer && straight) steer.quaternion.setFromAxisAngle(up, angle).multiply(straight);
      const speed = input.wheelSpeeds?.[corner];
      const radians = !moving ? 0 : speed != null && Math.abs(speed) <= 200
        ? speed * input.delta / data.radius
        : wheelRoll(input.distance, data.radius, lateral, curvature, angle);
      phase[corner] = (phase[corner] + radians) % (2 * Math.PI);
      spin.quaternion.setFromAxisAngle(axle, phase[corner]).multiply(rest);
      const exposure = moving ? radians * Math.min(1, 1 / (90 * input.delta)) : 0;
      const blur = spokeBlur(exposure);
      for (const { pivot, material, fraction } of trails[index]) {
        pivot.visible = blur > 0;
        pivot.rotation.z = exposure * fraction;
        material.opacity = blur * 0.32;
      }
    });
  }
  update({ distance: 0, curvature: 0, delta: 0, brake: 0, headlights: false });
  return { root, update, rigged, phase, dispose() {
    root.removeFromParent();
    for (const material of owned) material.dispose();
    owned.clear();
  } };
}
