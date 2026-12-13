'use client';

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { PlacedObject, Tree } from '@/lib/virtualCircuit/generate';
import type { GraphicsQuality } from '@/lib/virtualCircuit/types';
import { venueDetails } from '@/lib/virtualCircuit/venueDetails';

// The 3D Virtual Circuit's built-in environment assets (docs/virtual-circuit.md): generic grandstands, pit building,
// garages, race control, marshal posts, the bridge, the start gantry, billboards, floodlights and paddock tents, built
// from simple shapes in each object's own frame (x along the road, y towards it, z up, its middle on the ground), and
// the trees as instanced meshes. None of them is a real building's shape: they're placeholders a venue's own GLB
// (an object's assetUrl, from the asset library) will replace. Materials are made once per mount and disposed of with it.

type Mats = ReturnType<typeof makeMaterials>;

// A plane turned upright to face the road (+y), its text reading the right way round from there
const FACE_ROAD: [number, number, number] = [Math.PI / 2, Math.PI, 0];

function makeMaterials() {
  const crowd = (() => {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#5a6068';
      ctx.fillRect(0, 0, 128, 32);
      const colors = ['#e11d48', '#f8fafc', '#2563eb', '#facc15', '#16a34a', '#f97316', '#111827', '#a855f7'];
      for (let i = 0; i < 700; i++) {
        ctx.fillStyle = colors[(i * 7919) % colors.length];
        ctx.fillRect((i * 37) % 128, (Math.floor(i / 4) * 13) % 32, 2, 3);
      }
    }
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();
  const banner = (() => {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#0b0b0d';
      ctx.fillRect(0, 0, 512, 128);
      ctx.fillStyle = '#e11d2a';
      ctx.fillRect(0, 108, 512, 20);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 64px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('RACINGCOACH.APP', 256, 56);
    }
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  })();
  return {
    crowdTexture: crowd,
    bannerTexture: banner,
    concrete: new THREE.MeshStandardMaterial({ color: '#cfccc4', roughness: 0.85 }),
    darkConcrete: new THREE.MeshStandardMaterial({ color: '#8d8a84', roughness: 0.9 }),
    white: new THREE.MeshStandardMaterial({ color: '#f1f1ee', roughness: 0.6 }),
    roof: new THREE.MeshStandardMaterial({ color: '#3a3f46', roughness: 0.5, metalness: 0.4 }),
    steel: new THREE.MeshStandardMaterial({ color: '#9aa1a8', roughness: 0.4, metalness: 0.8 }),
    glass: new THREE.MeshStandardMaterial({ color: '#1e3a5f', roughness: 0.08, metalness: 0.6, envMapIntensity: 1.5 }),
    door: new THREE.MeshStandardMaterial({ color: '#2b2f35', roughness: 0.7 }),
    red: new THREE.MeshStandardMaterial({ color: '#c81e2a', roughness: 0.5 }),
    orange: new THREE.MeshStandardMaterial({ color: '#f97316', roughness: 0.6 }),
    seats: new THREE.MeshStandardMaterial({ map: crowd, roughness: 0.9 }),
    banner: new THREE.MeshStandardMaterial({ map: banner, roughness: 0.6 }),
    lightOn: new THREE.MeshStandardMaterial({ color: '#330000', emissive: '#ff1a1a', emissiveIntensity: 0.4 }),
    canvas: new THREE.MeshStandardMaterial({ color: '#f5f5f2', roughness: 0.8, side: THREE.DoubleSide }),
  };
}

function disposeMats(m: Mats) {
  for (const value of Object.values(m)) (value as { dispose?: () => void }).dispose?.();
}

// A box by its size and the position of its middle, in the object's frame
function Box({ size, at, mat, shadow = true }: { size: [number, number, number]; at: [number, number, number]; mat: THREE.Material; shadow?: boolean }) {
  return (
    <mesh position={at} material={mat} castShadow={shadow} receiveShadow>
      <boxGeometry args={size} />
    </mesh>
  );
}

