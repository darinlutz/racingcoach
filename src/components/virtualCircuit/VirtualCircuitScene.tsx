'use client';

import { useEffect, useMemo, useRef, type ComponentRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Lightformer, OrbitControls, Sky } from '@react-three/drei';
import * as THREE from 'three';
import { CANONICAL_TO_THREE } from '@/lib/carModels/matrix';
import { poser, type LinePose, type Vec3 } from '@/lib/virtualCircuit/centerline';
import { horizonHeight } from '@/lib/virtualCircuit/terrain';
import { cameraArea } from '@/lib/liveMap3d';
import { directVision, type DirectorCue, type Programme } from '@/lib/virtualCircuit/visionDirector';
import type { InstantReplay } from '@/lib/virtualCircuit/instantReplay';
import { demoPositions, stepLivePositions, type DemoCar, type DemoPitStops, type LiveCarInput, type SpeedProfile } from '@/lib/virtualCircuit/carMotion';
import { pitPlacer } from '@/lib/virtualCircuit/pitRoad';
import {
  blimpShot,
  battleShot,
  replayCraneShot,
  cinematicShot,
  fixedShot,
  onboardShot,
  pitLaneCameras,
  pitLaneShot,
  pitShot,
  chaseShot,
  follow,
  followScalar,
  helicopterShot,
  overviewShot,
  toThree,
  tracksideShot,
  type CameraKind,
  type CameraShot,
  type FixedCamera,
} from '@/lib/virtualCircuit/cameras';
import { QUALITY, type CircuitBuild } from '@/lib/virtualCircuit/generate';
import { sunAt } from '@/lib/virtualCircuit/lighting';
import { overcastLight, weatherKey, type SceneWeather } from '@/lib/virtualCircuit/weather';
import type { GraphicsQuality } from '@/lib/virtualCircuit/types';
import { EnvironmentObjects, Trees } from './EnvironmentAssets';
import CircuitEnvironmentGlb from './CircuitEnvironmentGlb';
import { createMaterials, type WetUniforms } from './materials';
import { Rain } from './Rain';
import { TrackMeshes } from './TrackMeshes';
import { VirtualCars, type CarPosition, type ModelStatus, type SceneCar } from './VirtualCars';

// The 3D Virtual Circuit's scene (docs/virtual-circuit.md), loaded only in the browser (VirtualCircuitTab, through
// next/dynamic). Everything is built in the circuit's frame (meters east, north, up) inside one group turned into
// three.js' y-up frame (CANONICAL_TO_THREE, the same matrix the car models use), so the generator, the cars and the
// cameras share one set of numbers. Per frame, in order: the motion step (where every car is: live, eased between the
// page's updates, or the simulated field at the playback clock), the camera rig, then the cars; none of it goes
// through React state. GPU resources (geometry, materials, textures) are disposed of when the scene unmounts or the
// quality changes.

export type DemoClock = { seconds: number; playing: boolean; speed: number };
// Live: the cars the page last published (liveCarsRef). Demo: the simulated field round the speed profile, at the
// playback clock (clockRef), which the scene advances
export type MotionSource = { kind: 'live' } | { kind: 'demo'; profile: SpeedProfile; field: DemoCar[]; pits?: DemoPitStops | null };

export type SceneStats = {
  fps: number;
  frameMs: number;
  triangles: number;
  drawCalls: number;
  geometries: number;
  textures: number;
  programs: number;
  pixelRatio: number;
  cameraLabel: string;
  carsOnTrack: number;
};

export type VirtualCircuitSceneProps = {
  replay: InstantReplay;
  onProgramme: (programme: Programme | null) => void;
  build: CircuitBuild;
  quality: GraphicsQuality;
  // Live/TV have measured solar altitude but no clock for the procedural sky.
  carLights?: boolean;
  carQuality?: import('@/lib/carEnhancement/lod').CarQuality;
  cars: SceneCar[];
  motion: MotionSource;
  liveCarsRef: React.RefObject<LiveCarInput[]>;
  clockRef: React.RefObject<DemoClock>;
  camera: CameraKind;
  selectedId: string | null;
  resetToken: number;
  labels: boolean;
  environment: boolean;
  // Admin Circuit Factory draft GLB (Phase 7). Missing or failed loads keep EnvironmentAssets. Never used on TV.
  environmentGlbUrl?: string | null;
  onEnvironmentGlb?: (ok: boolean) => void;
  timeOfDay: number;
  haze: boolean;
  // The sim's weather (or the toolbar's preset): wet road, puddles, rain and cloud (weather.ts)
  weather: SceneWeather;
  broadcastCameras: FixedCamera[];
  onStats: (stats: SceneStats) => void;
  onModelStatus: (id: string, status: ModelStatus) => void;
  onLeader: (id: string | null) => void;
  onContextLost: () => void;
  // The announcers' latest camera cue, its cars resolved to the scene's ids, and until when it holds (performance.now)
  cueSource?: () => SceneCue | null;
};

