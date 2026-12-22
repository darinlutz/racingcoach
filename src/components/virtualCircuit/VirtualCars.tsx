'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import EnhancedCar, { type CarFrame } from '@/components/car3d/EnhancedCar';
import { adaptiveCap, deviceCap, selectCarLod, type CarLod, type CarQuality } from '@/lib/carEnhancement/lod';
import GenericCar3D from '@/components/car3d/GenericCar3D';
import { acquireModel, releaseModel } from '@/components/car3d/threeModels';
import { useCarModel } from '@/lib/carModels/carModelClient';
import { driverMapLabel } from '@/lib/driverMapLabel';
import { carScreenBox, placeDriverTag, tagSpriteScale, TAG_HEIGHT, TAG_MAX_WIDTH, type ScreenBox } from '@/lib/driverTag';
import { canonicalBounds, normalizationMatrix } from '@/lib/carModels/matrix';
import { liteModelUrl, type ResolvedCarModel } from '@/lib/carModels/modelRules';
import { distanceAt, sampleAt, type LinePose, type TrackLine, type Vec3 } from '@/lib/virtualCircuit/centerline';
import { wheelTravel } from '@/lib/virtualCircuit/wheelMotion';
import { createWheelKit, RacePanels, RaceWheels, type Kit, type RunningGear, type WheelProps } from './RaceWheels';
import { fitWheelFaces } from '@/lib/virtualCircuit/wheelFaces';
import { racePaint } from './racePaint';
import { modelKey, sharedModelKeys } from '@/lib/carModels/bodyHue';

type CarView = {
  quality: CarQuality;
  followedRef: React.RefObject<string | null>;
  rain: boolean;
};
type Visibility = { frustum: THREE.Frustum; cap: CarLod };

// Live, TV and Studio prefer a published enhancement. Only the approved original fallback
// uses the lite pipeline and procedural race paint. Without either, use the generic GT3 car. Where each
// car is comes from `positions`, a Map the scene's motion step fills every frame (live or simulated), read here in
// useFrame: nothing re-renders React per frame. A car sits on the track line at its lap position, pointing along it
// and pitched with the road; live telemetry has no lateral position or roll, so none is drawn. The one
// exception is pit road: a car iRacing says is on it is drawn on pit road, on the half nearest the track while moving
// and on the far half when stopped in the pit lane (pitRoad.ts), eased across rather than jumping.

export type SceneCar = { id: string; number?: string | null; label: string; color: string; carKey: string | null; carName: string | null; dim?: boolean };
// onPitRoad: iRacing says the car is on pit road (drawn on it, not the track); stopped: not moving (in the pit lane,
// drawn on its far half, by the garages)
export type CarPosition = import('@/lib/virtualCircuit/visionDirector').RaceContext & { pct: number; speed: number; onPitRoad?: boolean; stopped?: boolean };
// Where a car on pit road sits across it (pitRoad.ts' pitPlacer), and the land's height for one off the road
// Offsets are from the track's centre line (`centre`), not the racing line the cars otherwise follow
export type PitPlace = { place: (pct: number, stopped: boolean) => { offset: number; yaw: number } | null; centre: (pct: number) => LinePose; heightAt: (x: number, y: number) => number };
export type ModelStatus = 'loading' | 'model' | 'generic';
type LabelSpace = React.RefObject<ScreenBox[]>;

