'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import GenericCar3D from '@/components/car3d/GenericCar3D';
import { acquireModel, releaseModel } from '@/components/car3d/threeModels';
import { useCarModel } from '@/lib/carModels/carModelClient';
import { normalizationMatrix } from '@/lib/carModels/matrix';
import { liteModelUrl, type ResolvedCarModel } from '@/lib/carModels/modelRules';
import type { LinePose } from '@/lib/virtualCircuit/centerline';

// The 3D Virtual Circuit's cars (docs/virtual-circuit.md): each its approved 3D model (docs/car-models.md: the lighter
// copy, found by iRacing's car folder, else by its exact name, through useCarModel and acquireModel like every other
// viewer) painted in its driver's color, or the generic GT3-class car, labelled as such in the diagnostics. Where each
// car is comes from `positions`, a Map the scene's motion step fills every frame (live or simulated), read here in
// useFrame: nothing re-renders React per frame. A car sits on the track line at its lap position, pointing along it
// and pitched with the road; live telemetry has no lateral position, steering or roll, so none is drawn. The one
// exception is pit road: a car iRacing says is on it is drawn on pit road, on the half nearest the track while moving
// and on the far half when stopped in the pit lane (pitRoad.ts), eased across rather than jumping.

export type SceneCar = { id: string; label: string; color: string; carKey: string | null; carName: string | null; dim?: boolean };
// onPitRoad: iRacing says the car is on pit road (drawn on it, not the track); stopped: not moving (in the pit lane,
// drawn on its far half, by the garages)
export type CarPosition = import('@/lib/virtualCircuit/visionDirector').RaceContext & { pct: number; speed: number; onPitRoad?: boolean; stopped?: boolean };
// Where a car on pit road sits across it (pitRoad.ts' pitPlacer), and the land's height for one off the road
export type PitPlace = { place: (pct: number, stopped: boolean) => { offset: number; yaw: number } | null; heightAt: (x: number, y: number) => number };
export type ModelStatus = 'loading' | 'model' | 'generic';
type LabelSpace = React.RefObject<{ horizontal: number; vertical: number; width: number; height: number }[]>;

export function VirtualCars({
  cars,
  positionsRef,
  poser,
  pit,
  labels,
  shadows,
  selectedId,
  onModelStatus,
}: {
  cars: SceneCar[];
  positionsRef: React.RefObject<Map<string, CarPosition>>;
  poser: (pct: number) => LinePose;
  pit: PitPlace | null;
  labels: boolean;
  shadows: boolean;
  selectedId: string | null;
  onModelStatus: (id: string, status: ModelStatus) => void;
}) {
  const occupied: LabelSpace = useRef([]);
  useFrame(() => { occupied.current.length = 0; }, -1.8);
  const contact = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d')!;
    const shade = context.createRadialGradient(32, 32, 8, 32, 32, 32);
    shade.addColorStop(0, 'rgba(0,0,0,0.83)');
    shade.addColorStop(0.56, 'rgba(0,0,0,0.55)');
    shade.addColorStop(1, 'rgba(0,0,0,0)');
    context.fillStyle = shade;
    context.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(canvas);
  }, []);
  useEffect(() => () => contact.dispose(), [contact]);
  return (
    <group>
      {cars.map((car) => (
        <VirtualCar
          key={car.id}
          occupied={occupied}
          contact={contact}
          car={car}
          positionsRef={positionsRef}
          poser={poser}
          pit={pit}
          label={labels}
          shadows={shadows}
          selected={car.id === selectedId}
          onModelStatus={onModelStatus}
        />
      ))}
    </group>
  );
}

const euler = new THREE.Euler(0, 0, 0, 'ZYX');

function VirtualCar({
  occupied,
  contact,
  car,
  positionsRef,
  poser,
  pit,
  label,
  shadows,
  selected,
  onModelStatus,
}: {
  pit: PitPlace | null;
  car: SceneCar;
  occupied: LabelSpace;
  contact: THREE.Texture;
  positionsRef: React.RefObject<Map<string, CarPosition>>;
  poser: (pct: number) => LinePose;
  label: boolean;
  shadows: boolean;
  selected: boolean;
  onModelStatus: (id: string, status: ModelStatus) => void;
}) {
  const group = useRef<THREE.Group>(null);
  const model = useCarModel({ carKey: car.carKey, carName: car.carName });
  const [failed, setFailed] = useState<string | null>(null);
  const ready = model.status === 'ready' && failed !== model.model.url ? model.model : null;
  const status: ModelStatus = model.status === 'loading' ? 'loading' : ready ? 'model' : 'generic';
  useEffect(() => onModelStatus(car.id, status), [car.id, status, onModelStatus]);

  // Meters left of the track's centre line and the turn off its heading: 0 on the track, eased across pit road
  const lateral = useRef({ offset: 0, yaw: 0 });
  useFrame((_, delta) => {
    const g = group.current;
    if (!g) return;
    const at = positionsRef.current?.get(car.id);
    if (!at) {
      g.visible = false;
      lateral.current = { offset: 0, yaw: 0 };
      return;
    }
    const pose = poser(at.pct);
    const target = at.onPitRoad && pit ? pit.place(at.pct, !!at.stopped) : null;
    const ease = 1 - Math.exp(-4 * Math.min(delta, 0.1));
    const side = lateral.current;
    side.offset += ((target?.offset ?? 0) - side.offset) * ease;
    side.yaw += ((target?.yaw ?? 0) - side.yaw) * ease;
    g.visible = true;
    const x = pose.position[0] + pose.left[0] * side.offset;
    const y = pose.position[1] + pose.left[1] * side.offset;
    // Off the road's edge (on pit road): on pit road's own surface, level across
    const off = pit && Math.abs(side.offset) > pose.width / 2;
    const z = off ? Math.max(pit.heightAt(x, y) + 0.03, pose.position[2] - 0.02) : pose.position[2] + Math.tan(pose.bank) * side.offset;
    g.position.set(x, y, z);
    // +x forward, +y left, z up (the canonical car frame): turned to the heading, nose up the slope
    euler.set(off ? 0 : pose.bank, -pose.pitch, pose.heading + side.yaw, 'ZYX');
    g.rotation.copy(euler);
  }, -1.5);

  return (
    <group ref={group} visible={false}>
      <mesh position={[0, 0, 0.035]}>
        <planeGeometry args={[6, 3]} />
        <meshBasicMaterial map={contact} transparent depthWrite={false} polygonOffset polygonOffsetFactor={-3} polygonOffsetUnits={-4} />
      </mesh>
      {ready ? (
        <GlbCar model={ready} color={car.color} shadows={shadows} onFailed={() => setFailed(ready.url)} />
      ) : (
        <GenericCar3D bodyColor={car.color} />
      )}
      {(label || selected) && <CarLabel occupied={occupied} text={car.label} color={car.color} selected={selected} dim={!!car.dim} />}
    </group>
  );
}