export type SceneCue = DirectorCue & { until: number };

const ROOT = new THREE.Matrix4().fromArray(CANONICAL_TO_THREE);

// Canvases being unmounted: R3F calls forceContextLoss on them, which is not the graphics card resetting
const retiring = new WeakSet<HTMLCanvasElement>();

function MarkRetiringOnUnmount() {
  const gl = useThree((state) => state.gl);
  useEffect(() => {
    const canvas = gl.domElement;
    return () => {
      retiring.add(canvas);
    };
  }, [gl]);
  return null;
}

export default function VirtualCircuitScene(props: VirtualCircuitSceneProps) {
  const q = QUALITY[props.quality];
  const { onContextLost } = props;
  return (
    <Canvas
      // A new canvas per quality: shadows and antialiasing are fixed when the renderer is made
      key={props.quality}
      shadows={q.shadows}
      dpr={[1, q.maxDpr]}
      // TV's stage is CSS-scaled: measure layout dimensions so the canvas isn't scaled twice.
      resize={{ offsetSize: true }}
      gl={{ antialias: q.antialias, powerPreference: 'high-performance', logarithmicDepthBuffer: false }}
      camera={{ fov: 40, near: 0.5, far: 12000, position: [0, 900, 900] }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 0.9;
        const canvas = gl.domElement;
        canvas.addEventListener('webglcontextlost', (event) => {
          event.preventDefault();
          if (!retiring.has(canvas)) onContextLost();
        });
      }}
      style={{ width: '100%', height: '100%', display: 'block' }}
    >
      <MarkRetiringOnUnmount />
      <SceneContent {...props} />
    </Canvas>
  );
}

