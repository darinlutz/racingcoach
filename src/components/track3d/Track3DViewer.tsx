'use client';

import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react';
import { loadCesium, type CesiumModule } from './cesiumLoader';
import { googleTileset, satelliteImagery, terrainFor, type MapMode, type TileCounts } from './providers';
import type { GraphicsSettings } from '@/lib/track3d/mapAccess';
import {
  boundsOf,
  drawnHeight,
  groundOffset,
  heightModel,
  samplePoints,
  stretch,
  type LapLine3D,
  type LapPoint3D,
} from '@/lib/track3d/geometry';
import { wallRuns } from '@/lib/track3d/telemetryWalls';
import type { Track3dServices } from '@/lib/track3d/mapServices';
import type { CarPose } from '@/lib/track3d/playback';
import { easeShare, easeView, rigView, type CameraSettings, type RigCar, type RigView, type Vec3 } from '@/lib/track3d/cameraRig';
import { multiply, rotationZ, scaling, type Mat4 } from '@/lib/carModels/matrix';
import { liteModelUrl } from '@/lib/carModels/modelRules';

// The 3D track engine (docs/track-3d-analysis.md): CesiumJS with the provider layer's imagery and terrain, the laps'
// driving lines and the track's outline, and the camera. Knows nothing of Lap Compare: it's given lines, so Live
// Racing or the TV can give it live ones later. One Cesium viewer for the component's life, destroyed on unmount;
// a mode change swaps imagery and terrain in it without rebuilding the scene, and a change of exaggeration or focus
// only moves the lines' positions.

// dashed: drawn dashed (an approximate line, or the outline as a line); width overrides LINE_WIDTH; opacity 0-1
export type ViewerLine = { id: string; color: string; line: LapLine3D; dashed?: boolean; width?: number; opacity?: number };
// A translucent telemetry wall standing on a line's drawn points (src/lib/track3d/telemetryWalls.ts): each point's
// height (m above the line) and color, drawn in runs of one color
export type ViewerWall = { id: string; lineId: string; points: LapPoint3D[]; heights: number[]; colors: string[]; opacity: number };
// What the pointer is on: a drawn point of a line (or of its wall), and where on the screen it is
export type ViewerHit = { lineId: string; point: LapPoint3D; x: number; y: number };
export type CameraCommand = { kind: 'overview' | 'overhead' | 'focus'; seq: number };
// A point drawn on the ground (the Track Map Manager's control points) and a straight line between two (a point's
// residual), always visible over the imagery
// alt: a lap point's altitude, so the marker sits on that lap's drawn line (else on the ground)
export type ViewerMarker = { id: string; lat: number; lon: number; color: string; label?: string; size?: number; alt?: number };
export type ViewerSegment = { id: string; from: [number, number]; to: [number, number]; color: string };
// A lap's car (phase 4): where it is (playback.ts's pose, on its drawn line), its approved GLB (the file's address and
// its normalization into the canonical car frame, src/lib/carModels/matrix.ts; the generic car's, genericCarGlb.ts, for a car
// without one) or null for the stand-in box while it loads,
// its display scale (1 is true size), its label and its trail. `dim` draws it faded (its lap doesn't reach here);
// `hidden` leaves the car itself out (the Driver Perspective camera sits in it)
export type ViewerCar = {
  id: string;
  color: string;
  pose: CarPose;
  model: { url: string; normalization: Mat4 } | null;
  scale: number;
  label: string | null;
  trail: { lat: number; lon: number; alt: number }[] | null;
  dim?: boolean;
  hidden?: boolean;
};
// The camera rig (cameraRig.ts): the settings, and the corner the clock is in as drawn points for Corner Focus and
// Trackside
export type ViewerRig = { settings: CameraSettings; corner: { lat: number; lon: number; alt: number }[] | null; carScale: number };
// A saved view: heading and pitch in degrees, range in meters from the lines' middle (TrackMapConfigurations' default
// camera)
export type HomeView = { heading: number; pitch: number; rangeM: number };
export type GroundPick = { lat: number; lon: number };
// What a parent can ask the viewer: the camera as a HomeView, to save it
export type ViewerHandle = { currentView(): HomeView | null };
// While dragMode isn't 'none', dragging on the map is the parent's (the camera holds still) and onDrag gets where it
// started, moves and ends on the ground
export type TerrainState = 'on' | 'off' | 'failed';
export type ViewerStatus = { phase: 'loading' | 'ready' | 'failed'; error?: string; terrain: TerrainState };

// Lines float this far above the ground they're drawn on (m), so they don't flicker into it
const LIFT = { flat: 0.4, terrain: 1.5 };
const LINE_WIDTH = 4;
const FOCUS_WIDTH = 9;
// How near the pointer (screen pixels) a line or wall point must be to be hovered or clicked
const HIT_PIXELS = 14;
// A car stands this far below its line (m): lines float above the surface (LIFT), the cars' wheels are on it
const CAR_DROP = { flat: 0.35, terrain: 1.2 };
// The stand-in for a car without an approved model: a GT3-sized box (m), labelled in the page
const STAND_IN = { length: 4.6, width: 2.0, height: 1.2 };

type Viewer = InstanceType<CesiumModule['Viewer']>;
type Entity = InstanceType<CesiumModule['Entity']>;