export function VirtualCars({
  quality, followedRef, rain,
  line, dusk,
  cars,
  positionsRef,
  poser,
  pit,
  labels,
  shadows,
  selectedId,
  onModelStatus,
  worldRef,
}: CarView & {
  // Each drawn car's position this frame (the circuit's frame), for the cameras: pit road moves cars off the line
  worldRef?: React.RefObject<Map<string, Vec3>>;
  line: TrackLine;
  dusk: boolean;
  cars: SceneCar[];
  positionsRef: React.RefObject<Map<string, CarPosition>>;
  poser: (pct: number) => LinePose;
  pit: PitPlace | null;
  labels: boolean;
  shadows: boolean;
  selectedId: string | null;
  onModelStatus: (id: string, status: ModelStatus) => void;
}) {
  const [adjust] = useState(() => adaptiveCap(deviceCap(navigator.hardwareConcurrency || 4, (navigator as Navigator & { deviceMemory?: number }).deviceMemory)));
  const visibility = useRef<Visibility>({ frustum: new THREE.Frustum(), cap: 'medium' });
  const projection = useMemo(() => new THREE.Matrix4(), []);
  useFrame(({ camera }, delta) => {
    camera.updateMatrixWorld();
    visibility.current.frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    visibility.current.cap = adjust(delta);
  }, -0.8);
  const occupied: LabelSpace = useRef([]);
  const kit = useMemo(() => createWheelKit(), []);
  useEffect(() => () => kit.dispose(), [kit]);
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
  // Cars whose model another car in the session shares: their textured bodywork takes the driver's colour
  const shared = useMemo(() => sharedModelKeys(cars), [cars]);
  return (
    <group>
      {cars.map((car) => (
        <VirtualCar
          quality={quality} followedRef={followedRef} rain={rain} visibility={visibility}
          kit={kit} line={line} dusk={dusk}
          key={car.id}
          occupied={occupied}
          contact={contact}
          car={car}
          repaint={shared.has(modelKey(car) ?? '')}
          positionsRef={positionsRef}
          poser={poser}
          pit={pit}
          label={labels}
          shadows={shadows}
          selected={car.id === selectedId}
          onModelStatus={onModelStatus}
          worldRef={worldRef}
        />
      ))}
    </group>
  );
}

const euler = new THREE.Euler(0, 0, 0, 'ZYX');