function SceneContent({
  replay,
  onProgramme,
  build,
  quality,
  carQuality,
  carLights,
  cars,
  motion,
  liveCarsRef,
  clockRef,
  camera,
  selectedId,
  resetToken,
  labels,
  environment,
  environmentGlbUrl,
  onEnvironmentGlb,
  timeOfDay,
  haze,
  weather,
  broadcastCameras,
  onStats,
  onModelStatus,
  onLeader,
  cueSource,
}: VirtualCircuitSceneProps) {
  const q = QUALITY[quality];
  const gl = useThree((s) => s.gl);
  const [curbA, curbB] = build.curbColors ?? [];
  const materials = useMemo(
    () => createMaterials(q.textureSize, Math.min(q.anisotropy, gl.capabilities.getMaxAnisotropy()), curbA && curbB ? [curbA, curbB] : undefined),
    [q.textureSize, q.anisotropy, gl, curbA, curbB]
  );
  useEffect(() => () => materials.dispose(), [materials]);
  const pose = useMemo(() => poser(build.racingLine), [build]);
  const pitPlace = useMemo(() => {
    if (!build.pit) return null;
    const primary = pitPlacer(build.line, build.pit);
    const secondary = build.secondaryPit && pitPlacer(build.line, build.secondaryPit);
    const place = secondary ? (pct: number, stopped: boolean) => primary(pct, stopped) ?? secondary(pct, stopped) : primary;
    return { place, centre: poser(build.line), heightAt: build.terrain.heightAt };
  }, [build]);
  const positionsRef = useRef(new Map<string, CarPosition>());
  const worldRef = useRef(new Map<string, Vec3>());
  const pitCameras = useMemo(() => [build.pit, build.secondaryPit].flatMap(pit =>
    pit ? pitLaneCameras(build.line, pit) : []), [build]);
  const followedRef = useRef<string | null>(null);
  const overcast = useMemo(() => overcastLight(weather), [weather]);
  const sun = useMemo(() => {
    const daylight = sunAt(timeOfDay);
    const dimmed = { ...daylight, intensity: daylight.intensity * overcast.sun, ambient: daylight.ambient * overcast.ambient };
    return haze ? { ...dimmed, intensity: dimmed.intensity * 0.55 } : dimmed;
  }, [timeOfDay, haze, overcast]);
  // Under cloud the fog and the reflected sky go grey
  const fogColor = sun.elevation > 0 ? new THREE.Color('#b9c8d4').lerp(new THREE.Color('#8e979f'), weather.cloud).getStyle() : '#1b2330';
  const reflectedSky = sun.elevation > 0 ? new THREE.Color('#5d6a76').lerp(new THREE.Color('#9aa3ab'), weather.cloud).multiplyScalar(0.35 + 0.65 * Math.min(1, sun.ambient * 1.4)) : new THREE.Color('#0d1118');
  const targetRef = useRef<Vec3>([0, 0, 0]);
  // Long circuits put the overview camera farther away than the usual visibility range.
  // Keep weather haze beyond the foreground as the camera pulls back or changes shots.
  const fog = useRef<THREE.Fog>(null);
  useFrame(({ camera: view }) => {
    if (!fog.current) return;
    const [x, y, z] = targetRef.current;
    const distance = Math.hypot(view.position.x - x, view.position.y - z, view.position.z + y);
    const far = haze ? 3200 : overcast.fogFar;
    fog.current.near = Math.max(haze ? 120 : overcast.fogNear, distance - far * 0.5);
    fog.current.far = Math.max(far, distance * 1.6);
  }, -1);

  return (
    <>
      <Motion replay={replay} build={build} motion={motion} liveCarsRef={liveCarsRef} clockRef={clockRef} positionsRef={positionsRef} selectedId={selectedId} followedRef={followedRef} onLeader={onLeader} />
      <CameraRig
        replay={replay}
        onProgramme={onProgramme}
        selectedId={selectedId}
        demo={motion.kind === 'demo' ? clockRef : null}
        build={build}
        kind={camera}
        pose={pose}
        positionsRef={positionsRef}
        followedRef={followedRef}
        resetToken={resetToken}
        broadcastCameras={broadcastCameras}
        targetRef={targetRef}
        worldRef={worldRef}
        pitCameras={pitCameras}
        cueSource={cueSource}
      />
      <Lighting sun={sun} cloud={weather.cloud} shadows={q.shadows} shadowMapSize={q.shadowMapSize} targetRef={targetRef} />
      <SkyDome sun={sun} haze={haze} turbidity={overcast.turbidity} cloud={weather.cloud} />
      <fog ref={fog} attach="fog" args={[fogColor, haze ? 120 : overcast.fogNear, haze ? 3200 : overcast.fogFar]} />
      <WeatherClock wet={materials.wet} weather={weather} />
      <Rain weather={weather} maxDrops={RAIN_DROPS[quality]} dusk={timeOfDay < 7 || timeOfDay > 18} />
      {/* Reflections for the cars' paint and the wet road: a few soft lights rendered once, no image files (and no
          Drei presets), over the sky's color when it's wet or cloudy so puddles mirror a grey sky, not black. Redone
          only when the weather really changes (weatherKey) */}
      <Environment key={weatherKey(weather)} resolution={64} frames={1}>
        {(weather.cloud > 0.3 || weather.wetness > 0) && <color attach="background" args={[reflectedSky]} />}
        <Lightformer form="rect" intensity={1.2} position={[0, 8, 0]} rotation={[Math.PI / 2, 0, 0]} scale={[20, 20, 1]} />
        <Lightformer form="rect" intensity={0.6} position={[10, 2, 0]} rotation={[0, -Math.PI / 2, 0]} scale={[10, 4, 1]} />
        <Lightformer form="rect" intensity={0.6} position={[-10, 2, 0]} rotation={[0, Math.PI / 2, 0]} scale={[10, 4, 1]} />
      </Environment>
      {environment && environmentGlbUrl ? (
        <CircuitEnvironmentGlb url={environmentGlbUrl} shadows={q.shadows} onStatus={onEnvironmentGlb ?? (() => undefined)} />
      ) : null}
      <group matrixAutoUpdate={false} matrix={ROOT}>
        <GroundBeyond build={build} material={materials.terrain} />
        <TrackMeshes build={build} materials={materials} shadows={q.shadows} />
        {environment && <EnvironmentObjects objects={build.objects} quality={quality} />}
        {environment && <group>
          <Trees trees={build.trees} shadows={q.shadows && quality !== 'medium'} />
        </group>}
        <VirtualCars
          quality={carQuality ?? (quality === 'low' ? 'performance' : quality === 'medium' ? 'balanced' : quality)}
          followedRef={followedRef}
          rain={weather.rain > 0.01 || weather.wetness > 0.4}
          line={build.racingLine}
          dusk={carLights ?? (timeOfDay < 7 || timeOfDay > 18)}
          cars={cars}
          positionsRef={positionsRef}
          poser={pose}
          pit={pitPlace}
          labels={labels}
          shadows={q.shadows}
          selectedId={selectedId}
          onModelStatus={onModelStatus}
          worldRef={worldRef}
        />
      </group>
      {camera === 'orbit' && <OrbitControlsFollow pose={pose} positionsRef={positionsRef} followedRef={followedRef} resetToken={resetToken} />}
      <StatsProbe onStats={onStats} positionsRef={positionsRef} cameraLabel={camera} maxDpr={q.maxDpr} />
    </>
  );
}

// Raindrops drawn round the camera at each graphics quality, at the heaviest rain
const RAIN_DROPS: Record<GraphicsQuality, number> = { low: 1500, medium: 4000, high: 7000, ultra: 10000 };

