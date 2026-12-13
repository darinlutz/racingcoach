'use client';

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { CircuitBuild } from '@/lib/virtualCircuit/generate';
import type { MeshData } from '@/lib/virtualCircuit/meshes';
import type { BarrierKind, SurfaceKind } from '@/lib/virtualCircuit/types';
import type { MaterialSet } from './materials';

// The circuit's generated meshes (generate.ts) as three.js geometry: one geometry per layer (road, lines, checker,
// curbs, each runoff surface, pit lane, each barrier kind, terrain), so the whole track is a dozen draw calls. Made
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
  const layers = useMemo(() => {
    const out: Layer[] = [];
    const add = (key: string, mesh: MeshData | null | undefined, material: THREE.Material, cast = false, renderOrder = 0) => {
      if (!mesh || mesh.indices.length === 0) return;
      out.push({ key, geometry: toGeometry(mesh), material, castShadow: cast, receiveShadow: true, renderOrder });
    };
    const { meshes } = build;
    add('terrain', meshes.terrain, materials.terrain);
    for (const [surface, mesh] of Object.entries(meshes.runoff) as [SurfaceKind, MeshData][]) add(`runoff-${surface}`, mesh, materials.surfaces[surface], false, 1);
    add('pitLane', meshes.pitLane, materials.surfaces.pitAsphalt, false, 2);
    add('road', meshes.road, materials.surfaces.asphalt, false, 2);
    add('curbs', meshes.curbs, materials.curb, false, 3);
    add('lines', meshes.lines, materials.paint, false, 4);
    add('startFinish', meshes.startFinish, materials.checker, false, 4);
    for (const [kind, mesh] of Object.entries(meshes.barriers) as [BarrierKind, MeshData][]) add(`barrier-${kind}`, mesh, materials.barriers[kind], kind !== 'fence');
    return out;
  }, [build, materials]);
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
    </group>
  );
}
