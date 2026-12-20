// The 3D Virtual Circuit's land (docs/virtual-circuit.md): a height grid around the circuit, made from the road's own
// altitudes (iRacing's Alt along the outline, the only measured heights RacingCoach has): flat just under the road and
// its shoulders, then easing towards a smooth surface carried outward from the track's heights, so hills the road
// climbs carry on beside it. With mode 'decorated' gentle undulation is added well away from the road; it's decorative,
// never measured, and the diagnostics say so. A future 'heightmap' mode (a USGS 3DEP DEM, see the docs) replaces the
// outward surface without changing anything that samples heightAt. Pure; tested by scripts/virtual-circuit.test.mjs.

import type { TrackLine } from './centerline.ts';
import type { MeshData } from './meshes.ts';
import { mulberry32 } from './proceduralTextures.ts';
import type { TerrainDef } from './types.ts';
import type { ProjectedLandscape } from './landscape.ts';

// Nearest track sample to a point, quickly: samples bucketed on a grid
export type TrackIndex = {
  nearest: (x: number, y: number, maxDistance?: number) => { index: number; distance: number; offset: number } | null;
};

const BUCKET = 25;

export function trackIndex(line: TrackLine): TrackIndex {
  // Numeric buckets over the line's extent (plus a ring), each the samples in it
  const pad = BUCKET * 2;
  const minX = line.bounds.minX - pad;
  const minY = line.bounds.minY - pad;
  const cols = Math.ceil((line.bounds.maxX + pad - minX) / BUCKET) + 1;
  const rows = Math.ceil((line.bounds.maxY + pad - minY) / BUCKET) + 1;
  const buckets: number[][] = Array.from({ length: cols * rows }, () => []);
  line.samples.forEach((sample, i) => {
    const c = Math.floor((sample.position[0] - minX) / BUCKET);
    const r = Math.floor((sample.position[1] - minY) / BUCKET);
    buckets[r * cols + c].push(i);
  });
  const xs = Float64Array.from(line.samples, (s) => s.position[0]);
  const ys = Float64Array.from(line.samples, (s) => s.position[1]);
  return {
    nearest(x, y, maxDistance = 5000) {
      const bx = Math.floor((x - minX) / BUCKET);
      const by = Math.floor((y - minY) / BUCKET);
      // Rings start where the point's bucket is, or the nearest bucket inside the grid
      const outside = Math.max(0, -bx, bx - (cols - 1), -by, by - (rows - 1));
      let best = -1;
      let bestD2 = Infinity;
      const maxRing = Math.ceil(maxDistance / BUCKET) + 1;
      for (let ring = outside; ring <= maxRing; ring++) {
        // Once something is found, one more ring can still hold something nearer
        if (best >= 0 && (ring - 1) * BUCKET > Math.sqrt(bestD2)) break;
        for (let dy = -ring; dy <= ring; dy++) {
          const r = by + dy;
          if (r < 0 || r >= rows) continue;
          const edge = Math.abs(dy) === ring;
          for (let dx = -ring; dx <= ring; dx += edge ? 1 : 2 * ring || 1) {
            const c = bx + dx;
            if (c < 0 || c >= cols) continue;
            for (const i of buckets[r * cols + c]) {
              const d2 = (xs[i] - x) ** 2 + (ys[i] - y) ** 2;
              if (d2 < bestD2) {
                bestD2 = d2;
                best = i;
              }
            }
          }
        }
      }
      if (best < 0 || bestD2 > maxDistance * maxDistance) return null;
      const s = line.samples[best];
      const offset = (x - s.position[0]) * s.left[0] + (y - s.position[1]) * s.left[1];
      return { index: best, distance: Math.sqrt(bestD2), offset };
    },
  };
}

export type TerrainField = {
  landscape?: ProjectedLandscape | null;
  minX: number;
  minY: number;
  cell: number;
  cols: number; // vertices across (east)
  rows: number; // vertices down (north)
  heights: Float32Array; // row-major, row 0 the south edge
  // Meters from the nearest road sample to each vertex (for scenery and the road corridor)
  roadDistance: Float32Array;
  heightAt: (x: number, y: number) => number;
};

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

// Meters beyond the road's edge that stay flat just under it
export const SHOULDER = 6;
// Where the land has eased fully to the outward surface
const BLEND = 70;
// How far below the road surface the flat corridor sits, so the road never flickers against it
export const UNDER_ROAD = 0.06;

export function horizonHeight(field: TerrainField) {
  return field.heights.reduce((lowest, height) => Math.min(lowest, height), Infinity) - 0.5;
}

// A periodic-free smooth noise for decorative undulation: a few seeded sine waves
function undulation(seed: number): (x: number, y: number) => number {
  const rng = mulberry32(seed);
  const waves = Array.from({ length: 6 }, (_, k) => ({
    angle: rng() * Math.PI * 2,
    wavelength: 180 + rng() * 420 / (1 + k * 0.4),
    phase: rng() * Math.PI * 2,
    weight: 1 / (1 + k * 0.6),
  }));
  const total = waves.reduce((sum, w) => sum + w.weight, 0);
  return (x, y) =>
    waves.reduce((sum, w) => sum + w.weight * Math.sin(((x * Math.cos(w.angle) + y * Math.sin(w.angle)) / w.wavelength) * Math.PI * 2 + w.phase), 0) / total;
}