// The wet materials' uniforms, eased towards the weather over a couple of seconds (a preset changes at once, the
// sim's weather slowly), and the clock the puddles' rain rings run on
function WeatherClock({ wet, weather }: { wet: WetUniforms; weather: SceneWeather }) {
  useFrame((_, delta) => stepWet(wet, weather, Math.min(delta, 0.1)));
  return null;
}

function stepWet(wet: WetUniforms, weather: SceneWeather, dt: number) {
  const ease = 1 - Math.exp(-dt * 1.5);
  wet.uWet.value += (weather.wetness - wet.uWet.value) * ease;
  wet.uPuddles.value += (weather.puddles - wet.uPuddles.value) * ease;
  wet.uDryLine.value += (weather.dryLine - wet.uDryLine.value) * ease;
  wet.uRain.value += (weather.rain - wet.uRain.value) * ease;
  wet.uTime.value = (wet.uTime.value + dt) % 600;
}

// The sky, never fogged (the fog is for the land: a fogged sky dome is a white wall)
function SkyDome({ sun, haze, turbidity, cloud }: { sun: ReturnType<typeof sunAt>; haze: boolean; turbidity: number; cloud: number }) {
  const ref = useRef<ComponentRef<typeof Sky>>(null);
  useFrame(({ camera }) => { ref.current?.position.copy(camera.position); });
  return (
    <Sky
      ref={ref}
      material-fog={false}
      distance={9500}
      sunPosition={toThree([sun.direction[0] * 1000, sun.direction[1] * 1000, sun.direction[2] * 1000])}
      turbidity={haze ? Math.max(16, turbidity) : turbidity}
      rayleigh={(sun.elevation > 0 ? 0.8 : 0.3) * (1 - 0.7 * cloud)}
      mieCoefficient={0.003 + 0.02 * cloud}
      mieDirectionalG={0.8}
    />
  );
}

// Flat land out to the horizon below the entire modelled terrain, with a skirt from the
// terrain's edges down to it, so the circuit never sits on a slab. Decorative, and fades into the fog
function GroundBeyond({ build, material }: { build: CircuitBuild; material: THREE.Material }) {
  const { ground, skirt, z } = useMemo(() => {
    const t = build.terrain;
    const edge: [number, number, number][] = [];
    const node = (i: number, j: number): [number, number, number] => [t.minX + i * t.cell, t.minY + j * t.cell, t.heights[j * t.cols + i]];
    for (let i = 0; i < t.cols - 1; i++) edge.push(node(i, 0));
    for (let j = 0; j < t.rows - 1; j++) edge.push(node(t.cols - 1, j));
    for (let i = t.cols - 1; i > 0; i--) edge.push(node(i, t.rows - 1));
    for (let j = t.rows - 1; j > 0; j--) edge.push(node(0, j));
    const low = horizonHeight(t);
    const tint = [0.86, 0.9, 0.84];
    // Spread the drop to the horizon over a slope. A vertical skirt samples a
    // single row of the regional photo, visibly streaking deep valleys in overview.
    const cx = t.minX + ((t.cols - 1) * t.cell) / 2;
    const cy = t.minY + ((t.rows - 1) * t.cell) / 2;
    const apron = t.landscape ? Math.min(1800, (build.line.bounds.maxZ - low) * 4) : 0;
    const n = edge.length;
    const positions = new Float32Array(n * 2 * 3);
    const colors = new Float32Array(n * 2 * 3);
    const uvs = new Float32Array(n * 2 * 2);
    const indices: number[] = [];
    edge.forEach(([x, y, h], k) => {
      const scale = apron / Math.max(1, Math.hypot(x - cx, y - cy));
      positions.set([x, y, h, x + (x - cx) * scale, y + (y - cy) * scale, low], k * 6);
      colors.set([...tint, ...tint], k * 6);
      uvs.set([k * 0.5, h / 6, k * 0.5, low / 6], k * 4);
      const a = k * 2;
      const b = ((k + 1) % n) * 2;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    });
    const skirt = new THREE.BufferGeometry();
    skirt.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    skirt.setAttribute('landUV', new THREE.BufferAttribute(new Float32Array(n * 2 * 4).fill(0).map((_, index) => index % 4 === 2 ? 20 : 0), 4));
    skirt.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    skirt.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    skirt.setIndex(indices);
    // Lit like the ground around it, not as a wall facing away from the sun
    skirt.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 2 * 3).map((_, i) => (i % 3 === 2 ? 1 : 0)), 3));
    const ground = new THREE.CircleGeometry(40000, 48);
    const groundColors = new Float32Array(ground.attributes.position.count * 3);
    for (let i = 0; i < groundColors.length; i += 3) groundColors.set(tint, i);
    ground.setAttribute('color', new THREE.BufferAttribute(groundColors, 3));
    ground.setAttribute('landUV', new THREE.BufferAttribute(new Float32Array(ground.attributes.position.count * 4).map((_, index) => index % 4 === 2 ? 20 : 0), 4));
    const uv = ground.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 12000, uv.getY(i) * 12000);
    return { ground, skirt, z: low };
  }, [build]);
  useEffect(
    () => () => {
      ground.dispose();
      skirt.dispose();
    },
    [ground, skirt]
  );
  const t = build.terrain;
  const cx = t.minX + ((t.cols - 1) * t.cell) / 2;
  const cy = t.minY + ((t.rows - 1) * t.cell) / 2;
  return (
    <>
      <mesh geometry={ground} material={material} position={[cx, cy, z]} receiveShadow />
      <mesh geometry={skirt} material={material} />
    </>
  );
}

