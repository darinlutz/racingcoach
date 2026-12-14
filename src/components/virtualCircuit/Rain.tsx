'use client';

import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { toThree } from '@/lib/virtualCircuit/cameras';
import type { SceneWeather } from '@/lib/virtualCircuit/weather';

// Falling rain round the camera (docs/virtual-circuit.md, Weather): one line segment per drop, all in a single draw
// call, moved entirely on the graphics card (the positions are fixed; the vertex shader makes them fall, leans them
// with the wind and wraps them inside a box that goes where the camera goes, so the drops stay put in the world as the
// camera moves). How many are drawn follows the rain (setDrawRange); nothing is rebuilt while it changes. Decorative:
// the sim gives only how hard it rains, not where.

const BOX = 70; // meters across, round the camera
const HEIGHT = 40;

const VERTEX = `
attribute vec3 seed;
attribute float tip;
uniform float uTime;
uniform vec3 uCamera;
uniform vec3 uFall;
uniform float uLength;
varying float vAlpha;
void main() {
  vec3 box = vec3(${BOX.toFixed(1)}, ${HEIGHT.toFixed(1)}, ${BOX.toFixed(1)});
  vec3 origin = uCamera - box * 0.5;
  vec3 p = seed * box + uFall * uTime * (0.85 + 0.3 * fract(seed.x * 91.7));
  p = origin + mod(p - origin, box);
  p -= normalize(uFall) * uLength * tip;
  float across = length(p.xz - uCamera.xz);
  vAlpha = (1.0 - tip * 0.85) * smoothstep(box.x * 0.5, box.x * 0.15, across);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const FRAGMENT = `
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlpha;
void main() {
  gl_FragColor = vec4(uColor, uOpacity * vAlpha);
}
`;

export function Rain({ weather, maxDrops, dusk }: { weather: SceneWeather; maxDrops: number; dusk: boolean }) {
  const geometry = useMemo(() => {
    const seeds = new Float32Array(maxDrops * 6);
    const tips = new Float32Array(maxDrops * 2);
    // A fixed scatter (a small linear congruential generator), the same every time
    let state = 0x2f6b1d;
    const next = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
    for (let i = 0; i < maxDrops; i++) {
      const x = next();
      const y = next();
      const z = next();
      seeds.set([x, y, z, x, y, z], i * 6);
      tips[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    // The position attribute is only there for three.js' bookkeeping; the shader places every vertex
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(maxDrops * 6), 3));
    g.setAttribute('seed', new THREE.BufferAttribute(seeds, 3));
    g.setAttribute('tip', new THREE.BufferAttribute(tips, 1));
    return g;
  }, [maxDrops]);
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uCamera: { value: new THREE.Vector3() },
          uFall: { value: new THREE.Vector3(0, -9, 0) },
          uLength: { value: 0.6 },
          uColor: { value: new THREE.Color('#c9d3dc') },
          uOpacity: { value: 0.35 },
        },
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        transparent: true,
        depthWrite: false,
      }),
    []
  );
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material]
  );
  useEffect(() => applyRain(material, geometry, weather, maxDrops, dusk), [weather, material, geometry, maxDrops, dusk]);
  useFrame((state, delta) => tickRain(material, state.camera.position, Math.min(delta, 0.1)));
  if (weather.rain <= 0) return null;
  return <lineSegments geometry={geometry} material={material} frustumCulled={false} renderOrder={10} />;
}

function applyRain(material: THREE.ShaderMaterial, geometry: THREE.BufferGeometry, weather: SceneWeather, maxDrops: number, dusk: boolean) {
  const [wx, wy] = weather.windToward;
  const lean = weather.slant * 9;
  const [x, y, z] = toThree([wx * lean, wy * lean, -9 - 3 * weather.rain]);
  material.uniforms.uFall.value.set(x, y, z);
  material.uniforms.uLength.value = 0.45 + 0.5 * weather.rain;
  material.uniforms.uOpacity.value = (dusk ? 0.2 : 0.3) + 0.15 * weather.rain;
  geometry.setDrawRange(0, Math.round(maxDrops * weather.rain) * 2);
}

function tickRain(material: THREE.ShaderMaterial, camera: THREE.Vector3, dt: number) {
  material.uniforms.uTime.value = (material.uniforms.uTime.value + dt) % 3600;
  material.uniforms.uCamera.value.copy(camera);
}