// The model's lighter copy, cloned for this car, with its bodywork (the lite copy paints it white, modelPaint.ts) in
// the driver's color. The clone's materials are its own; the shared geometry is released with the model
function GlbCar({ model, color, shadows, onFailed }: { model: ResolvedCarModel; color: string; shadows: boolean; onFailed: () => void }) {
  const url = liteModelUrl(model.url);
  const [scene, setScene] = useState<THREE.Group | null>(null);
  useEffect(() => {
    let live = true;
    let own: THREE.Material[] = [];
    acquireModel(url).then(
      (clone) => {
        if (!live) return;
        const tint = new THREE.Color(color);
        own = [];
        clone.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = shadows;
          const paint = (m: THREE.Material) => {
            const copy = m.clone() as THREE.MeshStandardMaterial;
            if (copy.color && copy.color.r + copy.color.g + copy.color.b > 1.5) copy.color.copy(tint);
            own.push(copy);
            return copy;
          };
          mesh.material = Array.isArray(mesh.material) ? mesh.material.map(paint) : paint(mesh.material);
        });
        setScene(clone);
      },
      (error) => {
        console.warn('Car model failed to load:', error);
        if (live) onFailed();
      }
    );
    return () => {
      live = false;
      for (const m of own) m.dispose();
      releaseModel(url);
    };
    // onFailed is the parent's setter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, color, shadows]);
  const matrix = useMemo(() => new THREE.Matrix4().fromArray(normalizationMatrix(model.normalization, model.rawBounds)), [model]);
  if (!scene) return <GenericCar3D bodyColor={color} />;
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      <primitive object={scene} />
    </group>
  );
}

// The driver's name over the car: a sprite of constant size on screen, drawn by three.js so it goes with the canvas
function CarLabel({ occupied, text, color, selected, dim }: { occupied: LabelSpace; text: string; color: string; selected: boolean; dim: boolean }) {
  const { texture, aspect } = useMemo(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const font = 'bold 30px ui-sans-serif, system-ui, sans-serif';
    let width = 160;
    if (ctx) {
      ctx.font = font;
      width = Math.ceil(ctx.measureText(text).width) + 44;
    }
    canvas.width = width;
    canvas.height = 48;
    if (ctx) {
      ctx.font = font;
      ctx.fillStyle = selected ? 'rgba(225, 29, 42, 0.92)' : 'rgba(10, 12, 16, 0.78)';
      ctx.beginPath();
      ctx.roundRect(2, 2, width - 4, 44, 10);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.fillRect(10, 12, 8, 24);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 28, 25);
    }
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    return { texture: t, aspect: width / 48 };
  }, [text, color, selected]);
  useEffect(() => () => texture.dispose(), [texture]);
  const h = 0.029;
  const sprite = useRef<THREE.Sprite>(null);
  const projected = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera }) => {
    const label = sprite.current;
    if (!label?.parent?.visible) return;
    camera.updateMatrixWorld();
    label.getWorldPosition(projected).project(camera);
    const width = h * aspect * camera.projectionMatrix.elements[0];
    const height = h * camera.projectionMatrix.elements[5];
    label.visible = projected.z <= 1 && projected.z >= -1 && (selected || !occupied.current.some(box =>
      Math.abs(box.horizontal - projected.x) < (box.width + width) * 0.52 && Math.abs(box.vertical - projected.y) < (box.height + height) * 0.54));
    if (label.visible) occupied.current.push({ horizontal: projected.x, vertical: projected.y, width, height });
  }, selected ? -0.5 : 0);
  return (
    <sprite ref={sprite} position={[0, 0, 2.6]} scale={[h * aspect, h, 1]} renderOrder={20}>
      <spriteMaterial map={texture} depthTest={false} transparent sizeAttenuation={false} opacity={dim ? 0.55 : 1} />
    </sprite>
  );
}