function Grandstand({ size: [l, d, h], m }: { size: [number, number, number]; m: Mats }) {
  const steps = 8;
  const stepD = (d * 0.75) / steps;
  const rise = (h * 0.7) / steps;
  const columns = Math.max(2, Math.round(l / 15));
  return (
    <group>
      {Array.from({ length: steps }, (_, k) => (
        <Box key={k} size={[l, stepD, rise * (k + 1)]} at={[0, d / 2 - stepD * (k + 0.5) - 1, (rise * (k + 1)) / 2]} mat={k % 2 ? m.seats : m.concrete} />
      ))}
      <Box size={[l, 0.4, h]} at={[0, -d / 2 + 0.2, h / 2]} mat={m.darkConcrete} />
      {/* The roof, on columns at the back */}
      <Box size={[l + 2, d * 0.9, 0.4]} at={[0, 0, h + 0.2]} mat={m.roof} />
      {Array.from({ length: columns + 1 }, (_, k) => (
        <Box key={`c${k}`} size={[0.5, 0.5, h]} at={[-l / 2 + (l * k) / columns, -d / 2 + 0.6, h / 2]} mat={m.steel} />
      ))}
    </group>
  );
}

function PitBuilding({ size: [l, d, h], m }: { size: [number, number, number]; m: Mats }) {
  const doors = Math.max(4, Math.round(l / 8));
  return (
    <group>
      <Box size={[l, d, h * 0.55]} at={[0, 0, (h * 0.55) / 2]} mat={m.white} />
      <Box size={[l, d * 0.85, h * 0.35]} at={[0, -d * 0.05, h * 0.55 + (h * 0.35) / 2]} mat={m.glass} />
      <Box size={[l + 1, d + 3, 0.5]} at={[0, 1.2, h * 0.9 + 0.25]} mat={m.roof} />
      {Array.from({ length: doors }, (_, k) => (
        <Box key={k} size={[(l / doors) * 0.7, 0.1, h * 0.42]} at={[-l / 2 + (l / doors) * (k + 0.5), d / 2 + 0.05, h * 0.21]} mat={m.door} shadow={false} />
      ))}
      <mesh position={[0, d / 2 + 0.06, h * 0.485]} rotation={FACE_ROAD} material={m.banner}>
        <planeGeometry args={[Math.min(40, l * 0.4), h * 0.09]} />
      </mesh>
    </group>
  );
}

function GarageRow({ size: [l, d, h], m }: { size: [number, number, number]; m: Mats }) {
  const doors = Math.max(3, Math.round(l / 7));
  return (
    <group>
      <Box size={[l, d, h]} at={[0, 0, h / 2]} mat={m.concrete} />
      <Box size={[l + 0.6, d + 1.5, 0.35]} at={[0, 0.7, h + 0.17]} mat={m.roof} />
      {Array.from({ length: doors }, (_, k) => (
        <Box key={k} size={[(l / doors) * 0.78, 0.1, h * 0.7]} at={[-l / 2 + (l / doors) * (k + 0.5), d / 2 + 0.05, h * 0.35]} mat={m.door} shadow={false} />
      ))}
    </group>
  );
}

function ControlTower({ size: [l, d, h], m }: { size: [number, number, number]; m: Mats }) {
  return (
    <group>
      <Box size={[l * 0.7, d * 0.7, h * 0.75]} at={[0, 0, (h * 0.75) / 2]} mat={m.white} />
      <Box size={[l, d, h * 0.2]} at={[0, 0, h * 0.75 + h * 0.1]} mat={m.glass} />
      <Box size={[l + 1, d + 1, 0.5]} at={[0, 0, h * 0.95 + 0.25]} mat={m.roof} />
    </group>
  );
}

function MarshalPost({ size: [l, d, h], m }: { size: [number, number, number]; m: Mats }) {
  return (
    <group>
      <Box size={[l, d, h * 0.8]} at={[0, 0, h * 0.4]} mat={m.white} shadow={false} />
      <Box size={[l + 0.4, d + 0.4, h * 0.2]} at={[0, 0, h * 0.9]} mat={m.orange} shadow={false} />
    </group>
  );
}

