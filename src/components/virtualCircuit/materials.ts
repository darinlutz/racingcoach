'use client';

import { DEFAULT_CURB_COLORS } from '@/lib/virtualCircuit/curbColors';
import * as THREE from 'three';
import { generateSurfaceTexture, type SurfaceTextureKind } from '@/lib/virtualCircuit/proceduralTextures';
import type { BarrierKind, SurfaceKind } from '@/lib/virtualCircuit/types';

// The 3D Virtual Circuit's materials (docs/virtual-circuit.md): physically based, from textures made in the browser
// (proceduralTextures.ts, so nothing is downloaded and there's no licence to track), plus the painted curbs,
// start/finish checker, fencing and tire walls drawn on small canvases. One set per graphics quality, shared by every
// mesh and disposed of together (disposeMaterials) when the tab goes, so GPU memory is given back.
//
// Layers on the road are drawn over it with polygon offsets rather than lifted far above it, so nothing floats.

export type MaterialSet = {
  road: THREE.MeshStandardMaterial;
  // A dirt oval's or rallycross course's racing surface
  dirtRoad: THREE.MeshStandardMaterial;
  surfaces: Record<SurfaceKind, THREE.MeshStandardMaterial>;
  terrain: THREE.MeshStandardMaterial;
  aerial: { value: THREE.Texture | null };
  region: { value: THREE.Texture | null };
  regionBounds: { value: THREE.Vector4 };
  paint: THREE.MeshStandardMaterial;
  curb: THREE.MeshStandardMaterial;
  checker: THREE.MeshStandardMaterial;
  barriers: Record<BarrierKind, THREE.MeshStandardMaterial>;
  // The weather's uniforms, shared by every wet-capable material (weather.ts): set each frame, never recompiled
  wet: WetUniforms;
  dispose: () => void;
};

export type WetUniforms = {
  uWet: { value: number };
  uPuddles: { value: number };
  uDryLine: { value: number };
  uRain: { value: number };
  uTime: { value: number };
};

// Wet surfaces (docs/virtual-circuit.md, Weather), added to the standard material's own shader. Every kind darkens
// and turns glossier with uWet. Asphalt ('road') also gets standing water: puddles where fixed noise over the ground
// passes a threshold that falls as uPuddles rises, off the rubbered racing line first (the road's vertex color is darker
// on the line), a drier racing line with uDryLine, and rain rings on the puddles while it rains. Puddles are mirror
// smooth and flat, so they show the sky's reflections. A few dozen instructions a pixel: no extra pass or texture
const WET_VERTEX = 'varying vec3 vWetWorld;\n';
const WET_FRAGMENT_PARS = `
uniform float uWet; uniform float uPuddles; uniform float uDryLine; uniform float uRain; uniform float uTime;
varying vec3 vWetWorld;
float wetHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float wetNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(wetHash(i), wetHash(i + vec2(1.0, 0.0)), u.x), mix(wetHash(i + vec2(0.0, 1.0)), wetHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
`;
const WET_FRAGMENT = `
#include <normal_fragment_maps>
if (uWet > 0.001) {
  vec2 ground = vWetWorld.xz;
  #ifdef WET_ROAD
    float offLine = 1.0;
    #ifdef USE_COLOR
      offLine = smoothstep(0.78, 0.97, vColor.r);
    #endif
    float wet = uWet * (1.0 - uDryLine * (1.0 - offLine));
    float n = wetNoise(ground * 0.045) * 0.6 + wetNoise(ground * 0.19 + 17.0) * 0.3 + wetNoise(ground * 0.9 + 3.0) * 0.1;
    float threshold = 1.0 - uPuddles * 0.48 + (1.0 - offLine) * 0.12;
    float puddle = uPuddles > 0.001 ? smoothstep(threshold, threshold + 0.03, n) * clamp(wet * 1.5, 0.0, 1.0) : 0.0;
    diffuseColor.rgb *= mix(1.0, 0.52, wet) * mix(1.0, 0.62, puddle);
    roughnessFactor = mix(roughnessFactor, 0.3, wet * 0.85);
    roughnessFactor = mix(roughnessFactor, 0.03, puddle);
    vec3 calm = nonPerturbedNormal;
    vec3 ripple = vec3(0.0);
    if (uRain > 0.001 && puddle > 0.01) {
      // A drop in some cells of a 30 cm grid, more of them the harder it rains, each ring spreading and fading
      vec2 cell = ground * 3.3;
      vec2 id = floor(cell);
      float falls = step(wetHash(id + 11.3), 0.25 + 0.6 * uRain);
      vec2 drop = fract(cell) - 0.5 - (vec2(wetHash(id + 3.1), wetHash(id + 7.7)) - 0.5) * 0.4;
      float age = fract(uTime * (0.8 + 0.7 * uRain) + wetHash(id));
      float r = length(drop);
      float ring = sin((r - age * 0.4) * 80.0) * smoothstep(0.06, 0.0, abs(r - age * 0.4)) * (1.0 - age) * (1.0 - age);
      vec2 away = drop / max(r, 0.001);
      // Faded with distance, where they'd only shimmer
      float near = 1.0 - smoothstep(12.0, 40.0, length(vViewPosition));
      ripple = (viewMatrix * vec4(away.x, 0.0, away.y, 0.0)).xyz * ring * 0.22 * uRain * falls * near;
    }
    normal = normalize(mix(normal, calm, max(wet * 0.45, puddle)) + ripple * puddle);
  #else
    diffuseColor.rgb *= mix(1.0, WET_DARKEN, uWet);
    roughnessFactor = mix(roughnessFactor, roughnessFactor * WET_GLOSS, uWet);
  #endif
}
`;

