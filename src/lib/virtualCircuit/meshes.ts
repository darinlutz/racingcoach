// The 3D Virtual Circuit's procedural geometry (docs/virtual-circuit.md): strips that follow the track line (the
// road, curbs, runoff, painted lines, pit lane), walls along it (barriers, fencing) and the terrain around it, as
// plain typed arrays in the circuit's local frame (meters east, north, up). Pure, no three.js: the browser wraps
// them in BufferGeometry (src/components/virtualCircuit/), and scripts/virtual-circuit.test.mjs checks them with node.
//
// Triangles wind counter-clockwise seen from above (normals up); a closed loop repeats its first row at the end with
// the distance carried on, so the texture runs on across the start/finish line without a seam.

import { cornerSign, sideSign, type TrackLine, type TrackSample, type Vec3 } from './centerline.ts';
import type { CornerSide, LapRange } from './types.ts';

export type MeshData = {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  colors?: Float32Array;
};

const wrap = (pct: number) => ((pct % 1) + 1) % 1;

// An offset (m, + left) that can't fold over itself on the inside of a corner: no further in than 90% of the radius
export function safeOffset(curvature: number, offset: number): number {
  if (offset * curvature <= 0) return offset;
  const max = 0.9 / Math.abs(curvature);
  return Math.abs(offset) > max ? Math.sign(offset) * max : offset;
}

// The sample indices a range covers, in order (round the line when to < from), and whether it's the whole loop
export function rangeIndices(line: TrackLine, range?: LapRange): { indices: number[]; closed: boolean } {
  const n = line.samples.length;
  // No range, or one that goes all the way round (0 to 1)
  if (!range || wrap(range.to - range.from) === 0) return { indices: [...Array(n).keys()], closed: true };
  const start = Math.round(wrap(range.from) * n) % n;
  const span = Math.max(1, Math.round(wrap(range.to - range.from) * n));
  return { indices: Array.from({ length: span + 1 }, (_, k) => (start + k) % n), closed: false };
}

// The sign (+1 left) for a side over a range: loop sides from the line's orientation, corner sides from the corner
export function resolveSide(line: TrackLine, side: CornerSide, range: LapRange): 1 | -1 {
  if (side === 'cornerInside' || side === 'cornerOutside') {
    const sign = cornerSign(line, range.from, range.to);
    if (sign === 0) return sideSign(line, side === 'cornerInside' ? 'inside' : 'outside');
    return (side === 'cornerInside' ? sign : -sign) as 1 | -1;
  }
  return sideSign(line, side);
}

export type HeightFn = (x: number, y: number, sample: TrackSample, offset: number) => number;

export type StripOptions = {
  range?: LapRange;
  // Offsets (m, + left of travel) of each column, right to left, for a sample
  columns: (sample: TrackSample) => number[];
  height?: HeightFn; // default the road's own height, banked
  // Meters per texture repeat along and across
  repeatAlong: number;
  repeatAcross: number;
  // Per-vertex color (r, g, b 0-1), e.g. a curb's painted blocks
  color?: (sample: TrackSample, distance: number, column: number) => Vec3;
  // Fade the strip's width in and out over this many meters at a range's ends (pit lane blends)
  taper?: number;
};

export const roadHeight: HeightFn = (_x, _y, sample, offset) => sample.position[2] + Math.tan(sample.bank) * offset;

