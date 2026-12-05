'use client';

import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react';
import { loadCesium, type CesiumModule } from './cesiumLoader';
import { satelliteImagery, terrainFor, type MapMode } from './providers';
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
import type { Track3dConfig } from '@/lib/track3d/mapServices';

// The 3D track engine (docs/track-3d-analysis.md): CesiumJS with the provider layer's imagery and terrain, the laps'
// driving lines and the track's outline, and the camera. Knows nothing of Lap Compare: it's given lines, so Live
// Racing or the TV can give it live ones later. One Cesium viewer for the component's life, destroyed on unmount;
// a mode change swaps imagery and terrain in it without rebuilding the scene, and a change of exaggeration or focus
// only moves the lines' positions.

// dashed: drawn dashed (an approximate line, or the outline as a line); width overrides LINE_WIDTH
export type ViewerLine = { id: string; color: string; line: LapLine3D; dashed?: boolean; width?: number };
export type CameraCommand = { kind: 'overview' | 'overhead' | 'focus'; seq: number };
// A point drawn on the ground (the Track Map Manager's control points) and a straight line between two (a point's
// residual), always visible over the imagery
export type ViewerMarker = { id: string; lat: number; lon: number; color: string; label?: string; size?: number };
export type ViewerSegment = { id: string; from: [number, number]; to: [number, number]; color: string };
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

type Viewer = InstanceType<CesiumModule['Viewer']>;
type Entity = InstanceType<CesiumModule['Entity']>;

function bearing(a: LapPoint3D, b: LapPoint3D) {
  const toRad = Math.PI / 180;
  const y = Math.sin((b.lon - a.lon) * toRad) * Math.cos(b.lat * toRad);
  const x =
    Math.cos(a.lat * toRad) * Math.sin(b.lat * toRad) - Math.sin(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.cos((b.lon - a.lon) * toRad);
  return Math.atan2(y, x);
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
  className = '',
}: {
  lines: ViewerLine[];
  // The track's outline ([lat, lon], Track Data's), drawn dashed on the ground; null without one
  outline: [number, number][] | null;
  // The picked focus area by lap position, highlighted and framed by the focus camera
  focus: { start: number; end: number } | null;
  mode: MapMode;
  exaggeration: number;
  config: Track3dConfig;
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
  className?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const cesiumRef = useRef<CesiumModule | null>(null);
  const entities = useRef(new Map<string, Entity>());
  const framed = useRef(false);
  const [ready, setReady] = useState(false);
  const [terrain, setTerrain] = useState<TerrainState>('off');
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
  useEffect(() => {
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
        input.setInputAction((e: { position: InstanceType<CesiumModule['Cartesian2']> }) => {
          if (dragModeRef.current !== 'drag' || !dragRef.current) return;
          const at = groundAt(e.position);
          if (!at) return;
          dragging = true;
          scene.screenSpaceCameraController.enableInputs = false;
          dragRef.current('start', at);
        }, Cesium.ScreenSpaceEventType.LEFT_DOWN);
        input.setInputAction((e: { endPosition: InstanceType<CesiumModule['Cartesian2']> }) => {
          if (!dragging) return;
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
          if (dragModeRef.current === 'drag' || !pickRef.current) return;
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

  // Imagery, terrain and 2D/3D for the mode
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium) return;
    let cancelled = false;
    const scene = viewer.scene;
    viewer.imageryLayers.removeAll();
    if (mode !== 'engineering') {
      const imagery = satelliteImagery(Cesium, configRef.current, bounds);
      if (imagery) viewer.imageryLayers.addImageryProvider(imagery);
    }
    const plain = mode === 'engineering';
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = !plain;
    scene.globe.showGroundAtmosphere = !plain;
    scene.fog.enabled = !plain;
    if (mode === 'satellite2d' && scene.mode !== Cesium.SceneMode.SCENE2D) {
      scene.morphTo2D(0);
      framed.current = false;
    } else if (mode !== 'satellite2d' && scene.mode !== Cesium.SceneMode.SCENE3D) {
      scene.morphTo3D(0);
      framed.current = false;
    }
    void terrainFor(Cesium, configRef.current, mode).then((result) => {
      if (cancelled || viewer.isDestroyed()) return;
      viewer.terrainProvider = result.provider;
      setTerrain(result.state);
      // Without terrain the ground is the ellipsoid; with it, base is sampled first (below)
      if (result.state !== 'on') setGrounded(true);
      statusRef.current?.({ phase: 'ready', terrain: result.state });
      scene.requestRender();
    });
    return () => {
      cancelled = true;
    };
    // bounds is derived from boundsKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, mode, boundsKey]);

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
    Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, cartographics)
      .then((sampled) => {
        if (cancelled) return;
        const offset = groundOffset(
          sampled.map((c, i) => ({ terrain: c.height, alt: points[i].alt })),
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
  }, [terrain, lines]);

  // The lines, the focus area's stretch and the outline
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!ready || !viewer || !Cesium) return;
    const lift = terrain === 'on' ? LIFT.terrain : LIFT.flat;
    const flat = mode === 'satellite2d';
    const toPositions = (points: LapPoint3D[]) =>
      Cesium.Cartesian3.fromDegreesArrayHeights(
        points.flatMap((p) => [p.lon, p.lat, flat ? lift : drawnHeight(p.alt, model, exaggeration, base, lift)])
      );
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

    for (const { id, color, line, dashed, width } of lines) {
      const css = Cesium.Color.fromCssColorString(color);
      const positions = toPositions(line.points);
      upsert(`line:${id}`, positions, () => ({
        polyline: {
          positions,
          width: width ?? LINE_WIDTH,
          arcType: Cesium.ArcType.NONE,
          material: dashed ? new Cesium.PolylineDashMaterialProperty({ color: css, dashLength: 16 }) : css,
          // Still seen, fainter, where it dips under the terrain's coarse ground
          depthFailMaterial: css.withAlpha(0.35),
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

    for (const m of markers) {
      const position = Cesium.Cartesian3.fromDegrees(m.lon, m.lat, base + lift);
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

    // The lines' middle, which a saved view is about
    const all = lines.flatMap((l) => l.line.points);
    if (all.length > 1) {
      centerRef.current = Cesium.BoundingSphere.fromPoints(
        all.map((p) => Cesium.Cartesian3.fromDegrees(p.lon, p.lat, drawnHeight(p.alt, model, exaggeration, base, lift)))
      ).center;
    }

    for (const [id, entity] of entities.current) {
      if (!seen.has(id)) {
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
  }, [ready, lines, outline, focus, exaggeration, base, terrain, mode, markers, segments, grounded]);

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
    const lift = terrain === 'on' ? LIFT.terrain : LIFT.flat;
    flyTo(Cesium, viewer, 'focus', 1.2, { lines, focus, model, exaggeration, base, lift });
    // Only a new area (or the ground becoming known) moves the camera
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, focus, grounded]);

  return <div ref={container} className={`track3d-viewer relative h-full w-full overflow-hidden ${className}`} />;
}
