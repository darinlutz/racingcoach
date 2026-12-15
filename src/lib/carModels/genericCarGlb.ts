// The generic GT3-style car (carModel3d.ts, Lap Compare's focus area 3D view) as a GLB, for viewers that load cars as
// glTF (3D Track Analysis's Cesium viewer) when a lap's car has no approved model of its own. Built in the browser from
// the same meshes, so it needs no file, upload or download: the body, details, lights and four wheels in one mesh, with
// vertex colors (the body white, so a viewer's tint paints it the lap's color), in the canonical car frame (meters, +X
// forward, +Y left, +Z up, on the ground under the car's middle), so its normalization is the identity.

import { BRAKE_LIGHT_MESH, CAR_BODY_MESH, CAR_DETAIL_MESH, HEADLIGHT_MESH, WHEEL_MESH, WHEEL_RADIUS, WHEELS } from '../carModel3d.ts';
import type { Mesh } from '../mesh3d.ts';
import { buildGlb } from './glb.ts';

type Part = { mesh: Mesh; at: [number, number, number] };

export function genericCarGlb(): Uint8Array {
  const parts: Part[] = [
    { mesh: CAR_BODY_MESH, at: [0, 0, 0] },
    { mesh: CAR_DETAIL_MESH, at: [0, 0, 0] },
    { mesh: HEADLIGHT_MESH, at: [0, 0, 0] },
    { mesh: BRAKE_LIGHT_MESH, at: [0, 0, 0] },
    ...WHEELS.map(({ x, y }): Part => ({ mesh: WHEEL_MESH, at: [x, y, WHEEL_RADIUS] })),
  ];
  const count = parts.reduce((n, p) => n + p.mesh.attributes.positions.value.length / 3, 0);
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  let offset = 0;
  for (const { mesh, at } of parts) {
    const { positions: p, normals: n, colors: c } = mesh.attributes;
    for (let i = 0; i < p.value.length; i += 3) {
      positions[offset + i] = p.value[i] + at[0];
      positions[offset + i + 1] = p.value[i + 1] + at[1];
      positions[offset + i + 2] = p.value[i + 2] + at[2];
    }
    normals.set(n.value, offset);
    colors.set(c.value, offset);
    offset += p.value.length;
  }
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], positions[i + k]);
      max[k] = Math.max(max[k], positions[i + k]);
    }
  }
  const bytes = positions.byteLength;
  const bin = new Uint8Array(bytes * 3);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(normals.buffer), bytes);
  bin.set(new Uint8Array(colors.buffer), bytes * 2);
  const view = (i: number) => ({ buffer: 0, byteOffset: bytes * i, byteLength: bytes, target: 34962 });
  const accessor = (i: number, extra: object = {}) => ({ bufferView: i, componentType: 5126, count, type: 'VEC3', ...extra });
  const json = {
    asset: { version: '2.0', generator: 'RacingCoach generic car' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'generic-car' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, material: 0, mode: 4 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.1, roughnessFactor: 0.55 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [view(0), view(1), view(2)],
    accessors: [accessor(0, { min, max }), accessor(1), accessor(2)],
  };
  return buildGlb(json, bin);
}

let url: string | null = null;
// One blob URL for the page, made on first use
export function genericCarUrl(): string {
  if (!url) url = URL.createObjectURL(new Blob([genericCarGlb() as BlobPart], { type: 'model/gltf-binary' }));
  return url;
}
