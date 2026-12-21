// The 3D Virtual Circuit's surface textures (docs/virtual-circuit.md): asphalt, pit lane asphalt, grass, gravel,
// concrete and dirt, made here from seeded noise rather than downloaded, so they're original (no licence to track)
// and cost no storage. Each is seamless (the noise lattice wraps), so a road repeats it without a visible seam, and
// comes with a roughness map and a tangent-space normal map from the same height field. Pure, no imports, so
// scripts/virtual-circuit.test.mjs runs it with node; the browser turns the bytes into three.js DataTextures
// (src/components/virtualCircuit/materials.ts).
//
// First drafted by a local model (qwen3-coder:30b through the OpenCode subagents), then reworked: stronger normals,
// patches and stones, no lexical declarations in switch cases.

export type SurfaceTextureKind = 'asphalt' | 'pitAsphalt' | 'grass' | 'gravel' | 'concrete' | 'dirt';
export const SURFACE_TEXTURE_KINDS: SurfaceTextureKind[] = ['asphalt', 'pitAsphalt', 'grass', 'gravel', 'concrete', 'dirt'];

// RGBA bytes, size × size; roughness has the same value in R, G and B; normal is tangent space (x, y, z from -1..1 to 0..255)
export type SurfaceTexture = { size: number; albedo: Uint8ClampedArray; roughness: Uint8ClampedArray; normal: Uint8ClampedArray };

// The standard mulberry32 generator: [0, 1), the same sequence for the same seed
export function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Value noise on a size × size grid with `period` lattice cells per side, quintic interpolation; the lattice wraps,
// so pixel 0 continues pixel size - 1. Values 0..1
export function tileableNoise(size: number, period: number, seed: number): Float32Array {
  const cells = Math.max(1, Math.round(period));
  const rng = mulberry32(seed);
  const lattice = new Float32Array(cells * cells);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rng();
  const out = new Float32Array(size * size);
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells;
    const y0 = Math.floor(fy) % cells;
    const y1 = (y0 + 1) % cells;
    const v = fade(fy - Math.floor(fy));
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells;
      const x0 = Math.floor(fx) % cells;
      const x1 = (x0 + 1) % cells;
      const u = fade(fx - Math.floor(fx));
      const a = lattice[y0 * cells + x0] + (lattice[y0 * cells + x1] - lattice[y0 * cells + x0]) * u;
      const b = lattice[y1 * cells + x0] + (lattice[y1 * cells + x1] - lattice[y1 * cells + x0]) * u;
      out[y * size + x] = a + (b - a) * v;
    }
  }
  return out;
}

// Octaves of tileableNoise (each twice the lattice, half the amplitude), normalized to 0..1
export function fbm(size: number, seed: number, octaves: number, basePeriod: number): Float32Array {
  const out = new Float32Array(size * size);
  let amplitude = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const period = Math.min(basePeriod * 2 ** o, size);
    const layer = tileableNoise(size, period, seed * 131 + o * 7919);
    for (let i = 0; i < out.length; i++) out[i] += layer[i] * amplitude;
    total += amplitude;
    amplitude /= 2;
  }
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < out.length; i++) {
    out[i] /= total;
    min = Math.min(min, out[i]);
    max = Math.max(max, out[i]);
  }
  const span = max - min || 1;
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - min) / span;
  return out;
}

// Round blobs scattered with wrap-around (stones in gravel, aggregate in asphalt): a height field 0..1
function blobs(size: number, seed: number, count: number, minRadius: number, maxRadius: number): Float32Array {
  const out = new Float32Array(size * size);
  const rng = mulberry32(seed);
  for (let n = 0; n < count; n++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const r = minRadius + rng() * (maxRadius - minRadius);
    const h = 0.4 + rng() * 0.6;
    const reach = Math.ceil(r);
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const d = Math.hypot(dx, dy) / r;
        if (d >= 1) continue;
        const x = (((Math.floor(cx) + dx) % size) + size) % size;
        const y = (((Math.floor(cy) + dy) % size) + size) % size;
        const i = y * size + x;
        out[i] = Math.max(out[i], h * Math.sqrt(1 - d * d));
      }
    }
  }
  return out;
}

type Recipe = {
  base: [number, number, number];
  // albedo = base + tone * (large - 0.5) + grain * (fine - 0.5), per channel weights
  tone: [number, number, number];
  grain: [number, number, number];
  roughness: number;
  roughnessGrain: number;
  // How much the height field bends the normals
  bump: number;
};