// A strip along the line
export function buildStrip(line: TrackLine, options: StripOptions): MeshData {
  const { indices: rows, closed } = rangeIndices(line, options.range);
  const height = options.height ?? roadHeight;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  let columnCount = 0;
  let distance = 0;
  const rowCount = rows.length + (closed ? 1 : 0);
  for (let r = 0; r < rowCount; r++) {
    const sample = line.samples[rows[r % rows.length]];
    if (r > 0) {
      const prev = line.samples[rows[(r - 1) % rows.length]];
      distance += Math.hypot(sample.position[0] - prev.position[0], sample.position[1] - prev.position[1]);
    }
    let offsets = options.columns(sample);
    if (options.taper && !closed) {
      const total = (rows.length - 1) * (line.length / line.samples.length);
      const fade = Math.min(1, distance / options.taper, (total - distance) / options.taper);
      const inner = offsets[0];
      offsets = offsets.map((o) => inner + (o - inner) * Math.max(0, fade));
    }
    columnCount = offsets.length;
    offsets.forEach((rawOffset, c) => {
      const offset = safeOffset(sample.curvature, rawOffset);
      const x = sample.position[0] + sample.left[0] * offset;
      const y = sample.position[1] + sample.left[1] * offset;
      positions.push(x, y, height(x, y, sample, offset));
      uvs.push(rawOffset / options.repeatAcross, distance / options.repeatAlong);
      if (options.color) colors.push(...options.color(sample, distance, c));
    });
  }
  const indices: number[] = [];
  for (let r = 0; r < rowCount - 1; r++) {
    for (let c = 0; c < columnCount - 1; c++) {
      const a = r * columnCount + c; // this row, right
      const b = a + 1; // this row, further left
      const d = a + columnCount; // next row
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }
  return finish(positions, uvs, indices, options.color ? colors : undefined);
}

// A wall along the line at an offset: from the ground (height) up `tall` meters, both faces
export function buildWall(
  line: TrackLine,
  range: LapRange | undefined,
  offset: (sample: TrackSample) => number,
  ground: HeightFn,
  tall: number,
  repeatAlong: number
): MeshData {
  const { indices: rows, closed } = rangeIndices(line, range);
  const positions: number[] = [];
  const uvs: number[] = [];
  let distance = 0;
  const rowCount = rows.length + (closed ? 1 : 0);
  for (let r = 0; r < rowCount; r++) {
    const sample = line.samples[rows[r % rows.length]];
    if (r > 0) {
      const prev = line.samples[rows[(r - 1) % rows.length]];
      distance += Math.hypot(sample.position[0] - prev.position[0], sample.position[1] - prev.position[1]);
    }
    const o = safeOffset(sample.curvature, offset(sample));
    const x = sample.position[0] + sample.left[0] * o;
    const y = sample.position[1] + sample.left[1] * o;
    const z = ground(x, y, sample, o);
    positions.push(x, y, z, x, y, z + tall);
    uvs.push(distance / repeatAlong, 0, distance / repeatAlong, 1);
  }
  const indices: number[] = [];
  for (let r = 0; r < rowCount - 1; r++) {
    const a = r * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  return finish(positions, uvs, indices);
}

// Normals from the faces around each vertex
function finish(positions: number[], uvs: number[], indices: number[], colors?: number[]): MeshData {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a];
    const vy = positions[c + 1] - positions[a + 1];
    const vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      normals[v] += nx;
      normals[v + 1] += ny;
      normals[v + 2] += nz;
    }
  }
  for (let v = 0; v < normals.length; v += 3) {
    const l = Math.hypot(normals[v], normals[v + 1], normals[v + 2]);
    if (l === 0) {
      normals[v + 2] = 1; // a vertex only in degenerate triangles: up
      continue;
    }
    normals[v] /= l;
    normals[v + 1] /= l;
    normals[v + 2] /= l;
  }
  return {
    positions: new Float32Array(positions),
    normals,
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
    colors: colors ? new Float32Array(colors) : undefined,
  };
}

// Several meshes as one (fewer draw calls), keeping colors only when every part has them
export function mergeMeshes(parts: MeshData[]): MeshData {
  const total = parts.reduce((sum, p) => sum + p.positions.length, 0);
  const indexTotal = parts.reduce((sum, p) => sum + p.indices.length, 0);
  const withColors = parts.length > 0 && parts.every((p) => p.colors);
  const out: MeshData = {
    positions: new Float32Array(total),
    normals: new Float32Array(total),
    uvs: new Float32Array((total / 3) * 2),
    indices: new Uint32Array(indexTotal),
    colors: withColors ? new Float32Array(total) : undefined,
  };
  let v = 0;
  let i = 0;
  for (const p of parts) {
    out.positions.set(p.positions, v * 3);
    out.normals.set(p.normals, v * 3);
    out.uvs.set(p.uvs, v * 2);
    if (out.colors && p.colors) out.colors.set(p.colors, v * 3);
    for (let k = 0; k < p.indices.length; k++) out.indices[i + k] = p.indices[k] + v;
    v += p.positions.length / 3;
    i += p.indices.length;
  }
  return out;
}

export const triangleCount = (mesh: MeshData) => mesh.indices.length / 3;