function bearing(a: LapPoint3D, b: LapPoint3D) {
  const toRad = Math.PI / 180;
  const y = Math.sin((b.lon - a.lon) * toRad) * Math.cos(b.lat * toRad);
  const x =
    Math.cos(a.lat * toRad) * Math.sin(b.lat * toRad) - Math.sin(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.cos((b.lon - a.lon) * toRad);
  return Math.atan2(y, x);
}

// A car's GLB primitive shown or hidden (Cesium's objects are changed in place)
function showModel(model: { show: boolean }, shown: boolean) {
  model.show = shown;
}

type FlyScene = {
  lines: ViewerLine[];
  home?: HomeView | null;
  focus: { start: number; end: number } | null;
  model: ReturnType<typeof heightModel>;
  exaggeration: number;
  base: number;
  lift: number;
};

function flyTo(Cesium: CesiumModule, viewer: Viewer, kind: CameraCommand['kind'], duration: number, scene: FlyScene) {
  const { lines, focus, model, exaggeration, base, lift, home } = scene;
  const area = kind === 'focus' && focus ? lines.flatMap((l) => stretch(l.line, focus.start, focus.end)) : [];
  const points = area.length > 1 ? area : lines.flatMap((l) => l.line.points);
  if (points.length < 2) return;
  // In 2D a sphere's range means little: frame the points' rectangle, with room around it
  if (viewer.scene.mode === Cesium.SceneMode.SCENE2D) {
    const b = boundsOf(points);
    if (!b) return;
    const padLat = Math.max((b.north - b.south) * 0.12, 0.0005);
    const padLon = Math.max((b.east - b.west) * 0.12, 0.0005);
    viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(b.west - padLon, b.south - padLat, b.east + padLon, b.north + padLat), duration });
    return;
  }
  const sphere = Cesium.BoundingSphere.fromPoints(
    points.map((p) => Cesium.Cartesian3.fromDegrees(p.lon, p.lat, drawnHeight(p.alt, model, exaggeration, base, lift)))
  );
  // Far enough for the whole sphere to fit the narrower of the view's two angles (a wide, short viewport fits a long
  // track by its height), with a little room around it
  const frustum = viewer.camera.frustum as InstanceType<CesiumModule['PerspectiveFrustum']>;
  const halfAngle = Math.min(frustum.fov ?? Math.PI / 3, frustum.fovy ?? Math.PI / 3) / 2;
  const range = Math.max((sphere.radius / Math.sin(halfAngle)) * 1.08, 120);
  // A focus area is seen from behind, looking the way the cars drive through it
  // The track's saved default camera, when it has one, for the whole-track view
  if (kind === 'overview' && home) {
    const offset = new Cesium.HeadingPitchRange(Cesium.Math.toRadians(home.heading), Cesium.Math.toRadians(home.pitch), home.rangeM);
    viewer.camera.flyToBoundingSphere(sphere, { offset, duration });
    return;
  }
  const heading = kind === 'focus' && area.length > 1 ? bearing(area[0], area[area.length - 1]) : 0;
  const pitch = Cesium.Math.toRadians(kind === 'overhead' ? -90 : kind === 'focus' ? -35 : -50);
  viewer.camera.flyToBoundingSphere(sphere, { offset: new Cesium.HeadingPitchRange(heading, pitch, range), duration });
}

