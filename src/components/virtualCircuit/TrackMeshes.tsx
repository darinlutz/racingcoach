'use client';

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { CircuitBuild, PitCone } from '@/lib/virtualCircuit/generate';
import type { MeshData } from '@/lib/virtualCircuit/meshes';
import type { BarrierKind, SurfaceKind } from '@/lib/virtualCircuit/types';
import type { MaterialSet } from './materials';

// The circuit's generated meshes (generate.ts) as three.js geometry: one geometry per layer (road, lines, checker,
// curbs, each runoff surface, pit road and the pit lane's paint, each barrier kind, terrain) and the pit lane's cones, so the whole track is a dozen draw calls. Made
// once per build and disposed of when the build changes or the tab goes.

export function toGeometry(mesh: MeshData): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
  if (mesh.colors) g.setAttribute('color', new THREE.BufferAttribute(mesh.colors, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

type Layer = { key: string; geometry: THREE.BufferGeometry; material: THREE.Material; castShadow: boolean; receiveShadow: boolean; renderOrder: number };

export function TrackMeshes({ build, materials, shadows }: { build: CircuitBuild; materials: MaterialSet; shadows: boolean }) {
  const landscape = build.terrain.landscape;
  const resolution = build.terrain.cell <= 6 ? 3780 : 1890;
  useEffect(() => {
    if (!landscape) return;
    let active = true;
    const { west, east, north, south, regionWidth, regionHeight } = landscape;
    materials.regionBounds.value.set((west + east) / 2, (north + south) / 2, regionWidth, regionHeight);
    const load = (name: string, target: typeof materials.aerial) => new THREE.TextureLoader().load(`${landscape.source.base}/${name}.webp`, texture => {
      if (!active) return;
      texture.colorSpace = THREE.SRGBColorSpace;
      // Avoid stretching the last texel into stripes beyond the regional photo.
      if (name === 'region') texture.wrapS = texture.wrapT = THREE.MirroredRepeatWrapping;
      texture.anisotropy = materials.terrain.map?.anisotropy ?? 1;
      target.value = texture;
    });
    const photo = load(`aerial-${resolution}`, materials.aerial);
    const region = load('region', materials.region);
    return () => {
      active = false;
      materials.aerial.value = null;
      materials.region.value = null;
      region.dispose();
      photo.dispose();
    };
  }, [landscape, resolution, materials]);
  // The pit lane's yellow and green paint, colored per vertex
  const pitPaint = useMemo(
    () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }),
    []
  );
  useEffect(() => () => pitPaint.dispose(), [pitPaint]);
  const layers = useMemo(() => {
    const out: Layer[] = [];
    const add = (key: string, mesh: MeshData | null | undefined, material: THREE.Material, cast = false, renderOrder = 0) => {
      if (!mesh || mesh.indices.length === 0) return;
      out.push({ key, geometry: toGeometry(mesh), material, castShadow: cast, receiveShadow: true, renderOrder });
    };
    const { meshes } = build;
    add('terrain', meshes.terrain, materials.terrain);
    const coordinates = new Float32Array(build.terrain.heights.length * 4);
    if (landscape) {
      const { west, south, east, north } = landscape;
      const { positions } = meshes.terrain;
      const { cols, rows, cell } = build.terrain;
      for (let index = 0; index < rows * cols; index++) {
        const col = index % cols;
        const row = Math.floor(index / cols);
        coordinates[index * 4] = (positions[index * 3] - west) / (east - west);
        coordinates[index * 4 + 1] = (positions[index * 3 + 1] - south) / (north - south);
        coordinates[index * 4 + 2] = build.terrain.roadDistance[index];
        coordinates[index * 4 + 3] = Math.min(col, row, cols - 1 - col, rows - 1 - row) * cell;
      }
    }
    out[0].geometry.setAttribute('landUV', new THREE.BufferAttribute(coordinates, 4));
    for (const [surface, mesh] of Object.entries(meshes.runoff) as [SurfaceKind, MeshData][]) add(`runoff-${surface}`, mesh, materials.surfaces[surface], false, 1);
    const dirt = build.surface === 'dirt';
    add('pitRoad', meshes.pitRoad, dirt ? materials.surfaces.dirt : materials.surfaces.pitAsphalt, false, 2);
    add('pitMarkings', meshes.pitMarkings, pitPaint, false, 4);
    add('road', meshes.road, dirt ? materials.dirtRoad : materials.road, false, 2);
    // Rallycross: dirt sections over the paved road, and the earth banks beside jumps
    add('dirtSections', meshes.dirt, materials.dirtRoad, false, 3);
    add('jumpBanks', meshes.jumpBanks, materials.surfaces.dirt, false, 1);
    add('curbs', meshes.curbs, materials.curb, false, 3);
    add('lines', meshes.lines, materials.paint, false, 4);
    add('startFinish', meshes.startFinish, materials.checker, false, 4);
    for (const [kind, mesh] of Object.entries(meshes.barriers) as [BarrierKind, MeshData][]) add(`barrier-${kind}`, mesh, materials.barriers[kind], kind !== 'fence');
    return out;
  }, [build, materials, landscape, pitPaint]);
  useEffect(
    () => () => {
      for (const layer of layers) layer.geometry.dispose();
    },
    [layers]
  );
  return (
    <group>
      {layers.map((layer) => (
        <mesh
          key={layer.key}
          geometry={layer.geometry}
          material={layer.material}
          castShadow={shadows && layer.castShadow}
          receiveShadow={shadows && layer.receiveShadow}
          renderOrder={layer.renderOrder}
          name={layer.key}
        />
      ))}
      {build.pitCones.map((cone) => (
        <PitConeMarker key={cone.kind} cone={cone} shadows={shadows} />
      ))}
    </group>
  );
}

// A traffic cone at each end of the pit lane: yellow where it starts, green where it ends, a white band round it
function PitConeMarker({ cone, shadows }: { cone: PitCone; shadows: boolean }) {
  const color = cone.kind === 'laneStart' ? '#facc15' : '#16a34a';
  return (
    <group position={cone.position} rotation={[0, 0, cone.heading]} name={`pit-cone-${cone.kind}`}>
      <mesh position={[0, 0, 0.02]} castShadow={shadows} receiveShadow={shadows}>
        <boxGeometry args={[0.55, 0.55, 0.04]} />
        <meshStandardMaterial color={color} roughness={0.6} />
      </mesh>
      <mesh position={[0, 0, 0.5]} rotation={[Math.PI / 2, 0, 0]} castShadow={shadows}>
        <coneGeometry args={[0.24, 0.92, 20]} />
        <meshStandardMaterial color={color} roughness={0.45} emissive={color} emissiveIntensity={0.25} />
      </mesh>
      <mesh position={[0, 0, 0.56]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.112, 0.142, 0.14, 20, 1, true]} />
        <meshStandardMaterial color="#f8fafc" roughness={0.4} />
      </mesh>
    </group>
  );
}
