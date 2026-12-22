// The driver's colour on a textured car's bodywork (docs/car-models.md, Driver colours on textured cars). A generated
// car's paint, livery and decals are one texture, so a plain colour can't be set: instead the texture's body colour
// (its most common saturated hue) is swapped for the driver's in the shader, keeping each texel's shading, and the
// livery, numbers and decals (other hues, black, white, grey) as they are. Pure: no DOM or three.js.

export type Hsv = { h: number; s: number; v: number }; // each 0-1, in sRGB

// The least share of a texture's saturated texels in one hue for it to count as the body colour
const MIN_SHARE = 0.15;
const BINS = 36;
export const HUE_TOLERANCE = 0.045; // full swap within this of the body's hue, none beyond twice it

export function rgbToHsv(r: number, g: number, b: number): Hsv {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d + 6) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return { h, s: max > 0 ? d / max : 0, v: max };
}

export function hexToHsv(hex: string): Hsv | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return rgbToHsv((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255);
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

// The body colour of an RGBA image (sRGB bytes), or null when no hue holds MIN_SHARE of its saturated texels (a car
// painted black, white or grey, or in many colours, whose body can't be told from its livery)
export function dominantHue(rgba: ArrayLike<number>): Hsv | null {
  const texels: Hsv[] = [];
  const bins = new Array<number>(BINS).fill(0);
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    const c = rgbToHsv(rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255);
    if (c.s < 0.35 || c.v < 0.15) continue;
    texels.push(c);
    bins[Math.floor(c.h * BINS) % BINS]++;
  }
  if (!texels.length) return null;
  // A hue near a bin's edge splits across two, so each bin is counted with its neighbours
  let best = 0, bestCount = -1;
  for (let i = 0; i < BINS; i++) {
    const count = bins[(i + BINS - 1) % BINS] + bins[i] + bins[(i + 1) % BINS];
    if (count > bestCount) { best = i; bestCount = count; }
  }
  if (bestCount < MIN_SHARE * texels.length) return null;
  const centre = (best + 0.5) / BINS;
  const near = texels.filter(c => hueDistance(c.h, centre) <= 1.5 / BINS);
  // The mean hue about the centre, so a hue on either side of red's 0/1 seam averages right
  const h = (centre + near.reduce((sum, c) => sum + signedHue(c.h - centre), 0) / near.length + 1) % 1;
  return { h, s: median(near.map(c => c.s)), v: median(near.map(c => c.v)) };
}

const signedHue = (d: number) => ((d + 1.5) % 1) - 0.5;
export const hueDistance = (a: number, b: number) => Math.abs(signedHue(a - b));

// What the shader does to one texel (sRGB, 0-1), for tests and as its reference: how much of it is body colour, and
// the colour it becomes
export function swapTexel(texel: Hsv, body: Hsv, target: Hsv): { weight: number; color: Hsv } {
  const smooth = (e0: number, e1: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const weight = (1 - smooth(HUE_TOLERANCE, 2 * HUE_TOLERANCE, hueDistance(texel.h, body.h)))
    * smooth(body.s * 0.45, body.s * 0.7, texel.s) * smooth(0.06, 0.14, texel.v);
  return { weight, color: { h: target.h, s: target.s, v: Math.min(1, target.v * texel.v / Math.max(body.v, 1e-3)) } };
}

// GLSL for three.js' MeshStandardMaterial, after its map is sampled: the same as swapTexel, in sRGB
export const HUE_SWAP_UNIFORMS = 'uniform vec3 rcBody; uniform vec3 rcTarget;';
export const HUE_SWAP_FUNCTIONS = `
vec3 rcRgbToHsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 rcHsvToRgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}`;
export const HUE_SWAP_FRAGMENT = `
{
  vec3 rcSrgb = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(1.0 / 2.2));
  vec3 rcHsv = rcRgbToHsv(rcSrgb);
  float rcD = abs(rcHsv.x - rcBody.x);
  rcD = min(rcD, 1.0 - rcD);
  float rcW = (1.0 - smoothstep(${HUE_TOLERANCE.toFixed(3)}, ${(2 * HUE_TOLERANCE).toFixed(3)}, rcD))
    * smoothstep(rcBody.y * 0.45, rcBody.y * 0.7, rcHsv.y) * smoothstep(0.06, 0.14, rcHsv.z);
  vec3 rcNew = rcHsvToRgb(vec3(rcTarget.x, rcTarget.y, min(1.0, rcTarget.z * rcHsv.z / max(rcBody.z, 1e-3))));
  diffuseColor.rgb = mix(diffuseColor.rgb, pow(rcNew, vec3(2.2)), rcW);
}`;

// Session cars sharing a model: a car is repainted only when another car in the session has the same one, so a lone
// car keeps its own livery colour
export function sharedModelKeys(cars: { carKey: string | null; carName: string | null }[]): Set<string> {
  const counts = new Map<string, number>();
  for (const car of cars) {
    const key = modelKey(car);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, n]) => n > 1).map(([key]) => key));
}
export function modelKey(car: { carKey: string | null; carName: string | null }): string | null {
  if (car.carKey) return 'key:' + car.carKey.toLowerCase();
  if (car.carName) return 'name:' + car.carName.trim().toLowerCase();
  return null;
}