type WetKind = 'road' | 'ground' | 'paint';

function makeWet(material: THREE.MeshStandardMaterial, kind: WetKind, wet: WetUniforms) {
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey.bind(material);
  material.defines = {
    ...material.defines,
    ...(kind === 'road' ? { WET_ROAD: '' } : { WET_DARKEN: kind === 'ground' ? '0.72' : '0.9', WET_GLOSS: kind === 'ground' ? '0.8' : '0.5' }),
  };
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    Object.assign(shader.uniforms, wet);
    shader.vertexShader = WET_VERTEX + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vWetWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = WET_FRAGMENT_PARS + shader.fragmentShader.replace('#include <normal_fragment_maps>', WET_FRAGMENT);
  };
  material.customProgramCacheKey = () => `${previousKey()}|wet-${kind}`;
  material.needsUpdate = true;
}

function dataTexture(bytes: Uint8ClampedArray, size: number, srgb: boolean, anisotropy: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function canvasTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void, nearest = false): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) draw(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  if (nearest) {
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
  }
  return texture;
}

const ROAD_OFFSET = { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 };
const PAINT_OFFSET = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 };

export function createMaterials(textureSize: number, anisotropy: number, curbColors: [string, string] = DEFAULT_CURB_COLORS): MaterialSet {
  const textures: THREE.Texture[] = [];
  const keep = <T extends THREE.Texture>(t: T) => {
    textures.push(t);
    return t;
  };
  const surface = (kind: SurfaceTextureKind, seed: number, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => {
    const size = kind === 'grass' || kind === 'dirt' ? Math.min(512, textureSize) : textureSize;
    const t = generateSurfaceTexture(kind, size, seed);
    return new THREE.MeshStandardMaterial({
      map: keep(dataTexture(t.albedo, t.size, true, anisotropy)),
      roughnessMap: keep(dataTexture(t.roughness, t.size, false, anisotropy)),
      normalMap: keep(dataTexture(t.normal, t.size, false, anisotropy)),
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughness: 1,
      metalness: 0,
      ...extra,
    });
  };
  const surfaces: Record<SurfaceKind, THREE.MeshStandardMaterial> = {
    asphalt: surface('asphalt', 1, ROAD_OFFSET),
    // Just behind the track where pit road runs under it at its entry and exit
    pitAsphalt: surface('pitAsphalt', 2, { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    grass: surface('grass', 3, PAINT_OFFSET),
    gravel: surface('gravel', 4, PAINT_OFFSET),
    concrete: surface('concrete', 5, PAINT_OFFSET),
    dirt: surface('dirt', 6, PAINT_OFFSET),
  };
  const terrain = surface('grass', 7, { vertexColors: true });
  const aerial = { value: null as THREE.Texture | null };
  const region = { value: null as THREE.Texture | null };
  const regionBounds = { value: new THREE.Vector4(0, 0, 1, 1) };
  if (textureSize >= 512) {
    terrain.onBeforeCompile = shader => {
      shader.uniforms.soilMap = { value: surfaces.dirt.map };
      shader.fragmentShader = 'uniform sampler2D soilMap;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
        vec2 turf = vMapUv;
        vec2 rotated = mat2(0.8, 0.6, -0.6, 0.8) * turf;
        vec3 macroGrass = texture2D(map, rotated * 0.137).rgb;
        vec3 grassColor = mix(texture2D(map, turf).rgb, texture2D(map, rotated * 3.73).rgb, 0.36);
        float drought = sin(turf.x * 0.93 + sin(turf.y * 1.43)) * cos(turf.y * 0.67 + sin(turf.x * 0.37));
        float exposed = smoothstep(0.49, 1.12, drought + (macroGrass.g - grassColor.g) * 2.5);
        vec3 soilColor = texture2D(soilMap, rotated * 1.37).rgb;
        diffuseColor.rgb *= mix(mix(grassColor, macroGrass, 0.21), soilColor, exposed * 0.52);
      `);
    };
  }
  const grassShader = terrain.onBeforeCompile;
  terrain.customProgramCacheKey = () => `landscape-${textureSize}`;
  terrain.onBeforeCompile = (shader, renderer) => {
    grassShader.call(terrain, shader, renderer);
    shader.uniforms.aerialPhoto = aerial;
    shader.uniforms.regionPhoto = region;
    shader.uniforms.regionBounds = regionBounds;
    shader.vertexShader = 'attribute vec4 landUV; varying vec4 groundUV; varying vec2 regionUV; uniform vec4 regionBounds;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      groundUV = landUV;
      vec3 worldPoint = (modelMatrix * vec4(position, 1.0)).xyz;
      regionUV = (vec2(worldPoint.x, -worldPoint.z) - regionBounds.xy) / regionBounds.zw + 0.5;
    `);
    shader.fragmentShader = 'uniform sampler2D aerialPhoto; uniform sampler2D regionPhoto; varying vec4 groundUV; varying vec2 regionUV;\n' + shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      vec4 distant = texture2D(regionPhoto, regionUV);
      vec4 closeup = texture2D(aerialPhoto, groundUV.xy);
      vec4 photograph = mix(distant, closeup, smoothstep(0.0, 145.0, groundUV.w) * closeup.a);
      float roadside = smoothstep(0.8, 11.0, groundUV.z);
      float distanceFade = smoothstep(25.0, 190.0, length(vViewPosition));
      float detail = clamp(dot(diffuseColor.rgb, vec3(0.25, 0.65, 0.1)) * 5.0, 0.55, 1.45);
      vec3 natural = photograph.rgb * mix(0.85 + 0.4 * detail, 1.15, distanceFade);
      diffuseColor.rgb = mix(diffuseColor.rgb, natural, photograph.a * roadside * mix(0.78, 0.96, distanceFade));
    `);
  };
  const road = surfaces.asphalt.clone();
  road.vertexColors = true;
  road.normalScale.set(0.19, 0.19);
  road.roughness = 0.93;
  const dirtRoad = surfaces.dirt.clone();
  Object.assign(dirtRoad, ROAD_OFFSET);
  dirtRoad.vertexColors = true;
  dirtRoad.normalScale.set(0.45, 0.45);

  const paint = new THREE.MeshStandardMaterial({ color: '#f2f2ee', roughness: 0.6, ...PAINT_OFFSET });
  // The curb's two colors in blocks along it (v), one texel each: red and white unless the layout says otherwise
  const curbTexture = keep(
    canvasTexture(
      1,
      2,
      (ctx) => {
        ctx.fillStyle = curbColors[0];
        ctx.fillRect(0, 0, 1, 1);
        ctx.fillStyle = curbColors[1];
        ctx.fillRect(0, 1, 1, 1);
      },
      true
    )
  );
  const curb = new THREE.MeshStandardMaterial({ map: curbTexture, roughness: 0.55, ...PAINT_OFFSET });
  const checkerTexture = keep(
    canvasTexture(
      12,
      2,
      (ctx) => {
        for (let x = 0; x < 12; x++) {
          for (let y = 0; y < 2; y++) {
            ctx.fillStyle = (x + y) % 2 ? '#111111' : '#f5f5f5';
            ctx.fillRect(x, y, 1, 1);
          }
        }
      },
      true
    )
  );
  const checker = new THREE.MeshStandardMaterial({ map: checkerTexture, roughness: 0.6, ...PAINT_OFFSET });

  // Catch fencing: chain-link diamonds, cut out with alphaTest
  const fenceTexture = keep(
    canvasTexture(256, 256, (ctx) => {
      ctx.clearRect(0, 0, 256, 256);
      ctx.strokeStyle = '#c9cdd1';
      ctx.lineWidth = 2;
      for (let k = -256; k <= 256; k += 16) {
        ctx.beginPath();
        ctx.moveTo(k, 0);
        ctx.lineTo(k + 256, 256);
        ctx.moveTo(k + 256, 0);
        ctx.lineTo(k, 256);
        ctx.stroke();
      }
      ctx.fillStyle = '#59636c';
      ctx.fillRect(0, 0, 8, 256);
      for (const rail of [0, 84, 168, 252]) ctx.fillRect(0, rail, 256, 4);
      ctx.fillStyle = '#bac3ca';
      ctx.fillRect(1, 0, 2, 256);
    })
  );
  // Tire walls: stacked tires seen from the side, a band of color every few stacks
  const tireTexture = keep(
    canvasTexture(512, 128, (ctx) => {
      ctx.fillStyle = '#18191b';
      ctx.fillRect(0, 0, 512, 128);
      for (let column = 0; column < 6; column++) {
        const start = column * 512 / 6;
        for (let row = 0; row < 4; row++) {
          const top = row * 32;
          const rubber = ctx.createLinearGradient(start, top, start, top + 32);
          rubber.addColorStop(0, '#1a1b1d');
          rubber.addColorStop(0.2, '#525457');
          rubber.addColorStop(0.7, '#34373b');
          rubber.addColorStop(1, '#101114');
          ctx.fillStyle = rubber;
          ctx.beginPath();
          ctx.roundRect(start + 1, top, 83, 31, 8);
          ctx.fill();
          ctx.fillStyle = '#1e2023';
          for (const groove of [9, 15, 22]) ctx.fillRect(start + 2, top + groove, 80, 1.5);
        }
        ctx.fillStyle = '#16181a';
        ctx.fillRect(start + 38, 0, 7, 128);
      }
    })
  );
  const armcoTexture = keep(
    canvasTexture(32, 32, (ctx) => {
      ctx.fillStyle = '#3d4247';
      ctx.fillRect(0, 0, 32, 32);
      const g = ctx.createLinearGradient(0, 6, 0, 26);
      g.addColorStop(0, '#9aa3ab');
      g.addColorStop(0.5, '#e3e7ea');
      g.addColorStop(1, '#868f97');
      ctx.fillStyle = g;
      ctx.fillRect(0, 6, 32, 20);
      ctx.fillStyle = '#4b5157';
      ctx.fillRect(14, 0, 4, 32);
    })
  );
  const barriers: Record<BarrierKind, THREE.MeshStandardMaterial> = {
    armco: new THREE.MeshStandardMaterial({ map: armcoTexture, metalness: 0.7, roughness: 0.35, side: THREE.DoubleSide }),
    concrete: new THREE.MeshStandardMaterial({ map: surfaces.concrete.map, normalMap: surfaces.concrete.normalMap, roughness: 0.85, side: THREE.DoubleSide }),
    tires: new THREE.MeshStandardMaterial({ map: tireTexture, roughness: 0.95, side: THREE.DoubleSide }),
    fence: new THREE.MeshStandardMaterial({ map: fenceTexture, alphaTest: 0.4, transparent: false, metalness: 0.5, roughness: 0.5, side: THREE.DoubleSide }),
  };
  const wet: WetUniforms = { uWet: { value: 0 }, uPuddles: { value: 0 }, uDryLine: { value: 0 }, uRain: { value: 0 }, uTime: { value: 0 } };
  makeWet(road, 'road', wet);
  makeWet(dirtRoad, 'ground', wet);
  makeWet(surfaces.asphalt, 'road', wet);
  makeWet(surfaces.pitAsphalt, 'road', wet);
  for (const kind of ['grass', 'gravel', 'concrete', 'dirt'] as const) makeWet(surfaces[kind], 'ground', wet);
  makeWet(terrain, 'ground', wet);
  for (const m of [paint, curb, checker]) makeWet(m, 'paint', wet);
  const all = [...Object.values(surfaces), road, dirtRoad, terrain, paint, curb, checker, ...Object.values(barriers)];
  return {
    road,
    dirtRoad,
    surfaces,
    terrain,
    aerial,
    region,
    regionBounds,
    paint,
    curb,
    checker,
    barriers,
    wet,
    dispose() {
      for (const m of all) m.dispose();
      for (const t of textures) t.dispose();
    },
  };
}
