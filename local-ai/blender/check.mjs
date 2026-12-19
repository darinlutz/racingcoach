// Node has no ImageBitmap. Decode embedded textures with sharp for this loader smoke test.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Box3, Vector3 } from 'three';

globalThis.self = globalThis;
globalThis.createImageBitmap = async blob => {
  const { data, info } = await sharp(Buffer.from(await blob.arrayBuffer())).ensureAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};
const bytes = await readFile(process.argv[2]);
assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
assert.equal(bytes.readUInt32LE(4), 2);
assert.equal(bytes.readUInt32LE(8), bytes.length);
const doc = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
assert(doc.buffers.every(b => !b.uri) && (doc.images ?? []).every(i => !i.uri));
assert(doc.meshes.every(m => m.primitives.every(p => p.material != null && p.attributes.NORMAL != null)));
const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
scene.updateMatrixWorld();
let triangles = 0;
const materials = new Set();
const vertices = new Map();
scene.traverse(o => {
  if (!o.isMesh) return;
  const { position, normal } = o.geometry.attributes;
  assert.equal(position.count, normal.count);
  triangles += (o.geometry.index ?? position).count / 3;
  const mat = o.material;
  materials.add(mat.name);
  if (mat.map) assert(mat.map.image?.width && o.geometry.attributes.uv);
  const points = new Set();
  for (let i = 0; i < position.count; i++) {
    assert(Math.abs(new Vector3().fromBufferAttribute(normal, i).length() - 1) < .001);
    if (process.argv.includes('--circuit')) assert(normal.getY(i) > 0, 'Inverted track surface');
    const v = new Vector3().fromBufferAttribute(position, i).applyMatrix4(o.matrixWorld);
    assert(v.toArray().every(Number.isFinite));
    points.add(v.toArray().join(','));
  }
  vertices.set(o, points);
});
assert(triangles > 0 && triangles <= 200000);
if (process.argv.includes('--circuit')) {
  const collect = prefix => new Set([...vertices].filter(([obj]) => {
    for (; obj; obj = obj.parent) if (obj.name.startsWith(prefix)) return true;
    return false;
  }).flatMap(([, points]) => [...points]));
  const shared = (a, b) => [...a].filter(p => b.has(p)).length;
  const edges = collect('Edge');
  assert.equal(shared(edges, collect('Raised')), 242);
  assert.equal(shared(edges, collect('Racing')), 242);
  assert.equal(shared(collect('Raised'), collect('Verge')), 121);
  assert.equal(shared(collect('Raised'), collect('Infield')), 121);
  assert.equal(materials.size, 5);
}
console.log(JSON.stringify({ triangles, materials: [...materials],
  sizeXYZ: new Box3().setFromObject(scene).getSize(new Vector3()).toArray() }));