// Every car's place this frame: the live field eased between the page's updates, or the simulated field at the
// playback clock. Also which car the cameras follow: the selected one, else the leader (simulated) or the first car
function Motion({
  replay,
  build,
  motion,
  liveCarsRef,
  clockRef,
  positionsRef,
  selectedId,
  followedRef,
  onLeader,
}: {
  replay: InstantReplay;
  build: CircuitBuild;
  motion: MotionSource;
  liveCarsRef: React.RefObject<LiveCarInput[]>;
  clockRef: React.RefObject<DemoClock>;
  positionsRef: React.RefObject<Map<string, CarPosition>>;
  selectedId: string | null;
  followedRef: React.RefObject<string | null>;
  onLeader: (id: string | null) => void;
}) {
  const livePcts = useRef(new Map<string, number>());
  const velocities = useRef(new Map<string, number>());
  const lastLeader = useRef<string | null>(null);
  useFrame((_, delta) => {
    const map = positionsRef.current;
    const dt = Math.min(delta, 0.1);
    let leader: string | null = null;
    if (motion.kind === 'demo') {
      const clock = clockRef.current;
      if (clock.playing) clock.seconds += dt * clock.speed;
      const seconds = clock.seconds;
      if (replay.snapshot() === 'buffering') {
        replay.primeDemo(seconds, time => new Map(demoPositions(motion.profile, motion.field, time, motion.pits).map(car => [
          car.id, { pct: car.pct, speed: car.speed, brake: car.brake, session: 'demo', lap: car.lap, measuredSpeed: true, onPitRoad: car.onPitRoad, stopped: car.speed < 0.5 },
        ])));
      }
      map.clear();
      let best = -Infinity;
      for (const p of demoPositions(motion.profile, motion.field, seconds, motion.pits)) {
        map.set(p.id, { pct: p.pct, speed: p.speed, brake: p.brake, session: 'demo', lap: p.lap, measuredSpeed: true, onPitRoad: p.onPitRoad, stopped: p.speed < 0.5 });
        if (p.lap + p.pct > best) {
          best = p.lap + p.pct;
          leader = p.id;
        }
      }
    } else {
      const cars = liveCarsRef.current;
      stepLivePositions(livePcts.current, cars, performance.now(), delta, build.line.length, velocities.current);
      map.clear();
      for (const car of cars) {
        const pct = livePcts.current.get(car.id);
        // Stopped: under about 2 mph round the lap (iRacing sends no speed for the field's cars, only their pace)
        if (pct != null) map.set(car.id, { ...car, pct, stopped: Math.abs(velocities.current.get(car.id) ?? 0) * build.line.length < 0.9 });
      }
      leader = (cars.find(car => car.position === 1 && map.has(car.id)) ?? cars.find(car => map.has(car.id)))?.id ?? null;
    }
    replay.frame(motion.kind === 'demo' ? clockRef.current.seconds : performance.now() / 1000, dt, map, motion.kind === 'live' || clockRef.current.playing);
    followedRef.current = replay.snapshot() === 'playing'
      ? (replay.subject && map.has(replay.subject) ? replay.subject : map.keys().next().value ?? null)
      : selectedId && map.has(selectedId) ? selectedId : leader;
    if (leader !== lastLeader.current) {
      lastLeader.current = leader;
      onLeader(leader);
    }
  }, -3);
  return null;
}