export function buildTerrainField(line: TrackLine, terrain: TerrainDef, cell: number, index = trackIndex(line), seed = 7, landscape?: ProjectedLandscape | null): TerrainField {
  const margin = Math.max(50, terrain.margin);
  const minX = Math.floor((line.bounds.minX - margin) / cell) * cell;
  const minY = Math.floor((line.bounds.minY - margin) / cell) * cell;
  const cols = Math.ceil((line.bounds.maxX + margin - minX) / cell) + 1;
  const rows = Math.ceil((line.bounds.maxY + margin - minY) / cell) + 1;

  // The outward surface: inverse-distance weights of every ~12 m of track on a coarse grid, then bilinear
  const coarseCell = 50;
  const coarseCols = Math.ceil(((cols - 1) * cell) / coarseCell) + 1;
  const coarseRows = Math.ceil(((rows - 1) * cell) / coarseCell) + 1;
  const stride = Math.max(1, Math.round(12 / (line.length / line.samples.length)));
  const anchors = line.samples.filter((_, i) => i % stride === 0).map((s) => s.position);
  const coarse = new Float32Array(coarseCols * coarseRows);
  // And how far each coarse point is from the track, for land beyond where the exact search goes
  const coarseDistance = new Float32Array(coarseCols * coarseRows);
  for (let r = 0; r < coarseRows; r++) {
    for (let c = 0; c < coarseCols; c++) {
      const x = minX + c * coarseCell;
      const y = minY + r * coarseCell;
      let sum = 0;
      let weights = 0;
      let nearest = Infinity;
      for (const p of anchors) {
        const d2 = (p[0] - x) ** 2 + (p[1] - y) ** 2;
        const w = 1 / ((d2 + 900) * Math.sqrt(d2 + 900));
        sum += w * p[2];
        weights += w;
        if (d2 < nearest) nearest = d2;
      }
      coarse[r * coarseCols + c] = sum / weights;
      coarseDistance[r * coarseCols + c] = Math.sqrt(nearest);
    }
  }
  const bilinear = (grid: Float32Array, x: number, y: number) => {
    const fx = Math.min(Math.max((x - minX) / coarseCell, 0), coarseCols - 1.0001);
    const fy = Math.min(Math.max((y - minY) / coarseCell, 0), coarseRows - 1.0001);
    const c = Math.floor(fx);
    const r = Math.floor(fy);
    const tx = fx - c;
    const ty = fy - r;
    const at = (cc: number, rr: number) => grid[rr * coarseCols + cc];
    return (at(c, r) * (1 - tx) + at(c + 1, r) * tx) * (1 - ty) + (at(c, r + 1) * (1 - tx) + at(c + 1, r + 1) * tx) * ty;
  };
  // Recover local relief from the elevation grid relative to the surrounding hillside.
  // Keep the decorative enhancement bounded, and blend it out across the road corridor below.
  const detail = terrain.detail ?? 0;
  const elevation = landscape?.heightAt;
  function outward(x: number, y: number) {
    if (!elevation) return bilinear(coarse, x, y);
    const height = elevation(x, y);
    if (!detail) return height;
    const surrounding = (elevation(x - 32, y) + elevation(x + 32, y) + elevation(x, y - 32) + elevation(x, y + 32)) / 4;
    return height + detail * Math.max(-1, Math.min(1, (height - surrounding) * 0.3));
  }
  // The exact search only where the road shapes the land; further out the coarse distance is plenty
  const searchTo = SHOULDER + BLEND + 40 + cell;
  // Samples each way a corridor vertex takes the lowest road height over, so the land between grid points (straight
  // lines) never rises through a road that dips between them
  const sampleStep = line.length / line.samples.length;
  const reach = Math.max(1, Math.ceil(cell / sampleStep));
  const decorate = !landscape && terrain.mode === 'decorated' && terrain.undulation > 0 ? undulation(seed) : null;

  const heights = new Float32Array(cols * rows);
  const roadDistance = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = minX + c * cell;
      const y = minY + r * cell;
      const i = r * cols + c;
      const near = index.nearest(x, y, searchTo);
      if (!near) {
        const far = Math.max(searchTo, bilinear(coarseDistance, x, y));
        roadDistance[i] = far;
        heights[i] = outward(x, y) + (decorate ? decorate(x, y) * terrain.undulation * smoothstep(SHOULDER + 30, SHOULDER + 320, far) : 0);
        continue;
      }
      const sample = line.samples[near.index];
      const edge = sample.width / 2;
      const beyond = Math.max(0, near.distance - edge);
      roadDistance[i] = beyond;
      let lowest = sample.position[2] + Math.tan(sample.bank) * Math.max(-edge, Math.min(edge, near.offset));
      if (beyond < SHOULDER + cell * (landscape ? 2 : 1)) {
        const n = line.samples.length;
        for (let k = -reach; k <= reach; k++) {
          const nearby = line.samples[(near.index + k + n) % n];
          const lateral = (x - nearby.position[0]) * nearby.left[0] + (y - nearby.position[1]) * nearby.left[1];
          lowest = Math.min(lowest, nearby.position[2] + Math.tan(nearby.bank) * lateral);
        }
      }
      const roadLevel = lowest - UNDER_ROAD;
      // On a baked landscape the land can climb steeply (a stadium bowl, a banked oval's berm): with coarse cells one
      // triangle would reach from road level over the edge, so the climb starts a cell further out
      const t = landscape ? smoothstep(SHOULDER + cell, Math.max(28, cell * 3) + cell, beyond) : smoothstep(SHOULDER, SHOULDER + BLEND, beyond);
      let h = roadLevel + (outward(x, y) - roadLevel) * t;
      if (decorate) h += decorate(x, y) * terrain.undulation * smoothstep(SHOULDER + 30, SHOULDER + 320, beyond);
      heights[i] = h;
    }
  }
  const heightAt = (x: number, y: number) => {
    const fx = Math.min(Math.max((x - minX) / cell, 0), cols - 1.0001);
    const fy = Math.min(Math.max((y - minY) / cell, 0), rows - 1.0001);
    const c = Math.floor(fx);
    const r = Math.floor(fy);
    const tx = fx - c;
    const ty = fy - r;
    // The same split as the mesh's triangles (lower-left to upper-right), so draped things sit on what's drawn
    const h00 = heights[r * cols + c];
    const h10 = heights[r * cols + c + 1];
    const h01 = heights[(r + 1) * cols + c];
    const h11 = heights[(r + 1) * cols + c + 1];
    return tx >= ty ? h00 + (h10 - h00) * tx + (h11 - h10) * ty : h00 + (h11 - h01) * tx + (h01 - h00) * ty;
  };
  return { minX, minY, cell, cols, rows, heights, roadDistance, heightAt, landscape };
}