function VirtualCar({
  quality, followedRef, rain, visibility,
  kit, line, dusk,
  occupied,
  contact,
  car,
  repaint,
  positionsRef,
  poser,
  pit,
  label,
  shadows,
  selected,
  onModelStatus,
  worldRef,
}: CarView & {
  visibility: React.RefObject<Visibility>;
  worldRef?: React.RefObject<Map<string, Vec3>>;
  pit: PitPlace | null;
  kit: Kit;
  line: TrackLine;
  dusk: boolean;
  car: SceneCar;
  repaint: boolean;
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
  const gear = useRef<RunningGear>({ travel: 0, curvature: 0, braking: false, close: false });
  const last = useRef({ distance: NaN, session: '', point: new THREE.Vector3(), yaw: 0 });
  const brake = useRef<THREE.MeshBasicMaterial>(null);
  const world = useMemo(() => new THREE.Vector3(), []);
  const sphere = useMemo(() => new THREE.Sphere(new THREE.Vector3(), 3.5), []);
  const frame = useRef<CarFrame>({ distance: 0, delta: 0, curvature: 0, brake: 0, headlights: false, visible: false, lod: 'minimal' });
  const model = useCarModel({ enhanced: true, carKey: car.carKey, carName: car.carName });
  const [failed, setFailed] = useState<string | null>(null);
  const ready = model.status === 'ready' && failed !== model.model.url ? model.model : null;
  const status: ModelStatus = model.status === 'loading' ? 'loading' : ready ? 'model' : 'generic';
  useEffect(() => onModelStatus(car.id, status), [car.id, status, onModelStatus]);

  // On pit road: how far across from the racing line (0) to pit road (1), meters left of the track's centre line and
  // the turn off its heading, all eased so the car glides across
  const lateral = useRef({ weight: 0, offset: 0, yaw: 0 });
  useFrame(({ camera }, delta) => {
    const g = group.current;
    if (!g) return;
    const at = positionsRef.current?.get(car.id);
    if (!at) {
      g.visible = false;
      lateral.current = { weight: 0, offset: 0, yaw: 0 };
      last.current.distance = NaN;
      gear.current.travel = 0;
      frame.current.visible = false;
      frame.current.distance = 0;
      return;
    }
    const pose = poser(at.pct);
    const target = at.onPitRoad && pit ? pit.place(at.pct, !!at.stopped) : null;
    const ease = 1 - Math.exp(-4 * Math.min(delta, 0.1));
    const side = lateral.current;
    side.weight += ((target ? 1 : 0) - side.weight) * ease;
    side.offset += ((target?.offset ?? 0) - side.offset) * ease;
    side.yaw += ((target?.yaw ?? 0) - side.yaw) * ease;
    g.visible = true;
    if (!pit || side.weight < 0.001) {
      g.position.set(pose.position[0], pose.position[1], pose.position[2]);
      // +x forward, +y left, z up (the canonical car frame): turned to the heading, nose up the slope
      euler.set(pose.bank, -pose.pitch, pose.heading, 'ZYX');
    } else {
      const centre = pit.centre(at.pct);
      const w = side.weight;
      const px = centre.position[0] + centre.left[0] * side.offset;
      const py = centre.position[1] + centre.left[1] * side.offset;
      // Off the road's edge (on pit road): on pit road's own surface, level across
      const off = Math.abs(side.offset) > centre.width / 2;
      const pz = off ? Math.max(pit.heightAt(px, py) + 0.03, centre.position[2] - 0.02) : centre.position[2] + Math.tan(centre.bank) * side.offset;
      g.position.set(
        pose.position[0] + (px - pose.position[0]) * w,
        pose.position[1] + (py - pose.position[1]) * w,
        pose.position[2] + (pz - pose.position[2]) * w,
      );
      const turn = Math.atan2(Math.sin(centre.heading + side.yaw - pose.heading), Math.cos(centre.heading + side.yaw - pose.heading));
      euler.set((off ? 0 : centre.bank) * w + pose.bank * (1 - w), -pose.pitch, pose.heading + turn * w, 'ZYX');
    }
    g.rotation.copy(euler);
    worldRef?.current.set(car.id, [g.position.x, g.position.y, g.position.z]);
    const state = gear.current;
    const distance = distanceAt(line, at.pct);
    const session = at.session ?? '';
    const reset = !Number.isFinite(last.current.distance) || last.current.session !== session;
    state.travel = reset ? 0 : wheelTravel(last.current.distance, distance, line.length, delta);
    let curvature = at.steering == null ? sampleAt(line, at.pct).curvature : Math.tan(THREE.MathUtils.clamp(at.steering / 15, -0.48, 0.48)) / 2.7;
    // Pit road can be much shorter than the racing line. Use the drawn path length and
    // heading there, preserving the lap-distance sign and the reset/seek rejection.
    if (side.weight > 0.01 && state.travel !== 0) {
      const meters = g.position.distanceTo(last.current.point);
      state.travel = meters < 0.2 + Math.min(delta, 0.1) * 440 ? Math.sign(state.travel) * meters : 0;
      if (at.steering == null) {
        const turn = euler.z - last.current.yaw;
        curvature = state.travel ? Math.atan2(Math.sin(turn), Math.cos(turn)) / state.travel : 0;
      }
    }
    last.current.point.copy(g.position);
    last.current.yaw = euler.z;
    last.current.distance = distance;
    last.current.session = session;
    state.curvature = THREE.MathUtils.damp(state.curvature, THREE.MathUtils.clamp(curvature, -0.18, 0.18), 15, reset ? 1 : delta);
    state.close = g.getWorldPosition(world).distanceToSquared(camera.position) < 95 ** 2;
    state.braking = (at.brake ?? 0) > 0.03;
    const input = frame.current;
    input.brake = at.brake ?? 0;
    input.headlights = dusk || rain;
    input.rain = rain;
    input.delta = delta;
    input.distance = state.travel;
    input.curvature = state.curvature;
    input.steering = at.steering == null ? undefined : at.steering / 15;
    brake.current?.color.setHex(state.braking ? 0xff3020 : dusk ? 0xc10d08 : 0x7f090b);
  }, -1.5);

  const bounds = useMemo(() => ready && canonicalBounds(ready.normalization, ready.rawBounds), [ready]);
  const screen = useRef<ScreenBox | null>(null);
  // After both the camera and the cars have moved, before any tags are laid out.
  useFrame(({ camera, size }) => {
    const g = group.current;
    if (!g?.visible) return;
    if (ready?.enhanced) {
      const input = frame.current;
      sphere.center.set(0, 0, 0.7).applyMatrix4(g.matrixWorld);
      input.visible = visibility.current.frustum.intersectsSphere(sphere);
      const distance = Math.max(1, sphere.center.distanceTo(camera.position));
      const pixels = 4.6 * size.height * camera.projectionMatrix.elements[5] / (2 * distance);
      input.lod = selectCarLod(pixels, selected || followedRef.current === car.id, input.visible, quality, input.lod, visibility.current.cap);
    }
    screen.current = carScreenBox(bounds ?? undefined, point => {
      world.fromArray(point).applyMatrix4(g.matrixWorld).project(camera);
      return [(1 + world.x) * size.width / 2, (1 - world.y) * size.height / 2, world.z];
    });
    if (screen.current) occupied.current.push(screen.current);
  }, -0.75);

  const paint = useMemo(() => racePaint(car.color), [car.color]);
  const fallback = <>
    <GenericCar3D key={car.color} bodyColor={car.color} race={{ wheels: <RaceWheels kit={kit} gear={gear} />, dusk, brake, paint }} />
    {car.number && <RacePanels number={car.number} color={car.color} />}
  </>;
  const original = ready ? (
    <GlbCar key={ready.url} kit={kit} gear={gear} fallback={fallback} model={ready} color={car.color} shadows={shadows} onFailed={() => setFailed(ready.url)} />
  ) : fallback;
  return (
    <group ref={group} visible={false}>
      <mesh position={[0, 0, 0.035]}>
        <planeGeometry args={[6, 3]} />
        <meshBasicMaterial map={contact} transparent depthWrite={false} polygonOffset polygonOffsetFactor={-3} polygonOffsetUnits={-4} />
      </mesh>
      {ready?.enhanced ? (
        <EnhancedCar key={ready.enhanced.revisionId} asset={ready.enhanced} color={car.color} repaint={repaint} frame={frame} shadows={shadows}
          pending={fallback} fallback={original}
          wheels={root => <UnriggedWheels root={root} model={ready} kit={kit} gear={gear} />} />
      ) : original}
      {(label || selected) && <CarLabel screen={screen} occupied={occupied} text={driverMapLabel(car.label)} color={car.color} selected={selected} dim={!!car.dim} />}
    </group>
  );
}

function UnriggedWheels({ root, model, kit, gear }: WheelProps & { root: THREE.Object3D; model: ResolvedCarModel }) {
  const axles = useMemo(() => fitWheelFaces(root, new THREE.Matrix4(), model.wheelAnchors), [root, model]);
  return axles.length === 4 ? <RaceWheels gear={gear} kit={kit} axles={axles} /> : null;
}

// The model's lighter copy, cloned for this car, with its bodywork (the lite copy paints it white, modelPaint.ts) in
// the driver's color. The clone's materials are its own; the shared geometry is released with the model
function GlbCar({ model, color, shadows, onFailed, kit, gear, fallback }: WheelProps & { fallback: React.ReactNode; model: ResolvedCarModel; color: string; shadows: boolean; onFailed: () => void }) {
  const url = liteModelUrl(model.url);
  const matrix = useMemo(() => new THREE.Matrix4().fromArray(normalizationMatrix(model.normalization, model.rawBounds)), [model]);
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
            if (copy.color && copy.color.r + copy.color.g + copy.color.b > 1.5) {
              copy.color.copy(tint);
              copy.roughness = 0.23;
              copy.metalness = 0.36;
              copy.onBeforeCompile = racePaint(color, matrix);
            }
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
  }, [url, color, shadows, matrix]);
  const axles = useMemo(() => scene ? fitWheelFaces(scene, matrix, model.wheelAnchors) : [], [scene, matrix, model]);
  if (!scene) return fallback;
  return (
    <>
      <group matrixAutoUpdate={false} matrix={matrix}>
        <primitive object={scene} />
      </group>
      {axles.length === 4 && <RaceWheels gear={gear} kit={kit} axles={axles} />}
    </>
  );
}