// The camera: each kind's shot (cameras.ts) for the followed car, eased towards every frame so a change of shot or
// of car glides; trackside and broadcast cameras cut between cameras, as TV does. Orbit is the user's, with
// OrbitControls following the car (OrbitControlsFollow)
function CameraRig({
  replay,
  build,
  kind: requested,
  selectedId,
  demo,
  onProgramme,
  pose,
  positionsRef,
  followedRef,
  resetToken,
  broadcastCameras,
  targetRef,
  worldRef,
  pitCameras,
  cueSource,
}: {
  worldRef: React.RefObject<Map<string, Vec3>>;
  pitCameras: ReturnType<typeof pitLaneCameras>;
  cueSource?: () => SceneCue | null;
  build: CircuitBuild;
  kind: CameraKind;
  replay: InstantReplay;
  selectedId: string | null;
  demo: React.RefObject<DemoClock> | null;
  onProgramme: (programme: Programme | null) => void;
  pose: (pct: number) => LinePose;
  positionsRef: React.RefObject<Map<string, CarPosition>>;
  followedRef: React.RefObject<string | null>;
  resetToken: number;
  broadcastCameras: FixedCamera[];
  targetRef: React.RefObject<Vec3>;
}) {
  const programme = useRef<Programme | null>(null);
  const previousSubject = useRef<string | undefined>(undefined);
  const previousAnchor = useRef<Vec3 | null>(null);
  const nextUpdate = useRef(0);
  const rigRef = useRef<{ eye: Vec3 | null; target: Vec3; fov: number; kind: CameraKind | null; since: number; fixedId: string | null; reset: number; seconds: number }>({
    eye: null,
    target: [0, 0, 0],
    fov: 40,
    kind: null,
    since: 0,
    fixedId: null,
    reset: -1,
    seconds: 0,
  });
  useFrame((state, delta) => {
    const camera = state.camera as THREE.PerspectiveCamera;
    const size = state.size;
    const s = rigRef.current;
    const dt = Math.min(delta, 0.1);
    s.seconds += dt;
    if (requested === 'director' && (s.seconds >= nextUpdate.current || s.reset !== resetToken)) {
      const entries = Array.from(positionsRef.current, ([id, car]) => ({ ...car, id }));
      if (demo) {
        entries.sort((first, second) => (second.lap ?? 0) + second.pct - (first.lap ?? 0) - first.pct);
        entries.forEach((entry, index) => { entry.position = index + 1; });
      }
      const asked = cueSource?.() ?? null;
      const held = asked && performance.now() < asked.until ? asked : null;
      programme.current = directVision(entries, s.reset === resetToken ? programme.current : null, selectedId, demo?.current.seconds ?? s.seconds, build.line.length, held);
      onProgramme(programme.current);
      nextUpdate.current = s.seconds + 0.25;
    } else if (requested !== 'director' && programme.current) {
      programme.current = null;
      nextUpdate.current = 0;
      onProgramme(null);
    }
    const active = programme.current;
    if (active && positionsRef.current.has(active.subject.id)) followedRef.current = active.subject.id;
    const replaying = replay.snapshot() === 'playing';
    const kind = replaying ? (replay.progress < 0.3 ? 'helicopter' : replay.progress < 0.68 ? 'chase' : 'cinematic') : active?.shot ?? requested;
    const id = followedRef.current;
    const at = id ? positionsRef.current.get(id) : undefined;
    const carPose = pose(at?.pct ?? 0);
    const anchor = previousAnchor.current;
    previousAnchor.current = carPose.position;
    const tracking = kind === 'chase' || kind === 'helicopter' || kind === 'cinematic';
    const jump = tracking && anchor && Math.hypot(carPose.position[0] - anchor[0], carPose.position[1] - anchor[1]) > 90;
    const snap = replaying || jump || s.eye === null || s.reset !== resetToken || kind === 'onboard' || (!!active && (s.kind !== kind || active.subject.id !== previousSubject.current));
    if (!snap && tracking && s.kind === kind && anchor && s.eye) {
      for (let axis = 0; axis < 3; axis++) {
        const change = carPose.position[axis] - anchor[axis];
        s.eye[axis] += change;
        s.target[axis] += change;
      }
    }
    previousSubject.current = active?.subject.id;
    s.reset = resetToken;
    if (s.kind !== kind) {
      s.kind = kind;
      s.since = s.seconds;
      s.fixedId = null;
    }
    if (kind === 'orbit') {
      // OrbitControls has the camera; the shadows still follow what it looks at
      targetRef.current = carPose.position;
      s.eye = null;
      return;
    }
    let shot: CameraShot | null = null;
    let cut = false;
    if (kind === 'overview') shot = overviewShot(build.line, s.seconds, size.width / Math.max(1, size.height));
    else if (kind === 'helicopter') shot = helicopterShot(carPose, s.seconds);
    else if (kind === 'blimp') shot = blimpShot(build.line, carPose);
    else if (kind === 'chase') shot = chaseShot(carPose);
    else if (kind === 'onboard') shot = onboardShot(carPose);
    else if (kind === 'cinematic') shot = replaying ? replayCraneShot(carPose, replay.progress) : cinematicShot(carPose, s.seconds);
    else if (kind === 'pit' && build.pit) {
      // The pit wall's cameras on the car while it's on pit road, else the view down the lane
      const world = id ? worldRef.current.get(id) : undefined;
      shot = at?.onPitRoad && world ? pitLaneShot(pitCameras, { pct: at.pct, position: world, stopped: !!at.stopped }) : null;
      if (shot && shot.label !== s.fixedId) {
        cut = s.fixedId !== null;
        s.fixedId = shot.label ?? null;
      }
      shot ??= pitShot(build.line, build.pit);
    }
    else if (kind === 'battle') {
      let closest = 55 / build.line.length;
      let rival = null;
      if (at) for (const [otherId, other] of positionsRef.current) {
        if (active && active.rivalId !== otherId) continue;
        if (otherId === id || other.session !== at.session || other.unavailable) continue;
        const difference = Math.abs(at.pct - other.pct);
        const gap = Math.min(difference, 1 - difference);
        if (gap < closest) {
          closest = gap;
          rival = other;
        }
      }
      shot = battleShot(carPose, rival ? pose(rival.pct) : null);
    } else if (kind.startsWith('cam')) {
      const camera = broadcastCameras.find(item => item.id === `cam:${kind.slice(3)}`);
      if (camera) shot = fixedShot(camera);
    }
    else if (kind === 'trackside') {
      shot = tracksideShot(build.cameras, carPose);
      if (shot && shot.label !== s.fixedId) {
        cut = s.fixedId !== null;
        s.fixedId = shot.label ?? null;
      }
    } else if (kind === 'broadcast') {
      // The 3D Camera Manager's camera for the quarter of the lap the car is in, pointed at the car
      const cam = broadcastCameras[cameraArea(at?.pct ?? 0)];
      if (cam) {
        const d = Math.hypot(cam.eye[0] - carPose.position[0], cam.eye[1] - carPose.position[1], cam.eye[2] - carPose.position[2]);
        const fov = Math.min(cam.fov ?? 40, Math.max(6, (2 * Math.atan(18 / Math.max(1, d)) * 180) / Math.PI));
        shot = { eye: cam.eye, target: [carPose.position[0], carPose.position[1], carPose.position[2] + 0.8], fov, label: cam.label };
        if (cam.id !== s.fixedId) {
          cut = s.fixedId !== null;
          s.fixedId = cam.id;
        }
      } else shot = chaseShot(carPose);
    }
    if (!shot) shot = chaseShot(carPose);
    // A change of kind glides for about two seconds; within a kind each eases at its own pace
    const transition = Math.min(1, (s.seconds - s.since) / 1.6);
    const eyeRate = 2.2 + transition * (kind === 'chase' ? 8 : kind === 'overview' ? -1 : 1.3);
    const targetRate = 2.8 + transition * (kind === 'chase' ? 11 : 3.2);
    if (snap || cut || !s.eye) {
      s.eye = shot.eye;
      s.fov = shot.fov;
    } else {
      s.eye = follow(s.eye, shot.eye, eyeRate, dt);
      s.fov = followScalar(s.fov, shot.fov, 3, dt);
    }
    s.target = snap || cut ? shot.target : follow(s.target, shot.target, targetRate, dt);
    targetRef.current = s.target;
    const [ex, ey, ez] = toThree(s.eye);
    const [tx, ty, tz] = toThree(s.target);
    camera.position.set(ex, ey, ez);
    camera.lookAt(tx, ty, tz);
    // The near plane in step with how far away things are, so depth stays precise close up and far away
    const distance = Math.hypot(ex - tx, ey - ty, ez - tz);
    const near = Math.min(5, Math.max(0.1, distance / 400));
    const far = Math.max(12000, Math.ceil(distance * 2 / 1000) * 1000);
    if (camera.far !== far || Math.abs(camera.near - near) > near * 0.2 || Math.abs(camera.fov - s.fov) > 0.01) {
      camera.near = near;
      camera.far = far;
      camera.fov = s.fov;
      camera.updateProjectionMatrix();
    }
  }, -2);
  return null;
}