const RECIPES: Record<SurfaceTextureKind, Recipe> = {
  asphalt: { base: [50, 52, 56], tone: [10, 10, 11], grain: [46, 46, 48], roughness: 214, roughnessGrain: 34, bump: 2.2 },
  pitAsphalt: { base: [66, 68, 75], tone: [8, 8, 9], grain: [30, 30, 32], roughness: 192, roughnessGrain: 22, bump: 1.4 },
  grass: { base: [60, 102, 42], tone: [26, 30, 10], grain: [24, 34, 16], roughness: 240, roughnessGrain: 14, bump: 2.6 },
  gravel: { base: [164, 146, 114], tone: [16, 14, 12], grain: [70, 64, 54], roughness: 248, roughnessGrain: 8, bump: 5 },
  concrete: { base: [156, 156, 150], tone: [14, 14, 13], grain: [18, 18, 17], roughness: 214, roughnessGrain: 18, bump: 1 },
  dirt: { base: [110, 83, 58], tone: [26, 20, 14], grain: [30, 24, 18], roughness: 244, roughnessGrain: 10, bump: 2.4 },
};

// A surface texture; size a power of two from 16 to 2048. The same kind, size and seed always give the same bytes
export function generateSurfaceTexture(kind: SurfaceTextureKind, size: number, seed = 1): SurfaceTexture {
  if (!Number.isInteger(size) || size < 16 || size > 2048 || (size & (size - 1)) !== 0) {
    throw new RangeError('size must be a power of two from 16 to 2048');
  }
  const recipe = RECIPES[kind];
  if (!recipe) throw new RangeError(`unknown surface ${kind}`);
  const kindSeed = seed * 1009 + SURFACE_TEXTURE_KINDS.indexOf(kind) * 97;
  const large = fbm(size, kindSeed, 4, 2);
  const fine = fbm(size, kindSeed + 1, 3, Math.max(4, size / 16));
  const scale = size / 256;
  // The height field the normals come from, and the fine grain the colors use
  const height = new Float32Array(size * size);
  const grain = new Float32Array(size * size);
  if (kind === 'gravel') {
    const stones = blobs(size, kindSeed + 2, Math.round(1400 * scale * scale), 1.2 * scale, 3.2 * scale);
    for (let i = 0; i < height.length; i++) {
      height[i] = stones[i] * 0.8 + fine[i] * 0.2;
      grain[i] = stones[i] > 0 ? stones[i] : fine[i] * 0.4;
    }
  } else if (kind === 'asphalt' || kind === 'pitAsphalt') {
    const rng = mulberry32(kindSeed + 3);
    const chips = blobs(size, kindSeed + 4, Math.round(2600 * scale * scale), 0.5 * scale, 1.3 * scale);
    for (let i = 0; i < height.length; i++) {
      // Aggregate: bright and dark single chips over the fine grain
      const speckle = rng() < 0.06 ? (rng() < 0.5 ? 0.9 : 0.05) : fine[i];
      grain[i] = chips[i] > 0 ? 0.5 + (chips[i] - 0.5) * 0.9 : speckle;
      height[i] = chips[i] * 0.7 + fine[i] * 0.3;
    }
  } else if (kind === 'grass') {
    const blades = tileableNoise(size, size / 2, kindSeed + 5);
    for (let i = 0; i < height.length; i++) {
      grain[i] = blades[i] * 0.6 + fine[i] * 0.4;
      height[i] = blades[i] * 0.7 + fine[i] * 0.3;
    }
  } else {
    for (let i = 0; i < height.length; i++) {
      grain[i] = fine[i];
      height[i] = fine[i] * 0.8 + large[i] * 0.2;
    }
  }

  const albedo = new Uint8ClampedArray(size * size * 4);
  const roughness = new Uint8ClampedArray(size * size * 4);
  const normal = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    for (let c = 0; c < 3; c++) {
      albedo[o + c] = recipe.base[c] + recipe.tone[c] * (large[i] - 0.5) + recipe.grain[c] * (grain[i] - 0.5);
    }
    if (kind === 'grass') {
      // Yellow-green and dark-green patches
      const patch = large[i];
      albedo[o] += patch > 0.65 ? (patch - 0.65) * 70 : 0;
      albedo[o + 2] -= patch < 0.35 ? (0.35 - patch) * 30 : 0;
    }
    albedo[o + 3] = 255;
    const r = recipe.roughness + recipe.roughnessGrain * (grain[i] - 0.5);
    roughness[o] = roughness[o + 1] = roughness[o + 2] = r;
    roughness[o + 3] = 255;
  }
  // Central differences that wrap round the edges, so the normals tile too
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = (xx: number, yy: number) => height[(((yy + size) % size) * size) + ((xx + size) % size)];
      const dx = (at(x + 1, y) - at(x - 1, y)) * recipe.bump;
      const dy = (at(x, y + 1) - at(x, y - 1)) * recipe.bump;
      const length = Math.hypot(dx, dy, 1);
      const o = (y * size + x) * 4;
      normal[o] = (-dx / length) * 127.5 + 127.5;
      normal[o + 1] = (-dy / length) * 127.5 + 127.5;
      normal[o + 2] = (1 / length) * 127.5 + 127.5;
      normal[o + 3] = 255;
    }
  }
  return { size, albedo, roughness, normal };
}