// The driver's name over the car: a sprite of constant size on screen, drawn by three.js so it goes with the canvas
function CarLabel({ screen, occupied, text, color, selected, dim }: { screen: React.RefObject<ScreenBox | null>; occupied: LabelSpace; text: string; color: string; selected: boolean; dim: boolean }) {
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
  const width = Math.min(TAG_MAX_WIDTH, TAG_HEIGHT * aspect);
  const sprite = useRef<THREE.Sprite>(null);
  const projected = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    const label = sprite.current;
    if (!label?.parent?.visible) return;
    label.visible = false;
    const box = screen.current;
    if (!box) return;
    label.parent.getWorldPosition(projected).project(camera);
    if (projected.z < -1 || projected.z > 1) return;
    const tag = placeDriverTag(box, width, occupied.current);
    if (!tag) return;
    projected.set((tag.left + tag.right) / size.width - 1, 1 - (tag.top + tag.bottom) / size.height, projected.z);
    label.position.copy(label.parent.worldToLocal(projected.unproject(camera)));
    label.scale.set(...tagSpriteScale(size.height, camera.projectionMatrix.elements[5], width));
    label.visible = true;
  }, selected ? -0.5 : 0);
  return (
    <sprite ref={sprite} renderOrder={20}>
      <spriteMaterial map={texture} depthTest={false} depthWrite={false} transparent sizeAttenuation={false} opacity={dim ? 0.55 : 1} />
    </sprite>
  );
}