// Orbit: the user turns and zooms round the followed car with the mouse or touch, and the camera is carried along
// with the car as it drives
function OrbitControlsFollow({
  pose,
  positionsRef,
  followedRef,
  resetToken,
}: {
  pose: (pct: number) => LinePose;
  positionsRef: React.RefObject<Map<string, CarPosition>>;
  followedRef: React.RefObject<string | null>;
  resetToken: number;
}) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const placedRef = useRef<number | null>(null);
  useFrame((state) => {
    const camera = state.camera as THREE.PerspectiveCamera;
    const c = controls.current;
    if (!c) return;
    const id = followedRef.current;
    const at = id ? positionsRef.current.get(id) : undefined;
    const p = pose(at?.pct ?? 0);
    const [x, y, z] = toThree([p.position[0], p.position[1], p.position[2] + 0.8]);
    if (placedRef.current !== resetToken) {
      placedRef.current = resetToken;
      const back = toThree([p.position[0] - p.tangent[0] * 3.5 + p.left[0] * 6, p.position[1] - p.tangent[1] * 3.5 + p.left[1] * 6, p.position[2] + 1.45 - 3.5 * Math.tan(p.pitch)]);
      camera.position.set(...back);
      camera.near = 0.1;
      camera.fov = 45;
      camera.updateProjectionMatrix();
      c.target.set(x, y, z);
    } else {
      camera.position.add(new THREE.Vector3(x - c.target.x, y - c.target.y, z - c.target.z));
      c.target.set(x, y, z);
    }
    c.update();
  }, -1);
  return <OrbitControls ref={controls} enableDamping dampingFactor={0.12} minDistance={4} maxDistance={900} maxPolarAngle={Math.PI * 0.49} makeDefault />;
}