export default function Track3DViewer({
  lines,
  outline,
  focus,
  mode,
  exaggeration,
  config,
  camera,
  onStatus,
  markers = [],
  segments = [],
  home = null,
  onPick,
  dragMode = 'none',
  onDrag,
  viewRef,
  walls = [],
  offset = 0,
  onHover,
  onLineClick,
  cars = [],
  rig = null,
  onCarModel,
  graphics = null,
  counts,
  onProviderError,
  className = '',
}: {
  lines: ViewerLine[];
  // The track's outline ([lat, lon], Track Data's), drawn dashed on the ground; null without one
  outline: [number, number][] | null;
  // The picked focus area by lap position, highlighted and framed by the focus camera
  focus: { start: number; end: number } | null;
  mode: MapMode;
  exaggeration: number;
  config: Track3dServices;
  camera: CameraCommand | null;
  onStatus?: (status: ViewerStatus) => void;
  markers?: ViewerMarker[];
  segments?: ViewerSegment[];
  home?: HomeView | null;
  // A click on the map (not a drag), where it is on the ground
  onPick?: (at: GroundPick) => void;
  dragMode?: 'none' | 'drag';
  onDrag?: (phase: 'start' | 'move' | 'end', at: GroundPick) => void;
  viewRef?: RefObject<ViewerHandle | null>;
  walls?: ViewerWall[];
  // Lifts the lines, walls and markers this far (m) above where they'd be drawn: display only
  offset?: number;
  // The line point under the pointer (within HIT_PIXELS), or null; and a click on one
  onHover?: (hit: ViewerHit | null) => void;
  onLineClick?: (hit: ViewerHit) => void;
  cars?: ViewerCar[];
  // The camera mode's rig; null or Free Look leaves the camera to the user
  rig?: ViewerRig | null;
  // A car's GLB loaded or failed (the page then says so and shows the stand-in)
  onCarModel?: (carId: string, state: 'ready' | 'failed') => void;
  // The graphics preset's settings (mapAccess.ts' graphicsSettings); null leaves Cesium's defaults
  graphics?: GraphicsSettings | null;
  // The map session's running tile counts (3D Map Services' usage), added to as tiles are asked for
  counts?: TileCounts;
  // A provider failed: photorealistic tiles that couldn't load (the page falls back to another mode), imagery or terrain
  onProviderError?: (provider: 'esri' | 'cesiumIon' | 'google', message: string) => void;
  className?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const cesiumRef = useRef<CesiumModule | null>(null);
  const entities = useRef(new Map<string, Entity>());
  const framed = useRef(false);
  const [ready, setReady] = useState(false);
  const [terrain, setTerrain] = useState<TerrainState>('off');
  // Counts each new ground (terrain or photorealistic tiles), so what stands on it is sampled again
  const [groundSeq, setGroundSeq] = useState(0);
  // Where the lowest point of the lines goes (m above the ellipsoid): the ground under it with terrain, else 0
  const [base, setBase] = useState(0);
  // Whether base is known: the camera isn't framed before, or with terrain it would aim hundreds of meters underground
  const [grounded, setGrounded] = useState(false);
  const statusRef = useRef(onStatus);
  const configRef = useRef(config);
  const pickRef = useRef(onPick);
  const dragRef = useRef(onDrag);
  const dragModeRef = useRef(dragMode);
  const centerRef = useRef<InstanceType<CesiumModule['Cartesian3']> | null>(null);
  const inputRef = useRef<{ destroy(): void; isDestroyed(): boolean } | null>(null);
  // What hit-testing looks through: each line's drawn points with their world positions (at the line and, with a
  // wall, at its top too)
  const lineTargets = useRef<{ lineId: string; points: LapPoint3D[]; positions: InstanceType<CesiumModule['Cartesian3']>[] }[]>([]);
  const wallTargets = useRef(new Map<string, InstanceType<CesiumModule['Cartesian3']>[][]>());
  const hoverRef = useRef(onHover);
  const lineClickRef = useRef(onLineClick);
  const wallPrimitives = useRef<unknown[]>([]);
  // The terrain under each line's drawn points (m), so a wall's foot never sinks into the ground
  const [wallGround, setWallGround] = useState<Map<string, number[]>>(new Map());
  // The cars: each one's GLB primitive (by its file's address), its stand-in box, label and trail entities, and where
  // it was last drawn (for the camera rig)
  const carModels = useRef(new Map<string, { url: string; model: { show: boolean; modelMatrix: unknown; isDestroyed(): boolean; destroy(): void } | null; failed: boolean }>());
  const carPlaced = useRef(new Map<string, RigCar & { world: InstanceType<CesiumModule['Cartesian3']> }>());
  const carModelRef = useRef(onCarModel);
  const [modelsLoaded, setModelsLoaded] = useState(0);
  const rigRef = useRef(rig);
  const rigCornerRef = useRef<InstanceType<CesiumModule['Cartesian3']>[] | null>(null);
  // Photorealistic 3D Tiles while that mode is shown (the globe is hidden under them)
  const tilesetRef = useRef<InstanceType<CesiumModule['Cesium3DTileset']> | null>(null);
  const countsRef = useRef(counts);
  const providerErrorRef = useRef(onProviderError);
  const graphicsRef = useRef(graphics);
  useEffect(() => {
    carModelRef.current = onCarModel;
    countsRef.current = counts;
    providerErrorRef.current = onProviderError;
    graphicsRef.current = graphics;
    rigRef.current = rig;
    hoverRef.current = onHover;
    lineClickRef.current = onLineClick;
    statusRef.current = onStatus;
    configRef.current = config;
    pickRef.current = onPick;
    dragRef.current = onDrag;
    dragModeRef.current = dragMode;
  });

  // The camera as a saved view, about the lines' middle
  useImperativeHandle(
    viewRef,
    () => ({
      currentView() {
        const viewer = viewerRef.current;
        const Cesium = cesiumRef.current;
        const center = centerRef.current;
        if (!viewer || !Cesium || !center) return null;
        return {
          heading: Cesium.Math.toDegrees(viewer.camera.heading),
          pitch: Math.min(-5, Cesium.Math.toDegrees(viewer.camera.pitch)),
          rangeM: Math.round(Cesium.Cartesian3.distance(viewer.camera.positionWC, center)),
        };
      },
    }),
    []
  );

  const bounds = boundsOf(lines.flatMap((l) => l.line.points));
  const boundsKey = bounds ? `${bounds.south.toFixed(4)},${bounds.west.toFixed(4)},${bounds.north.toFixed(4)},${bounds.east.toFixed(4)}` : '';
  const model = heightModel(lines.map((l) => l.line));

  // The viewer, once
  useEffect(() => {
    let cancelled = false;
    statusRef.current?.({ phase: 'loading', terrain: 'off' });
    loadCesium()
      .then((Cesium) => {
        if (cancelled || !container.current) return;
        // No default ion token: nothing reaches Cesium ion unless a restricted token is configured
        Cesium.Ion.defaultAccessToken = configRef.current.terrain.ionToken ?? '';
        const viewer = new Cesium.Viewer(container.current, {
          baseLayer: false,
          baseLayerPicker: false,
          geocoder: false,
          homeButton: false,
          sceneModePicker: false,
          navigationHelpButton: false,
          animation: false,
          timeline: false,
          fullscreenButton: false,
          infoBox: false,
          selectionIndicator: false,
          terrainProvider: new Cesium.EllipsoidTerrainProvider(),
          // The graphics preset's antialiasing (it can also change later, below)
          msaaSamples: graphicsRef.current?.msaa ?? 4,
          // Draw only when something changes: no GPU use while the view is still
          requestRenderMode: true,
          maximumRenderTimeChange: Infinity,
        });
        const scene = viewer.scene;
        scene.globe.baseColor = Cesium.Color.fromCssColorString('#14171c');
        scene.globe.depthTestAgainstTerrain = true;
        scene.backgroundColor = Cesium.Color.fromCssColorString('#0b0d10');
        cesiumRef.current = Cesium;
        viewerRef.current = viewer;
        // Clicks and drags on the ground for the parent (the Track Map Manager's calibration)
        const groundAt = (position: InstanceType<CesiumModule['Cartesian2']>): GroundPick | null => {
          const ray = viewer.camera.getPickRay(position);
          const hit = (ray && scene.globe.pick(ray, scene)) || viewer.camera.pickEllipsoid(position, scene.globe.ellipsoid);
          if (!hit) return null;
          const c = Cesium.Cartographic.fromCartesian(hit);
          return { lat: Cesium.Math.toDegrees(c.latitude), lon: Cesium.Math.toDegrees(c.longitude) };
        };
        const input = new Cesium.ScreenSpaceEventHandler(scene.canvas);
        inputRef.current = input;
        let dragging = false;
        // The drawn line point nearest the pointer on screen, within HIT_PIXELS
        const hitAt = (x: number, y: number): ViewerHit | null => {
          let best: ViewerHit | null = null;
          let bestD = HIT_PIXELS;
          const scratch = new Cesium.Cartesian2();
          for (const target of lineTargets.current) {
            for (const layer of [target.positions, ...(wallTargets.current.get(target.lineId) ?? [])]) {
              if (layer.length !== target.points.length) continue;
              for (let i = 0; i < layer.length; i++) {
                const w = Cesium.SceneTransforms.worldToWindowCoordinates(scene, layer[i], scratch);
                if (!w) continue;
                const d = Math.hypot(w.x - x, w.y - y);
                if (d < bestD) {
                  bestD = d;
                  best = { lineId: target.lineId, point: target.points[i], x: w.x, y: w.y };
                }
              }
            }
          }
          return best;
        };
        let hoverFrame = 0;
        let hoverAt: { x: number; y: number } | null = null;
        input.setInputAction((e: { endPosition: InstanceType<CesiumModule['Cartesian2']> }) => {
          if (dragging || !hoverRef.current) return;
          hoverAt = { x: e.endPosition.x, y: e.endPosition.y };
          if (hoverFrame) return;
          hoverFrame = requestAnimationFrame(() => {
            hoverFrame = 0;
            if (!hoverAt || viewer.isDestroyed()) return;
            hoverRef.current?.(hitAt(hoverAt.x, hoverAt.y));
          });
        }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
        scene.canvas.addEventListener('pointerleave', () => hoverRef.current?.(null));
        input.setInputAction((e: { position: InstanceType<CesiumModule['Cartesian2']> }) => {
          if (dragModeRef.current !== 'drag' || !dragRef.current) return;
          const at = groundAt(e.position);
          if (!at) return;
          dragging = true;
          scene.screenSpaceCameraController.enableInputs = false;
          dragRef.current('start', at);
        }, Cesium.ScreenSpaceEventType.LEFT_DOWN);
        // (one MOUSE_MOVE action per handler: dragging is handled here too)
        const hoverAction = input.getInputAction(Cesium.ScreenSpaceEventType.MOUSE_MOVE) as (e: { endPosition: InstanceType<CesiumModule['Cartesian2']> }) => void;
        input.setInputAction((e: { endPosition: InstanceType<CesiumModule['Cartesian2']> }) => {
          if (!dragging) {
            hoverAction(e);
            return;
          }
          const at = groundAt(e.endPosition);
          if (at) dragRef.current?.('move', at);
        }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
        input.setInputAction((e: { position: InstanceType<CesiumModule['Cartesian2']> }) => {
          if (!dragging) return;
          dragging = false;
          scene.screenSpaceCameraController.enableInputs = true;
          const at = groundAt(e.position);
          if (at) dragRef.current?.('end', at);
        }, Cesium.ScreenSpaceEventType.LEFT_UP);
        input.setInputAction((e: { position: InstanceType<CesiumModule['Cartesian2']> }) => {
          if (dragModeRef.current === 'drag') return;
          if (lineClickRef.current) {
            const hit = hitAt(e.position.x, e.position.y);
            if (hit) {
              lineClickRef.current(hit);
              return;
            }
          }
          if (!pickRef.current) return;
          const at = groundAt(e.position);
          if (at) pickRef.current(at);
        }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
        setReady(true);
      })
      .catch((error: unknown) => {
        if (!cancelled) statusRef.current?.({ phase: 'failed', error: error instanceof Error ? error.message : String(error), terrain: 'off' });
      });
    const owned = entities.current;
    return () => {
      cancelled = true;
      owned.clear();
      if (inputRef.current && !inputRef.current.isDestroyed()) inputRef.current.destroy();
      inputRef.current = null;
      if (viewerRef.current && !viewerRef.current.isDestroyed()) viewerRef.current.destroy();
      viewerRef.current = null;
    };
  }, []);

  // The photorealistic tiles' level of detail for the preset's globe level (Google's own default, 16, is High's)
  const tilesetError = (globeError: number) => globeError * 8;

  // The ground under points: the photorealistic tiles' surface while they're shown, else the terrain
  const sampleGround = (Cesium: CesiumModule, viewer: Viewer, cartographics: InstanceType<CesiumModule['Cartographic']>[]) =>
    tilesetRef.current
      ? viewer.scene.sampleHeightMostDetailed(cartographics, [], 1)
      : Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, cartographics);

  // Imagery, terrain, photorealistic tiles and 2D/3D for the mode
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium) return;
    let cancelled = false;
    const scene = viewer.scene;
    const counts = countsRef.current;
    viewer.imageryLayers.removeAll();
    const photoreal = mode === 'photoreal';
    if (mode !== 'engineering' && !photoreal) {
      const imagery = satelliteImagery(Cesium, configRef.current, bounds, counts);
      if (imagery) {
        let reported = false;
        imagery.errorEvent.addEventListener((error: { message?: string }) => {
          if (reported) return;
          reported = true;
          providerErrorRef.current?.('esri', error?.message ?? 'Imagery tile failed');
        });
        viewer.imageryLayers.addImageryProvider(imagery);
      }
    }
    const plain = mode === 'engineering';
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = !plain;
    scene.globe.showGroundAtmosphere = !plain;
    scene.fog.enabled = !plain;
    // Photorealistic tiles carry their own ground, so the globe is hidden under them
    scene.globe.show = !photoreal;
    if (mode === 'satellite2d' && scene.mode !== Cesium.SceneMode.SCENE2D) {
      scene.morphTo2D(0);
      framed.current = false;
    } else if (mode !== 'satellite2d' && scene.mode !== Cesium.SceneMode.SCENE3D) {
      scene.morphTo3D(0);
      framed.current = false;
    }
    if (photoreal) {
      viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
      statusRef.current?.({ phase: 'loading', terrain: 'off' });
      void googleTileset(Cesium, configRef.current, tilesetError(graphicsRef.current?.screenSpaceError ?? 2), counts)
        .then((tileset) => {
          if (cancelled || viewer.isDestroyed()) {
            if (!tileset.isDestroyed()) tileset.destroy();
            return;
          }
          let failures = 0;
          tileset.tileFailed.addEventListener((error: { message?: string }) => {
            // A tile now and then can fail; many means the service is down or refusing the key
            if (++failures === 20) providerErrorRef.current?.('google', error?.message ?? 'Photorealistic tiles failed');
          });
          scene.primitives.add(tileset);
          tilesetRef.current = tileset;
          // Lines and walls are set on the tiles' surface, sampled like terrain (below)
          setTerrain('on');
          setGrounded(false);
          setGroundSeq((n) => n + 1);
          statusRef.current?.({ phase: 'ready', terrain: 'on' });
          scene.requestRender();
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          statusRef.current?.({ phase: 'ready', terrain: 'off' });
          providerErrorRef.current?.('google', error instanceof Error ? error.message : String(error));
        });
    } else {
      void terrainFor(Cesium, configRef.current, mode, counts).then((result) => {
        if (cancelled || viewer.isDestroyed()) return;
        viewer.terrainProvider = result.provider;
        setTerrain(result.state);
        setGroundSeq((n) => n + 1);
        if (result.state === 'failed') providerErrorRef.current?.('cesiumIon', 'Cesium World Terrain could not load');
        // Without terrain the ground is the ellipsoid; with it, base is sampled first (below)
        if (result.state !== 'on') setGrounded(true);
        statusRef.current?.({ phase: 'ready', terrain: result.state });
        scene.requestRender();
      });
    }
    return () => {
      cancelled = true;
      const tileset = tilesetRef.current;
      tilesetRef.current = null;
      if (tileset && !viewer.isDestroyed()) scene.primitives.remove(tileset);
    };
    // bounds is derived from boundsKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, mode, boundsKey]);

  // The graphics preset (spec: Low, Medium, High, Ultra or Automatic): resolution, antialiasing and level of detail
  const { resolutionScale, screenSpaceError, msaa, fxaa } = graphics ?? { resolutionScale: 1, screenSpaceError: 2, msaa: 4, fxaa: true };
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!ready || !viewer || viewer.isDestroyed()) return;
    viewer.resolutionScale = resolutionScale;
    viewer.scene.msaaSamples = msaa;
    viewer.scene.postProcessStages.fxaa.enabled = fxaa;
    viewer.scene.globe.maximumScreenSpaceError = screenSpaceError;
    if (tilesetRef.current) tilesetRef.current.maximumScreenSpaceError = tilesetError(screenSpaceError);
    viewer.scene.requestRender();
  }, [ready, resolutionScale, screenSpaceError, msaa, fxaa]);

  // With terrain, the ground under the lines: sampled along them once per terrain and laps
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!viewer || !Cesium || terrain !== 'on') {
      setBase(0);
      return;
    }
    let cancelled = false;
    const points = lines.flatMap((l) => samplePoints(l.line, 40));
    const cartographics = points.map((p) => Cesium.Cartographic.fromDegrees(p.lon, p.lat));
    sampleGround(Cesium, viewer, cartographics)
      .then((sampled) => {
        if (cancelled) return;
        const offset = groundOffset(
          sampled.map((c, i) => ({ terrain: c?.height ?? NaN, alt: points[i].alt })),
          model
        );
        setBase(Number.isFinite(offset) ? offset : 0);
        setGrounded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setBase(0);
        setGrounded(true);
      });
    return () => {
      cancelled = true;
    };
    // model follows lines
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terrain, lines, groundSeq]);

  // How heights are drawn now: the lift above the ground (with the display's vertical offset), whether the scene is
  // flat (2D), and a lap point's drawn height
  const drawing = () => {
    const lift = (terrain === 'on' ? LIFT.terrain : LIFT.flat) + Math.max(0, offset);
    const flat = mode === 'satellite2d';
    const heightOf = (p: Pick<LapPoint3D, 'alt'>) => (flat ? lift : drawnHeight(p.alt, model, exaggeration, base, lift));
    return { lift, flat, heightOf };
  };

  // With terrain, the ground under every drawn point of the lines that have walls, so a wall's foot stays above it
  // (the lines themselves are drawn at the laps' altitude on the median ground, and dip under the terrain's coarse
  // cells now and then, where they're drawn fainter)
  const wallLineIds = walls.map((w) => w.lineId).sort().join(',');
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!viewer || !Cesium || terrain !== 'on' || !wallLineIds) {
      setWallGround(new Map());
      return;
    }
    let cancelled = false;
    const wanted = lines.filter((l) => wallLineIds.split(',').includes(l.id));
    const cartographics = wanted.flatMap((l) => l.line.points.map((p) => Cesium.Cartographic.fromDegrees(p.lon, p.lat)));
    sampleGround(Cesium, viewer, cartographics)
      .then((sampled) => {
        if (cancelled) return;
        const map = new Map<string, number[]>();
        let k = 0;
        for (const l of wanted) {
          map.set(l.id, l.line.points.map(() => sampled[k++]?.height ?? NaN));
        }
        setWallGround(map);
      })
      .catch(() => !cancelled && setWallGround(new Map()));
    return () => {
      cancelled = true;
    };
  }, [terrain, lines, wallLineIds, groundSeq]);

  // The lines, the focus area's stretch and the outline
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium) return;
    const { lift, heightOf } = drawing();
    const toPositions = (points: LapPoint3D[]) => Cesium.Cartesian3.fromDegreesArrayHeights(points.flatMap((p) => [p.lon, p.lat, heightOf(p)]));
    const seen = new Set<string>();
    const upsert = (id: string, positions: InstanceType<CesiumModule['Cartesian3']>[], make: () => Entity) => {
      seen.add(id);
      const existing = entities.current.get(id);
      if (existing?.polyline) {
        existing.polyline.positions = new Cesium.ConstantProperty(positions);
        return;
      }
      const entity = viewer.entities.add(make());
      entities.current.set(id, entity);
    };

    const targets: typeof lineTargets.current = [];
    for (const { id, color, line, dashed, width, opacity } of lines) {
      const css = Cesium.Color.fromCssColorString(color).withAlpha(opacity ?? 1);
      const positions = toPositions(line.points);
      targets.push({ lineId: id, points: line.points, positions });
      // Width, opacity and dashes change in place
      const existingLine = entities.current.get(`line:${id}`);
      if (existingLine?.polyline) {
        existingLine.polyline.width = new Cesium.ConstantProperty(width ?? LINE_WIDTH);
        existingLine.polyline.material = dashed ? new Cesium.PolylineDashMaterialProperty({ color: css, dashLength: 16 }) : new Cesium.ColorMaterialProperty(css);
      }
      upsert(`line:${id}`, positions, () => ({
        polyline: {
          positions,
          width: width ?? LINE_WIDTH,
          arcType: Cesium.ArcType.NONE,
          material: dashed ? new Cesium.PolylineDashMaterialProperty({ color: css, dashLength: 16 }) : css,
          // Still seen, fainter, where it dips under the terrain's coarse ground
          depthFailMaterial: css.withAlpha(0.35 * (opacity ?? 1)),
        },
      }) as unknown as Entity);
      if (focus) {
        const area = stretch(line, focus.start, focus.end);
        if (area.length > 1) {
          const areaPositions = toPositions(area);
          upsert(`focus:${id}`, areaPositions, () => ({
            polyline: {
              positions: areaPositions,
              width: FOCUS_WIDTH,
              arcType: Cesium.ArcType.NONE,
              material: new Cesium.PolylineOutlineMaterialProperty({ color: css, outlineColor: Cesium.Color.WHITE, outlineWidth: 2 }),
              depthFailMaterial: css.withAlpha(0.35),
            },
          }) as unknown as Entity);
        }
      }
    }

    if (outline && outline.length > 1) {
      const positions = Cesium.Cartesian3.fromDegreesArrayHeights(outline.flatMap(([lat, lon]) => [lon, lat, base + lift / 2]));
      upsert('outline', positions, () => ({
        polyline: {
          positions,
          width: 2,
          arcType: Cesium.ArcType.NONE,
          material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.WHITE.withAlpha(0.55), dashLength: 12 }),
          depthFailMaterial: Cesium.Color.WHITE.withAlpha(0.2),
        },
      }) as unknown as Entity);
    }


    // The lines' middle, which a saved view is about
    const all = lines.flatMap((l) => l.line.points);
    if (all.length > 1) {
      centerRef.current = Cesium.BoundingSphere.fromPoints(
        all.map((p) => Cesium.Cartesian3.fromDegrees(p.lon, p.lat, drawnHeight(p.alt, model, exaggeration, base, lift)))
      ).center;
    }

    lineTargets.current = targets;
    for (const [id, entity] of entities.current) {
      if (!seen.has(id) && !id.startsWith('marker:') && !id.startsWith('segment:') && !id.startsWith('car:')) {
        viewer.entities.remove(entity);
        entities.current.delete(id);
      }
    }
    viewer.scene.requestRender();

    // The first time there's something to show, on its ground, frame it
    if (!framed.current && grounded && lines.length > 0) {
      framed.current = true;
      flyTo(Cesium, viewer, 'overview', 0, { lines, focus, model, exaggeration, base, lift, home });
    }
    // model follows lines
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, lines, outline, focus, exaggeration, base, terrain, mode, grounded, offset]);

  // Markers and residual segments, on their own so a moving hover marker redraws nothing else
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium) return;
    const { lift, heightOf } = drawing();
    const seen = new Set<string>();
    const upsert = (id: string, positions: InstanceType<CesiumModule['Cartesian3']>[], make: () => Entity) => {
      seen.add(id);
      const existing = entities.current.get(id);
      if (existing?.polyline) {
        existing.polyline.positions = new Cesium.ConstantProperty(positions);
        return;
      }
      const entity = viewer.entities.add(make());
      entities.current.set(id, entity);
    };
    for (const m of markers) {
      const position = Cesium.Cartesian3.fromDegrees(m.lon, m.lat, m.alt === undefined ? base + lift : heightOf({ alt: m.alt }));
      const id = `marker:${m.id}`;
      seen.add(id);
      const existing = entities.current.get(id);
      if (existing) {
        existing.position = new Cesium.ConstantPositionProperty(position);
        if (existing.point) existing.point.color = new Cesium.ConstantProperty(Cesium.Color.fromCssColorString(m.color));
        if (existing.label) existing.label.text = new Cesium.ConstantProperty(m.label ?? '');
        continue;
      }
      const entity = viewer.entities.add({
        position,
        point: {
          pixelSize: m.size ?? 10,
          color: Cesium.Color.fromCssColorString(m.color),
          outlineColor: Cesium.Color.fromCssColorString('#0b0d10'),
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: m.label
          ? {
              text: m.label,
              font: '600 12px system-ui, sans-serif',
              fillColor: Cesium.Color.WHITE,
              outlineColor: Cesium.Color.fromCssColorString('#0b0d10'),
              outlineWidth: 3,
              style: Cesium.LabelStyle.FILL_AND_OUTLINE,
              pixelOffset: new Cesium.Cartesian2(0, -16),
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            }
          : undefined,
      } as unknown as Entity);
      entities.current.set(id, entity);
    }
    for (const g of segments) {
      const positions = Cesium.Cartesian3.fromDegreesArrayHeights([g.from[1], g.from[0], base + lift, g.to[1], g.to[0], base + lift]);
      const css = Cesium.Color.fromCssColorString(g.color);
      upsert(`segment:${g.id}`, positions, () => ({
        polyline: { positions, width: 2, arcType: Cesium.ArcType.NONE, material: css, depthFailMaterial: css },
      }) as unknown as Entity);
      const existing = entities.current.get(`segment:${g.id}`);
      if (existing?.polyline) existing.polyline.material = new Cesium.ColorMaterialProperty(css);
    }

    for (const [id, entity] of entities.current) {
      if (!seen.has(id) && (id.startsWith('marker:') || id.startsWith('segment:'))) {
        viewer.entities.remove(entity);
        entities.current.delete(id);
      }
    }
    viewer.scene.requestRender();
    // drawing() follows these
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, markers, segments, exaggeration, base, terrain, mode, offset, lines]);

  // The telemetry walls, rebuilt only when they or what they stand on change
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium) return;
    const { flat, heightOf } = drawing();
    const tops = new Map<string, InstanceType<CesiumModule['Cartesian3']>[][]>();
    // The telemetry walls: one primitive per wall, a wall piece per run of one color, rebuilt when anything changes
    for (const p of wallPrimitives.current) viewer.scene.primitives.remove(p);
    wallPrimitives.current = [];
    for (const wall of walls) {
      const ground = wallGround.get(wall.lineId);
      // The foot: the line's drawn height, raised to the terrain (plus a little) where the terrain is higher
      const foot = wall.points.map((p, i) => {
        const h = heightOf(p);
        const g = ground?.[i];
        return !flat && Number.isFinite(g) ? Math.max(h, (g as number) + 0.3 + Math.max(0, offset)) : h;
      });
      const instances = [];
      for (const run of wallRuns({ heights: wall.heights, colors: wall.colors })) {
        const pts = wall.points.slice(run.from, run.to + 1);
        const minimumHeights = foot.slice(run.from, run.to + 1);
        const maximumHeights = minimumHeights.map((h, i) => h + Math.max(0.05, wall.heights[run.from + i]));
        instances.push(
          new Cesium.GeometryInstance({
            geometry: new Cesium.WallGeometry({
              positions: Cesium.Cartesian3.fromDegreesArray(pts.flatMap((p) => [p.lon, p.lat])),
              minimumHeights,
              maximumHeights,
              vertexFormat: Cesium.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
            }),
            attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.fromCssColorString(run.color).withAlpha(wall.opacity)) },
          })
        );
      }
      if (instances.length > 0) {
        const primitive = viewer.scene.primitives.add(
          new Cesium.Primitive({
            geometryInstances: instances,
            appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: true, closed: false }),
            asynchronous: false,
          })
        );
        wallPrimitives.current.push(primitive);
      }
      // The wall's top is hoverable too
      const wallTops = Cesium.Cartesian3.fromDegreesArrayHeights(wall.points.flatMap((p, i) => [p.lon, p.lat, foot[i] + wall.heights[i]]));
      tops.set(wall.lineId, [...(tops.get(wall.lineId) ?? []), wallTops]);
    }
    wallTargets.current = tops;
    viewer.scene.requestRender();
    // drawing() follows these
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, walls, wallGround, exaggeration, base, terrain, mode, offset, lines]);


  // The cars' GLB models: loaded once per file (the lighter copy, without textures, docs/car-models.md), tinted with
  // their lap's color, removed when no car wants them. Cesium's own glTF axis correction is turned off (Z up, X
  // forward), so the model's normalization alone brings it into the canonical car frame, as in Lap Compare's 3D view
  const modelKey = cars.map((c) => `${c.id}=${c.model?.url ?? ''}`).join('|');
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium) return;
    const wanted = new Map(cars.filter((c) => c.model).map((c) => [c.id, c]));
    for (const [id, entry] of carModels.current) {
      if (wanted.get(id)?.model?.url === entry.url) continue;
      if (entry.model && !entry.model.isDestroyed()) viewer.scene.primitives.remove(entry.model);
      carModels.current.delete(id);
    }
    for (const [id, car] of wanted) {
      if (carModels.current.has(id) || !car.model) continue;
      const url = car.model.url;
      const entry: { url: string; model: { show: boolean; modelMatrix: unknown; isDestroyed(): boolean; destroy(): void } | null; failed: boolean } = { url, model: null, failed: false };
      carModels.current.set(id, entry);
      const color = Cesium.Color.fromCssColorString(car.color);
      Cesium.Model.fromGltfAsync({
        url: url.startsWith('blob:') ? url : liteModelUrl(url),
        upAxis: Cesium.Axis.Z,
        forwardAxis: Cesium.Axis.X,
        color,
        colorBlendMode: Cesium.ColorBlendMode.MIX,
        colorBlendAmount: 0.55,
        silhouetteColor: color,
        silhouetteSize: 1,
        show: false,
      })
        .then((model) => {
          if (viewer.isDestroyed() || carModels.current.get(id) !== entry) {
            model.destroy();
            return;
          }
          entry.model = viewer.scene.primitives.add(model);
          setModelsLoaded((n) => n + 1);
          carModelRef.current?.(id, 'ready');
        })
        .catch(() => {
          entry.failed = true;
          setModelsLoaded((n) => n + 1);
          carModelRef.current?.(id, 'failed');
        });
    }
    // cars is read for its models only; modelKey says what they are
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, modelKey]);

  // The cars where the clock puts them: the model (or the stand-in box) at the car's drawn position, turned to its
  // heading and pitched up or down its line's slope (lap files have no Pitch or Roll, so never rolled), at its display
  // scale; its label above it and its trail behind it
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium) return;
    const { flat, heightOf } = drawing();
    const drop = Math.max(0, offset) + (terrain === 'on' ? CAR_DROP.terrain : CAR_DROP.flat);
    const seen = new Set<string>();
    const placed = new Map<string, RigCar & { world: InstanceType<CesiumModule['Cartesian3']> }>();
    const entity = (id: string, make: () => object) => {
      seen.add(id);
      const existing = entities.current.get(id);
      if (existing) return existing;
      const created = viewer.entities.add(make() as never);
      entities.current.set(id, created);
      return created;
    };
    for (const car of cars) {
      const { pose } = car;
      // On its line, never under the ground: a line without altitude (an approximate one) lies flat at the track's
      // reference height, which terrain can be above, so the car stands on the terrain loaded there instead
      const ground = flat || terrain !== 'on' ? undefined : viewer.scene.globe.getHeight(Cesium.Cartographic.fromDegrees(pose.lon, pose.lat));
      let height = heightOf(pose) - drop;
      if (ground !== undefined && Number.isFinite(ground) && (height < ground || !Number.isFinite(pose.alt))) height = ground;
      if (flat) height = Math.max(height, 0);
      const world = Cesium.Cartesian3.fromDegrees(pose.lon, pose.lat, height);
      const pitch = flat ? 0 : Math.atan(pose.slope * exaggeration);
      placed.set(car.id, { at: [0, 0, 0], heading: pose.heading, slope: Math.tan(pitch), world });
      const scale = Math.max(1, car.scale);
      const alpha = car.dim ? 0.35 : 1;
      const color = Cesium.Color.fromCssColorString(car.color);
      // The car's pose as a matrix: east-north-up at its position, turned from east to its heading, pitched about its
      // left axis (nose up is a negative turn about +Y), scaled
      const enu = Cesium.Matrix4.toArray(Cesium.Transforms.eastNorthUpToFixedFrame(world)) as Mat4;
      const [cp, sp] = [Math.cos(-pitch), Math.sin(-pitch)];
      const rotY: Mat4 = [cp, 0, -sp, 0, 0, 1, 0, 0, sp, 0, cp, 0, 0, 0, 0, 1];
      const pose4 = multiply(enu, multiply(rotationZ(90 - pose.heading), multiply(rotY, scaling(scale))));
      const glb = carModels.current.get(car.id);
      const hasModel = !!glb?.model && !glb.failed && !!car.model;
      if (glb?.model && car.model) {
        glb.model.modelMatrix = Cesium.Matrix4.fromArray(multiply(pose4, car.model.normalization));
        showModel(glb.model, !car.hidden);
        (glb.model as unknown as { color: unknown }).color = color.withAlpha(alpha);
      }
      // The stand-in: shown while there's no model (none approved, still loading, or it failed)
      const boxId = `car:${car.id}:box`;
      if (!hasModel && !car.hidden) {
        const centre = Cesium.Matrix4.multiplyByPoint(
          Cesium.Matrix4.fromArray(pose4),
          new Cesium.Cartesian3(0, 0, STAND_IN.height / 2),
          new Cesium.Cartesian3()
        );
        const hpr = new Cesium.HeadingPitchRoll(Cesium.Math.toRadians(pose.heading - 90), pitch, 0);
        const box = entity(boxId, () => ({
          box: { dimensions: new Cesium.Cartesian3(STAND_IN.length, STAND_IN.width, STAND_IN.height), material: color, outline: true, outlineColor: Cesium.Color.WHITE },
        }));
        box.position = new Cesium.ConstantPositionProperty(centre);
        box.orientation = new Cesium.ConstantProperty(Cesium.Transforms.headingPitchRollQuaternion(centre, hpr));
        if (box.box) {
          box.box.dimensions = new Cesium.ConstantProperty(new Cesium.Cartesian3(STAND_IN.length * scale, STAND_IN.width * scale, STAND_IN.height * scale));
          box.box.material = new Cesium.ColorMaterialProperty(color.withAlpha(0.85 * alpha));
        }
      }
      // A dot that stays visible from far off, and the label
      const markId = `car:${car.id}:mark`;
      const top = Cesium.Cartesian3.fromDegrees(pose.lon, pose.lat, height + STAND_IN.height * scale + 0.5);
      const mark = entity(markId, () => ({
        point: { pixelSize: 9, color, outlineColor: Cesium.Color.WHITE, outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY },
        label: {
          text: '',
          font: '600 12px system-ui, sans-serif',
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.fromCssColorString('#0b0d10'),
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          // The second car's label goes under its dot, so two cars side by side don't write over each other
          pixelOffset: new Cesium.Cartesian2(0, car.id === 'compare' ? 18 : -18),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }));
      mark.position = new Cesium.ConstantPositionProperty(top);
      if (mark.point) {
        mark.point.show = new Cesium.ConstantProperty(!car.hidden);
        mark.point.color = new Cesium.ConstantProperty(color.withAlpha(alpha));
      }
      if (mark.label) {
        mark.label.show = new Cesium.ConstantProperty(!!car.label && !car.hidden);
        mark.label.text = new Cesium.ConstantProperty(car.label ?? '');
      }
      // The trail: the path it drove in the last few seconds, on its line
      if (car.trail && car.trail.length > 1) {
        const positions = Cesium.Cartesian3.fromDegreesArrayHeights(car.trail.flatMap((p) => [p.lon, p.lat, heightOf(p) + 0.2]));
        const trail = entity(`car:${car.id}:trail`, () => ({
          polyline: { positions, width: 8, arcType: Cesium.ArcType.NONE, material: new Cesium.PolylineGlowMaterialProperty({ color, glowPower: 0.25 }) },
        }));
        if (trail.polyline) trail.polyline.positions = new Cesium.ConstantProperty(positions);
      }
    }
    for (const [id, e] of entities.current) {
      if (id.startsWith('car:') && !seen.has(id)) {
        viewer.entities.remove(e);
        entities.current.delete(id);
      }
    }
    for (const [id, entry] of carModels.current) {
      if (entry.model && !cars.some((c) => c.id === id && !c.hidden)) showModel(entry.model, false);
    }
    carPlaced.current = placed;
    viewer.scene.requestRender();
    // drawing() follows these
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, cars, modelsLoaded, exaggeration, base, terrain, mode, offset, lines]);

  // The corner the rig frames, as world positions on the lines' drawn heights
  const rigCorner = rig?.corner ?? null;
  useEffect(() => {
    const Cesium = cesiumRef.current;
    if (!ready || !Cesium || !rigCorner || rigCorner.length < 2) {
      rigCornerRef.current = null;
      return;
    }
    const { heightOf } = drawing();
    rigCornerRef.current = rigCorner.map((p) => Cesium.Cartesian3.fromDegrees(p.lon, p.lat, heightOf(p)));
    // drawing() follows these
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, rigCorner, exaggeration, base, terrain, mode, offset]);

  // The camera rig: every frame while a camera mode other than Free Look is on (and the scene is 3D), the camera eases
  // towards the mode's view of the cars (cameraRig.ts). The user's own controls are off meanwhile; Free Look gives them
  // back and leaves the camera where it is
  const rigMode = rig?.settings.mode ?? 'free';
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium) return;
    const controller = viewer.scene.screenSpaceCameraController;
    const driving = rigMode !== 'free' && mode !== 'satellite2d';
    controller.enableInputs = !driving;
    if (!driving) return;
    let frame = 0;
    let last = performance.now();
    let current: RigView | null = null;
    // The local frame everything is worked out in: east-north-up at the lines' middle
    const origin = centerRef.current ?? viewer.camera.positionWC.clone();
    const toWorld = Cesium.Transforms.eastNorthUpToFixedFrame(origin);
    const toLocal = Cesium.Matrix4.inverseTransformation(toWorld, new Cesium.Matrix4());
    const local = (p: InstanceType<CesiumModule['Cartesian3']>): Vec3 => {
      const q = Cesium.Matrix4.multiplyByPoint(toLocal, p, new Cesium.Cartesian3());
      return [q.x, q.y, q.z];
    };
    const world = (v: Vec3) => Cesium.Matrix4.multiplyByPoint(toWorld, new Cesium.Cartesian3(v[0], v[1], v[2]), new Cesium.Cartesian3());
    const worldDir = (v: Vec3) => Cesium.Matrix4.multiplyByPointAsVector(toWorld, new Cesium.Cartesian3(v[0], v[1], v[2]), new Cesium.Cartesian3());
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (viewer.isDestroyed()) return;
      const settings = rigRef.current?.settings;
      if (!settings) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const car = (id: string): RigCar | null => {
        const c = carPlaced.current.get(id);
        return c ? { at: local(c.world), heading: c.heading, slope: c.slope } : null;
      };
      const want = rigView(settings, {
        target: car('target'),
        compare: car('compare'),
        corner: rigCornerRef.current?.map(local) ?? null,
        carScale: rigRef.current?.carScale ?? 1,
      });
      if (!want) return;
      if (!current) {
        const eye = local(viewer.camera.positionWC);
        const dir = viewer.camera.directionWC;
        const ahead = local(Cesium.Cartesian3.add(viewer.camera.positionWC, Cesium.Cartesian3.multiplyByScalar(dir, 200, new Cesium.Cartesian3()), new Cesium.Cartesian3()));
        current = { eye, look: ahead, up: want.up };
      }
      const next = easeView(current, want, easeShare(dt, settings.mode));
      const moved = Math.hypot(next.eye[0] - current.eye[0], next.eye[1] - current.eye[1], next.eye[2] - current.eye[2]) + Math.hypot(next.look[0] - current.look[0], next.look[1] - current.look[1], next.look[2] - current.look[2]);
      current = next;
      if (moved < 0.002) return;
      const eyeW = world(next.eye);
      const direction = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(world(next.look), eyeW, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      const upHint = Cesium.Cartesian3.normalize(worldDir(next.up), new Cesium.Cartesian3());
      const right = Cesium.Cartesian3.cross(direction, upHint, new Cesium.Cartesian3());
      if (Cesium.Cartesian3.magnitude(right) < 1e-6) return;
      Cesium.Cartesian3.normalize(right, right);
      const up = Cesium.Cartesian3.cross(right, direction, new Cesium.Cartesian3());
      viewer.camera.setView({ destination: eyeW, orientation: { direction, up } });
      viewer.scene.requestRender();
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      if (!viewer.isDestroyed()) controller.enableInputs = true;
    };
  }, [ready, rigMode, mode]);

  // The models go with the viewer
  useEffect(() => {
    const owned = carModels.current;
    return () => owned.clear();
  }, []);

  // Camera commands
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium || !camera) return;
    const lift = terrain === 'on' ? LIFT.terrain : LIFT.flat;
    flyTo(Cesium, viewer, camera.kind, 1.2, { lines, focus, model, exaggeration, base, lift, home });
    // Only a new command moves the camera, never a change of lines or mode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, camera?.seq]);

  // A newly picked focus area is framed
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium || !focus || !grounded) return;
    if (rigRef.current && rigRef.current.settings.mode !== 'free') return;
    const lift = terrain === 'on' ? LIFT.terrain : LIFT.flat;
    flyTo(Cesium, viewer, 'focus', 1.2, { lines, focus, model, exaggeration, base, lift });
    // Only a new area (or the ground becoming known) moves the camera
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, focus, grounded]);

  return <div ref={container} className={`track3d-viewer relative h-full w-full overflow-hidden ${className}`} />;
}