// Across the road: local y is across, x along it
function Bridge({ size: [l, span, h], m }: { size: [number, number, number]; m: Mats }) {
  return (
    <group>
      <Box size={[l, span + 6, 1]} at={[0, 0, h]} mat={m.concrete} />
      <Box size={[0.2, span + 6, 1.2]} at={[l / 2 - 0.1, 0, h + 1.1]} mat={m.steel} />
      <Box size={[0.2, span + 6, 1.2]} at={[-l / 2 + 0.1, 0, h + 1.1]} mat={m.steel} />
      <Box size={[l * 0.9, 2, h]} at={[0, span / 2 + 2, h / 2]} mat={m.darkConcrete} />
      <Box size={[l * 0.9, 2, h]} at={[0, -span / 2 - 2, h / 2]} mat={m.darkConcrete} />
      <mesh position={[l / 2 + 0.25, 0, h - 1.3]} rotation={[Math.PI / 2, Math.PI / 2, 0]} material={m.banner}>
        <planeGeometry args={[Math.min(span, 18), 2.4]} />
      </mesh>
      <mesh position={[-l / 2 - 0.25, 0, h - 1.3]} rotation={[Math.PI / 2, -Math.PI / 2, 0]} material={m.banner}>
        <planeGeometry args={[Math.min(span, 18), 2.4]} />
      </mesh>
    </group>
  );
}

function Gantry({ size: [, span, h], m }: { size: [number, number, number]; m: Mats }) {
  return (
    <group>
      <Box size={[0.5, 0.5, h]} at={[0, span / 2, h / 2]} mat={m.steel} />
      <Box size={[0.5, 0.5, h]} at={[0, -span / 2, h / 2]} mat={m.steel} />
      <Box size={[0.8, span, 1.2]} at={[0, 0, h - 0.6]} mat={m.roof} />
      {Array.from({ length: 5 }, (_, k) => (
        <mesh key={k} position={[-0.45, (k - 2) * 0.9, h - 1.6]} material={m.lightOn}>
          <sphereGeometry args={[0.25, 12, 8]} />
        </mesh>
      ))}
    </group>
  );
}

function Billboard({ size: [l, , h], m }: { size: [number, number, number]; m: Mats }) {
  return (
    <group>
      <Box size={[0.2, 0.2, h]} at={[-l / 3, 0, h / 2]} mat={m.steel} shadow={false} />
      <Box size={[0.2, 0.2, h]} at={[l / 3, 0, h / 2]} mat={m.steel} shadow={false} />
      <mesh position={[0, 0.12, h * 0.7]} rotation={FACE_ROAD} material={m.banner} castShadow>
        <planeGeometry args={[l, h * 0.55]} />
      </mesh>
    </group>
  );
}

function Floodlight({ size: [, , h], m }: { size: [number, number, number]; m: Mats }) {
  return (
    <group>
      <Box size={[0.5, 0.5, h]} at={[0, 0, h / 2]} mat={m.steel} />
      <Box size={[3, 1, 2]} at={[0, 0.4, h]} mat={m.white} />
    </group>
  );
}

function Tent({ size: [l, d, h], m }: { size: [number, number, number]; m: Mats }) {
  return (
    <group>
      <Box size={[l, d, h * 0.6]} at={[0, 0, h * 0.3]} mat={m.canvas} />
      <mesh position={[0, 0, h * 0.6 + h * 0.2]} rotation={[Math.PI / 2, Math.PI / 4, 0]} material={m.canvas} castShadow>
        <coneGeometry args={[Math.hypot(l, d) / 2, h * 0.4, 4]} />
      </mesh>
    </group>
  );
}

const ASSETS = {
  grandstand: Grandstand,
  pitBuilding: PitBuilding,
  garageRow: GarageRow,
  controlTower: ControlTower,
  marshalPost: MarshalPost,
  bridge: Bridge,
  gantry: Gantry,
  billboard: Billboard,
  floodlight: Floodlight,
  tent: Tent,
} as const;

function VenueDetails({ object, quality }: { object: PlacedObject; quality: GraphicsQuality }) {
  const parts = useMemo(() => venueDetails(object, quality), [object, quality]);
  const geometry = useMemo(() => new THREE.BoxGeometry(), []);
  const material = useMemo(() => new THREE.MeshStandardMaterial({ roughness: 0.65 }), []);
  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);
  return parts.length ? <Instanced source={parts} count={parts.length} geometry={geometry} material={material} shadows={false} set={(index, matrix, color) => {
    const part = parts[index];
    matrix.makeScale(...part.size).setPosition(...part.at);
    color.set(part.color);
  }} /> : null;
}