// The grid as a mesh, texture coordinates in meters / repeat, and a gentle color variation so the grass doesn't
// look tiled
export function terrainMesh(field: TerrainField, repeat: number, seed = 11): MeshData {
  const { cols, rows, cell, minX, minY, heights } = field;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const colors = new Float32Array(cols * rows * 3);
  const tint = undulation(seed);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const x = minX + c * cell;
      const y = minY + r * cell;
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = heights[i];
      uvs[i * 2] = x / repeat;
      uvs[i * 2 + 1] = y / repeat;
      const v = tint(x * 2.3, y * 2.3);
      // Mown near the track, longer and darker further out
      const mown = smoothstep(80, 10, field.roadDistance[i]);
      const stripe = mown * Math.sin((x * 0.82 + y * 0.57) * Math.PI / 17) * 0.085;
      colors[i * 3] = 0.89 + v * 0.16 + mown * 0.08 + stripe;
      colors[i * 3 + 1] = 0.88 + v * 0.12 + mown * 0.13 + stripe;
      colors[i * 3 + 2] = 0.82 + v * 0.1 + stripe;
    }
  }
  const indices = new Uint32Array((cols - 1) * (rows - 1) * 6);
  let k = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      // Split lower-left to upper-right, as heightAt assumes; counter-clockwise from above
      indices.set([a, b, e, a, e, d], k);
      k += 6;
    }
  }
  const normals = new Float32Array(cols * rows * 3);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const h = (cc: number, rr: number) => heights[Math.min(Math.max(rr, 0), rows - 1) * cols + Math.min(Math.max(cc, 0), cols - 1)];
      const dx = (h(c + 1, r) - h(c - 1, r)) / (2 * cell);
      const dy = (h(c, r + 1) - h(c, r - 1)) / (2 * cell);
      const l = Math.hypot(dx, dy, 1);
      const i = (r * cols + c) * 3;
      normals[i] = -dx / l;
      normals[i + 1] = -dy / l;
      normals[i + 2] = 1 / l;
      const bank = smoothstep(0.12, 0.5, Math.hypot(dx, dy));
      colors[i] *= 1 + bank * 0.44;
      colors[i + 1] *= 1 - bank * 0.29;
      colors[i + 2] *= 1 - bank * 0.18;
    }
  }
  return { positions, normals, uvs, indices, colors };
}

// The last guarantee that no road vertex is under the land: where one is (coarse cells between sections of a course
// at different heights, or a steep bank beside the road), the four grid points round it are lowered to just under it
export function sinkUnderRoad(field: TerrainField, positions: ArrayLike<number>) {
  const { minX, minY, cell, cols, rows, heights } = field;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2] - UNDER_ROAD;
    if (field.heightAt(x, y) <= z) continue;
    const c = Math.min(Math.max(Math.floor((x - minX) / cell), 0), cols - 2);
    const r = Math.min(Math.max(Math.floor((y - minY) / cell), 0), rows - 2);
    for (const k of [r * cols + c, r * cols + c + 1, (r + 1) * cols + c, (r + 1) * cols + c + 1]) heights[k] = Math.min(heights[k], z);
  }
}