// The sun and sky light. The sun's shadows cover about 300 m round what the camera looks at, moved with it, so
// they stay sharp wherever the camera goes
function Lighting({ sun, cloud, shadows, shadowMapSize, targetRef }: { sun: ReturnType<typeof sunAt>; cloud: number; shadows: boolean; shadowMapSize: number; targetRef: React.RefObject<Vec3> }) {
  const light = useRef<THREE.DirectionalLight>(null);
  const aim = useMemo(() => new THREE.Object3D(), []);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    scene.add(aim);
    return () => {
      scene.remove(aim);
    };
  }, [scene, aim]);
  useEffect(() => {
    if (light.current) light.current.target = aim;
  }, [aim]);
  useFrame(() => {
    const l = light.current;
    if (!l) return;
    const t = targetRef.current;
    // Snapped to a 4 m grid so the shadows don't shimmer as the camera moves
    const snapped: Vec3 = [Math.round(t[0] / 4) * 4, Math.round(t[1] / 4) * 4, t[2]];
    const [ax, ay, az] = toThree(snapped);
    const [dx, dy, dz] = toThree(sun.direction);
    aim.position.set(ax, ay, az);
    l.position.set(ax + dx * 600, ay + Math.max(0.05, dy) * 600, az + dz * 600);
    aim.updateMatrixWorld();
  });
  const sunColor = sun.elevation < 12 && cloud < 0.6 ? '#ffc58a' : cloud > 0.6 ? '#e6eaee' : '#fff4e2';
  const skyLight = cloud > 0.5 ? '#d5dbe1' : '#cfe3ff';
  return (
    <>
      <hemisphereLight args={[skyLight, '#4a5a3a', sun.ambient]} />
      <directionalLight
        ref={light}
        color={sunColor}
        intensity={sun.intensity}
        castShadow={shadows && sun.intensity > 0}
        shadow-mapSize={[shadowMapSize, shadowMapSize]}
        shadow-camera-left={-160}
        shadow-camera-right={160}
        shadow-camera-top={160}
        shadow-camera-bottom={-160}
        shadow-camera-near={1}
        shadow-camera-far={1400}
        shadow-bias={-0.0004}
        shadow-normalBias={0.6}
      />
    </>
  );
}

// What the diagnostics panel shows, measured over half a second: frames per second, the renderer's own counts
function StatsProbe({ onStats, positionsRef, cameraLabel, maxDpr }: { onStats: (s: SceneStats) => void; positionsRef: React.RefObject<Map<string, CarPosition>>; cameraLabel: string; maxDpr: number }) {
  const acc = useRef({ frames: 0, since: 0, slow: 0, fast: 0 });
  useFrame((state, delta) => {
    const gl = state.gl;
    const a = acc.current;
    if (a.since === 0) a.since = performance.now();
    a.frames++;
    if (delta > 1) {
      a.since = performance.now();
      a.frames = a.slow = a.fast = 0;
      return;
    }
    const now = performance.now();
    if (now - a.since < 500) return;
    const seconds = (now - a.since) / 1000;
    const fps = a.frames / seconds;
    a.slow = fps < 40 ? a.slow + 1 : 0;
    a.fast = fps > 57 ? a.fast + 1 : 0;
    const current = gl.getPixelRatio();
    const limit = Math.min(window.devicePixelRatio, maxDpr);
    if (a.slow >= 4 && current > 1) {
      state.setDpr(Math.max(1, current - 0.25));
      a.slow = 0;
    } else if (a.fast >= 12 && current < limit) {
      state.setDpr(Math.min(limit, current + 0.25));
      a.fast = 0;
    }
    onStats({
      fps,
      frameMs: (seconds * 1000) / a.frames,
      triangles: gl.info.render.triangles,
      drawCalls: gl.info.render.calls,
      geometries: gl.info.memory.geometries,
      textures: gl.info.memory.textures,
      programs: gl.info.programs?.length ?? 0,
      pixelRatio: gl.getPixelRatio(),
      cameraLabel,
      carsOnTrack: positionsRef.current.size,
    });
    a.frames = 0;
    a.since = now;
  });
  return null;
}
