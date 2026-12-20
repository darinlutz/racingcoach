import * as THREE from 'three';
import type { EnhancedAsset } from '@/lib/carEnhancement/contracts';
import type { CarQuality } from '@/lib/carEnhancement/lod';

export type ComparisonProps = {
  originalUrl: string;
  matrix: number[];
  enhanced: EnhancedAsset | null;
  baseline?: EnhancedAsset | null;
};

export const modes = ['Side by side', 'Slider', 'Original only', 'Enhanced only'] as const;
export const presets = ['Front three-quarter', 'Rear three-quarter', 'Front', 'Rear', 'Left', 'Right', 'Top', 'Front wheel close-up', 'Rear wheel close-up', 'Headlight close-up', 'Taillight close-up', 'Cockpit', 'Low trackside camera', 'TV broadcast camera'] as const;
export const environments = {
  // Sky, horizon, ground, sunlight, direct intensity, environment intensity
  'Neutral showroom': ['#46505f', '#bec6cd', '#777e86', '#fff9f1', 1.6, 1.1],
  'Outdoor daylight': ['#3387c8', '#e2f3fe', '#767670', '#fff1dd', 2.6, 1],
  'Bright sunlight': ['#256bc3', '#def2ff', '#99978f', '#fff4db', 4.6, 1.2],
  Overcast: ['#77818a', '#d5dee6', '#65696b', '#e8f0ff', .6, 1.4],
  Sunset: ['#503d75', '#ffad67', '#635755', '#ff994d', 3.2, .72],
  'Night racing': ['#020512', '#1b2848', '#2e3541', '#abbfff', 1.2, .48],
  'Pit lane': ['#6585ab', '#d3deec', '#787881', '#fff9e6', 1.7, .95],
  'Race track': ['#4d95d9', '#dae9ec', '#55565a', '#ffedcd', 3, 1],
  'Wet track': ['#3d4e67', '#9cacc2', '#343943', '#cddffa', 1, .85],
} as const;
export const counts = [1, 5, 10, 20, 40, 60];
export const defaults = {
  mode: modes[0] as typeof modes[number], split: 50, sync: true, turntable: false,
  preset: presets[0] as typeof presets[number], reset: 0,
  environment: 'Neutral showroom' as keyof typeof environments,
  exposure: 1, intensity: 1, rotation: 0, reflections: 1,
  speed: 0, steering: 0, brake: 0, brakeLights: false, headlights: false,
  wheels: true, demo: false, paused: false, slow: false, reverse: false,
  quality: 'automatic' as CarQuality,
};
export type Settings = typeof defaults;

// Loop continuously through the exit speed. Interpolate inputs between telemetry samples.
const sequence: [number, string, number, number, number][] = [
  [0,'Acceleration',90,0,0], [5,'High-speed straight',178,0,0],
  [8,'Heavy braking',180,0,0], [8.3,'Heavy braking',170,0,100],
  [10.5,'Corner entry',74,2,45], [12,'Mid-corner',55,12,0],
  [14,'Corner exit',55,12,0], [16,'Return to acceleration',79,2,0], [17,'Acceleration',90,0,0],
];
export function demonstration(seconds: number) {
  const t = seconds % 17;
  const i = sequence.findIndex(row => row[0] > t);
  const [start, phase, speed, steering, brake] = sequence[i-1];
  const [end, , nextSpeed, nextSteering, nextBrake] = sequence[i];
  const f = (t-start)/(end-start);
  return { phase, speed: speed+(nextSpeed-speed)*f, steering: steering+(nextSteering-steering)*f, brake: brake+(nextBrake-brake)*f };
}

export function summarize(intervals: number[]) {
  const ms = intervals.reduce((total, n) => total+n, 0)/intervals.length;
  const sorted = intervals.slice().sort((a,b) => a-b);
  return { frames: intervals.length, fps: 1000/ms, ms, p95: sorted[Math.ceil(.95*sorted.length)-1] };
}

export function inspect(root: THREE.Object3D, url: string, rigged: boolean, lod: string, warning: string) {
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const buffers = new Set<ArrayBufferLike>();
  let triangles = 0, vertices = 0, meshes = 0, textureBytes = 0;
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    meshes++;
    const geometry: THREE.BufferGeometry = node.geometry;
    vertices += geometry.attributes.position.count;
    triangles += (geometry.index ?? geometry.attributes.position).count/3;
    for (const a of Object.values(geometry.attributes)) buffers.add(a.array.buffer);
    if (geometry.index) buffers.add(geometry.index.array.buffer);
    for (const m of Array.isArray(node.material) ? node.material : [node.material]) materials.add(m);
  });
  let pbr = 0, clearcoat = 0;
  for (const m of materials) {
    if (m instanceof THREE.MeshStandardMaterial) pbr++;
    if (m instanceof THREE.MeshPhysicalMaterial && m.clearcoat > 0) clearcoat++;
    for (const value of Object.values(m)) if (value instanceof THREE.Texture) textures.add(value);
  }
  for (const t of textures) {
    const img = t.image as {width:number;height:number} | null;
    if (img) textureBytes += img.width * img.height * 4 * (t.generateMipmaps ? 4/3 : 1);
  }
  const bytes = (performance.getEntriesByName(new URL(url, location.href).href).at(-1) as PerformanceResourceTiming | undefined)?.decodedBodySize;
  return { bytes, triangles, vertices, meshes, materials: materials.size, textures: textures.size, textureBytes,
    gpuBytes: textureBytes + [...buffers].reduce((sum,b) => sum+b.byteLength,0),
    quality: `${pbr}/${materials.size} PBR · ${clearcoat} clearcoat`, rigged, lod,
    warnings: [warning, !meshes && 'No meshes', !pbr && 'No PBR materials', !rigged && 'No validated wheel rig'].filter(Boolean).join(' · ') };
}
export type Stats = ReturnType<typeof inspect>;
export type Live = ReturnType<typeof summarize> & {
  calls: number[]; phase: string; speed: number; brake: number; steering: number;
};
export type Result = ReturnType<typeof summarize> & {
  cars: number; revision: number; width: number; height: number; drawCalls: number; triangles: number;
  gpuBytes: number; lods: Record<string,number>; quality: CarQuality; environment: string;
};