export function EnvironmentObjects({ objects, quality }: { objects: PlacedObject[]; quality: GraphicsQuality }) {
  const mats = useMemo(() => makeMaterials(), []);
  useEffect(() => () => disposeMats(mats), [mats]);
  return (
    <group>
      {objects.map((o) => {
        const Asset = ASSETS[o.asset];
        return (
          <group key={o.id} position={o.position} rotation={[0, 0, o.yaw]}>
            <Asset size={o.size} m={mats} />
            {quality !== 'low' && ['grandstand', 'pitBuilding', 'garageRow'].includes(o.asset) && (
              <VenueDetails object={o} quality={quality} />
            )}
          </group>
        );
      })}
    </group>
  );
}

// Trees: two instanced meshes per kind (trunk and foliage), tinted per tree
export function Trees({ trees, shadows }: { trees: Tree[]; shadows: boolean }) {
  const parts = useMemo(() => {
    const trunk = new THREE.CylinderGeometry(0.12, 0.2, 1, 6).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    const pine = new THREE.ConeGeometry(1, 1, 8).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    const broad = new THREE.IcosahedronGeometry(1, 1);
    const bark = new THREE.MeshStandardMaterial({ color: '#4a3526', roughness: 1 });
    const needles = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, flatShading: true });
    const leaves = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, flatShading: true });
    return { trunk, pine, broad, bark, needles, leaves };
  }, []);
  useEffect(
    () => () => {
      for (const v of Object.values(parts)) v.dispose();
    },
    [parts]
  );
  const pines = trees.filter((t) => t.kind === 'pine');
  const broads = trees.filter((t) => t.kind === 'broadleaf');
  return (
    <group>
      <Instanced count={trees.length} geometry={parts.trunk} material={parts.bark} shadows={shadows} set={(i, m) => {
        const t = trees[i];
        m.compose(new THREE.Vector3(...t.position), new THREE.Quaternion(), new THREE.Vector3(t.radius * 1.4, t.radius * 1.4, t.height * 0.45));
      }} />
      <Instanced count={pines.length} geometry={parts.pine} material={parts.needles} shadows={shadows} set={(i, m, c) => {
        const t = pines[i];
        m.compose(new THREE.Vector3(t.position[0], t.position[1], t.position[2] + t.height * 0.25), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), t.yaw), new THREE.Vector3(t.radius, t.radius, t.height * 0.78));
        c.setHSL(0.3 + t.tint * 0.04, 0.42, 0.17 + t.tint * 0.06);
      }} />
      <Instanced count={broads.length} geometry={parts.broad} material={parts.leaves} shadows={shadows} set={(i, m, c) => {
        const t = broads[i];
        m.compose(new THREE.Vector3(t.position[0], t.position[1], t.position[2] + t.height * 0.62), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), t.yaw), new THREE.Vector3(t.radius, t.radius, t.height * 0.42));
        c.setHSL(0.22 + t.tint * 0.08, 0.45, 0.2 + t.tint * 0.08);
      }} />
    </group>
  );
}

function Instanced({
  source,
  count,
  geometry,
  material,
  shadows,
  set,
}: {
  source?: readonly unknown[];
  count: number;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  shadows: boolean;
  set: (i: number, matrix: THREE.Matrix4, color: THREE.Color) => void;
}) {
  const mesh = useMemo(() => {
    const m = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
    m.count = count;
    const matrix = new THREE.Matrix4();
    const color = new THREE.Color(0.32, 0.22, 0.15);
    for (let i = 0; i < count; i++) {
      set(i, matrix, color);
      m.setMatrixAt(i, matrix);
      m.setColorAt(i, color);
    }
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.computeBoundingSphere();
    return m;
    // set is rebuilt each render; the trees are what it reads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count, geometry, material, source]);
  useEffect(() => () => mesh.dispose(), [mesh]);
  return <primitive object={mesh} castShadow={shadows} receiveShadow={false} />;
}
