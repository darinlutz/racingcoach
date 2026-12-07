'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import DeckGL from '@deck.gl/react';
import { COORDINATE_SYSTEM, LinearInterpolator, TRANSITION_EVENTS, WebMercatorViewport, type MapViewState, type PickingInfo } from '@deck.gl/core';
import { BitmapLayer, PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { ScenegraphLayer, SimpleMeshLayer } from '@deck.gl/mesh-layers';

import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { DISTANCE_UNIT, distanceFromMeters } from '@/lib/units';
import type { MapCar } from '@/components/LiveTrackMap';
import { useLiveCarPositions } from '@/components/useLiveCarPositions';
import { loadCarModel } from '@/lib/carModels/carModelClient';
import { loadDeckModel } from '@/lib/carModels/deckModel';
import { deckPoseMatrix, multiply, normalizationMatrix, scaling, type Mat4 } from '@/lib/carModels/matrix';
import { liteModelUrl, type ResolvedCarModel } from '@/lib/carModels/modelRules';
import { BRAKE_LIGHT_MESH, CAR_BODY_MESH, CAR_DETAIL_MESH, HEADLIGHT_MESH, WHEEL_MESH } from '@/lib/carModel3d';
import { wheelsOf } from '@/lib/lapModel3d';
import {
  AREA_CAMERA_PITCH,
  AREA_CAMERA_PITCH_RANGE,
  AREA_CAMERA_SHARE,
  AREA_CAMERA_SHARE_RANGE,
  areaCamera,
  CAMERA_AREAS,
  cameraArea,
  glideCamera,
  carScaleAt,
  headingAt,
  heightRange,
  imageryTiles,
  outlineGeometry,
  placeCar,
  stretch,
  toLngLat,
  toLocal,
  type CameraPose,
  type CarPlacement,
  type LatLon,
  type OutlineGeometry,
  type Vec3,
} from '@/lib/liveMap3d';
import { useMapSettings } from '@/lib/satelliteImagery';
import type { Mesh } from '@/lib/mesh3d';

// The Live Racing page's 3D map: the track's exact outline (Lat/Lon) as a flat road on the satellite imagery, with the focus areas' names (no
// lines along the road), and every car on it in its driver's color, as its own approved 3D model (docs/car-models.md, found by the car's exact
// name) or the generic GT3 car. Cars go round by LapDistPct like the 2D map (useLiveCarPositions) and point along the
// track there, as live telemetry has no positions, heading or attitude for them. Further out they're drawn larger than
// real so a whole circuit's cars can be seen (carScaleAt), and the caption says by how much. Overview fits the track,
// tilted; Follow chases the followed driver's car from behind. In Overview, Cam 1-4 each stand inside the circuit near
// their quarter of the lap, low down, looking out at it (areaCamera), and Auto Switch moves to the camera of the
// quarter the session's leader is in as they go round, the camera gliding from one place to the next (glideCamera). Loaded with next/dynamic (ssr: false) only when 3D is picked, so deck.gl downloads only
// then.

type Rgba = [number, number, number, number];
type Area = { name: string; start: number; end: number };
// A car drawn this frame: the page's car, where it sits, its color and its model (null: the generic car)
type Placed = { car: MapCar; at: CarPlacement; color: Rgba; model: LoadedModel | null };
type LoadedModel = { model: ResolvedCarModel; scenegraph: unknown; normalization: Mat4 };

const ROAD_WIDTH = 14; // m
const ROAD_COLOR: Rgba = [58, 63, 72, 235];
const EDGE_COLOR: Rgba = [230, 232, 236, 230];
const START_FINISH_COLOR: Rgba = [255, 255, 255, 255];
const WHITE: Rgba = [255, 255, 255, 255];
const HEADLIGHT_COLOR: Rgba = [255, 247, 222, 255];
const BRAKE_LIGHT_OFF: Rgba = [105, 14, 14, 255];
const MATERIAL = { ambient: 0.45, diffuse: 0.65, shininess: 24, specularColor: [50, 50, 50] as [number, number, number] };
const PAINT = { ambient: 0.4, diffuse: 0.6, shininess: 64, specularColor: [140, 140, 140] as [number, number, number] };
// The imagery under everything, never hiding the road or cars
const UNDERNEATH = { depthWriteEnabled: false, depthCompare: 'always' as const };

const GENERIC_PARTS: { id: string; mesh: Mesh; color: (p: Placed) => Rgba; material: typeof MATERIAL | false }[] = [
  { id: 'car-bodies', mesh: CAR_BODY_MESH, color: (p) => p.color, material: PAINT },
  { id: 'car-details', mesh: CAR_DETAIL_MESH, color: () => WHITE, material: MATERIAL },
  { id: 'car-headlights', mesh: HEADLIGHT_MESH, color: () => HEADLIGHT_COLOR, material: false },
  // Live telemetry doesn't say when the other cars brake: their brake lights stay off
  { id: 'car-brake-lights', mesh: BRAKE_LIGHT_MESH, color: () => BRAKE_LIGHT_OFF, material: false },
];

const OVERVIEW_PITCH = 50;
// Overview's cameras: Auto Switch (follow the leader round the quarters) or one quarter's camera (0-3)
type CameraMode = 'auto' | number;
// The camera bar's Pitch and Area share sliders, kept in the browser
const PITCH_KEY = 'liveRacing.cameraPitch';
const SHARE_KEY = 'liveRacing.cameraShare';
function storedNumber(key: string, fallback: number, { min, max }: { min: number; max: number }): number {
  try {
    const stored = window.localStorage.getItem(key);
    const value = Number(stored);
    return stored !== null && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  } catch {
    return fallback;
  }
}
function storeNumber(key: string, value: number) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // private browsing: the slider still works for this visit
  }
}
// How the view glides to a camera's quarter (ms)
const CAMERA_GLIDE_MS = 2400;
// Going to one of Cam 1-4, the camera glides from where it stood to the camera's place (glideCamera): no flying up and
// back down between cameras
class GlideInterpolator extends LinearInterpolator {
  constructor(
    private geometry: OutlineGeometry,
    private viewHeight: number
  ) {
    super({ transitionProps: { compare: ['longitude', 'latitude', 'zoom', 'bearing', 'pitch', 'position'], required: ['longitude', 'latitude', 'zoom'] } });
  }
  interpolateProps(start: Record<string, unknown>, end: Record<string, unknown>, t: number) {
    const origin = this.geometry.origin;
    const pose = (v: Record<string, unknown>): CameraPose => ({
      center: toLocal(origin, [v.latitude as number, v.longitude as number]),
      bearing: (v.bearing as number) ?? 0,
      zoom: v.zoom as number,
      pitch: (v.pitch as number) ?? 0,
      height: ((v.position as number[] | undefined) ?? [0, 0, 0])[2] ?? 0,
    });
    const p = glideCamera(this.geometry, pose(start), pose(end), t, this.viewHeight);
    const [longitude, latitude] = toLngLat(origin, p.center);
    return { longitude, latitude, zoom: p.zoom, bearing: p.bearing, pitch: p.pitch, position: [0, 0, p.height] };
  }
}
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const FOLLOW = { pitch: 68, zoom: 18.6 };
// In Follow the cars are drawn this much larger again, so the chased car isn't lost in the picture
const FOLLOW_CAR_SCALE = 2;
// Meters each way the Follow camera's direction is taken over (the cars' own is 8)
const CHASE_HEADING_SPAN = 40;
const VIEW_LIMITS = { minZoom: 11, maxZoom: 21, maxPitch: 80 };
// How much taller than real the hills are drawn (0 flat): elevation changes are small next to a circuit's size
const HEIGHT_SCALES = [0, 1, 2];
const DEFAULT_HEIGHT_SCALE = 1;
// The see-through wall under a raised road, down to the imagery (at the track's lowest point), so its height reads
const CURTAIN_COLOR: Rgba = [148, 163, 184, 70];
const CURTAIN_HALF_THICKNESS = 0.4; // m
// The start/finish line on the road, above it so they aren't hidden in it
const LIFT = 0.15; // m

function rgba(hex: string, alpha = 255): Rgba {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha] : [203, 213, 225, alpha];
}
// Pit road or off track: faded towards grey, as on the 2D map
const faded = ([r, g, b, a]: Rgba): Rgba => [(r + 128) / 2, (g + 128) / 2, (b + 128) / 2, a];

// Each distinct car's model, asked for once per car (loadCarModel keeps the answers for the page: by iRacing's car
// folder when the collector sent it, else by its exact name) and its lighter copy loaded for deck.gl; a car without
// one, or whose model fails, is the generic car. Keyed by modelLookup's key
const modelLookup = (car: Pick<MapCar, 'carKey' | 'carName'>): string | null =>
  car.carKey?.trim() ? `key:${car.carKey.trim()}` : car.carName?.trim() ? `name:${car.carName.trim()}` : null;

function useCarModels(lookups: string[]): Map<string, LoadedModel> {
  const key = [...new Set(lookups)].sort().join('\n');
  const [models, setModels] = useState<Map<string, LoadedModel>>(new Map());
  useEffect(() => {
    let live = true;
    for (const lookup of key ? key.split('\n') : []) {
      const value = lookup.slice(4);
      loadCarModel(lookup.startsWith('key:') ? { carKey: value } : { carName: value })
        .then(async (model) => {
          if (!model) return;
          const scenegraph = await loadDeckModel(liteModelUrl(model.url));
          if (!live) return;
          const loaded = { model, scenegraph, normalization: normalizationMatrix(model.normalization, model.rawBounds) };
          setModels((previous) => (previous.get(lookup)?.model.url === model.url ? previous : new Map(previous).set(lookup, loaded)));
        })
        .catch((error) => console.warn('Live Racing 3D map: car model not loaded:', error));
    }
    return () => {
      live = false;
    };
  }, [key]);
  return models;
}

export default function LiveTrackMap3D({
  outline,
  alts,
  areas,
  cars,
  lengthMeters,
  imageryOpacity,
  followId,
  leaderId = null,
}: {
  // The exact outline's [lat, lon] points (point i at LapDistPct i / points.length), and their altitudes (m) when known
  outline: LatLon[];
  alts?: number[] | null;
  areas: Area[];
  cars: MapCar[];
  lengthMeters: number | null;
  // The satellite imagery's opacity (0-1, 0 hides it)
  imageryOpacity: number;
  // The car Follow chases (MapCar.id): the page's focused driver
  followId: string | null;
  // The session's leader (MapCar.id), whom Auto Switch's cameras follow round the lap; null: the followed car
  leaderId?: string | null;
}) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.liveRacing.map3d;
  const units = useUnits();
  const geometry = useMemo(() => outlineGeometry(outline, alts), [outline, alts]);
  const shown = useLiveCarPositions(cars, lengthMeters ?? geometry?.length ?? 0);
  const models = useCarModels(cars.flatMap((car) => modelLookup(car) ?? []));
  const settings = useMapSettings();
  const tiles = useMemo(() => (settings?.available ? imageryTiles(outline) : []), [outline, settings]);

  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const [follow, setFollow] = useState(false);
  // The view as the viewer last moved it, and the outline it was for (another track opens fitted again)
  const [saved, setSaved] = useState<{ view: MapViewState; outline: LatLon[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [heightScale, setHeightScale] = useState(DEFAULT_HEIGHT_SCALE);
  // Overview's camera (null: the whole track, or where the viewer moved it), and the view part way through gliding to
  // it, as deck.gl reports it (keyed by the camera view it's going to, so a new one starts a new glide)
  const [camera, setCamera] = useState<CameraMode | null>(null);
  const [glide, setGlide] = useState<{ key: string; view: MapViewState } | null>(null);
  const [cameraPitch, setCameraPitch] = useState(() => storedNumber(PITCH_KEY, AREA_CAMERA_PITCH, AREA_CAMERA_PITCH_RANGE));
  const [cameraShare, setCameraShare] = useState(() => storedNumber(SHARE_KEY, AREA_CAMERA_SHARE, AREA_CAMERA_SHARE_RANGE));

  if (!geometry) return <p className="p-4 text-sm text-muted-foreground">{t.needsExactMap}</p>;
  const origin = geometry.origin;
  const hilly = geometry.heights !== null && heightRange(geometry) > 0.5;
  const hs = hilly ? heightScale : 0;
  const offsets = { coordinateSystem: COORDINATE_SYSTEM.METER_OFFSETS, coordinateOrigin: [origin[1], origin[0], 0] as Vec3 };

  const placed: Placed[] = cars.flatMap((car) => {
    const pct = shown[car.id];
    if (pct == null) return [];
    const color = rgba(car.color);
    return [{ car, at: placeCar(geometry, pct, hs), color: car.dim ? faded(color) : color, model: models.get(modelLookup(car) ?? '') ?? null }];
  });
  const followed = followId ? placed.find((p) => p.car.id === followId) ?? null : null;

  const overview = (): MapViewState => {
    const xs = geometry.points.map((p) => p[0]);
    const ys = geometry.points.map((p) => p[1]);
    const [width, height] = [size?.width || 800, size?.height || 600];
    const { longitude, latitude, zoom } = new WebMercatorViewport({ width, height }).fitBounds(
      [toLngLat(origin, [Math.min(...xs), Math.min(...ys)]), toLngLat(origin, [Math.max(...xs), Math.max(...ys)])],
      { padding: Math.min(40, width / 4, height / 4) }
    );
    // A little further out than flat, as tilting brings the near side closer
    return {
      longitude,
      latitude,
      zoom: zoom - 0.25,
      pitch: OVERVIEW_PITCH,
      bearing: 0,
      position: [0, 0, (heightRange(geometry) * hs) / 2],
      ...VIEW_LIMITS,
    };
  };
  // Low behind the followed car, looking the way the track goes (a wider span than the car's own, so the camera
  // swings round a corner smoothly)
  const chase = (p: Placed): MapViewState => {
    const [longitude, latitude] = toLngLat(origin, [p.at.position[0], p.at.position[1]]);
    const yaw = headingAt(geometry, shown[p.car.id] ?? 0, CHASE_HEADING_SPAN);
    return {
      longitude,
      latitude,
      zoom: FOLLOW.zoom,
      pitch: FOLLOW.pitch,
      bearing: 90 - yaw,
      position: [0, 0, p.at.position[2]],
      ...VIEW_LIMITS,
    };
  };
  const following = follow && followed !== null;
  // The camera's quarter: the one picked, or with Auto Switch the leader's (the followed car's without a leader)
  const leaderPct = (leaderId ? shown[leaderId] : undefined) ?? (followId ? shown[followId] : undefined) ?? null;
  const cameraQuarter = camera === null ? null : camera === 'auto' ? (leaderPct === null ? null : cameraArea(leaderPct)) : camera;
  const cameraKey = !following && cameraQuarter !== null && size ? `${cameraQuarter}:${size.width}x${size.height}:${hs}:${cameraPitch}:${cameraShare}` : null;
  const cameraView = (quarter: number): MapViewState => {
    const cam = areaCamera(geometry, quarter, {
      width: size?.width || 800,
      height: size?.height || 600,
      heightScale: hs,
      pitch: cameraPitch,
      share: cameraShare,
    });
    const [longitude, latitude] = toLngLat(origin, cam.center);
    return { longitude, latitude, zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing, position: [0, 0, cam.height], ...VIEW_LIMITS };
  };
  // A new camera view glides there (deck.gl's transition, whose steps come back through onViewStateChange as glide)
  const viewState: MapViewState = following
    ? chase(followed)
    : cameraKey !== null
      ? glide?.key === cameraKey
        ? glide.view
        : {
            ...cameraView(cameraQuarter!),
            transitionDuration: CAMERA_GLIDE_MS,
            transitionInterpolator: new GlideInterpolator(geometry, size?.height || 600),
            transitionEasing: easeInOut,
            transitionInterruption: TRANSITION_EVENTS.BREAK,
          }
      : saved && saved.outline === outline
        ? saved.view
        : overview();
  const scale = carScaleAt(viewState.zoom, viewState.latitude) * (following ? FOLLOW_CAR_SCALE : 1);

  const modelled = new Map<string, Placed[]>();
  for (const p of placed) if (p.model) modelled.set(p.model.model.url, [...(modelled.get(p.model.model.url) ?? []), p]);
  const generic = placed.filter((p) => !p.model);
  const pose = (p: Placed) => ({ position: p.at.position, yaw: p.at.yaw, pitch: p.at.pitch, steer: 0 });
  // A wheel's place on a car drawn `scale` times real size: its offset from the car's middle scaled the same
  const scaledWheels = generic.flatMap((p) =>
    wheelsOf(pose(p)).map((w) => ({
      position: [0, 1, 2].map((k) => p.at.position[k] + (w.position[k] - p.at.position[k]) * scale) as Vec3,
      orientation: w.orientation,
    }))
  );
  const area = (a: Area) => stretch(geometry, a.start, a.end, hs);
  const start = placeCar(geometry, 0, hs);
  const startYaw = (start.yaw * Math.PI) / 180;
  const across: Vec3[] = [-1, 1].map((side): Vec3 => [
    start.position[0] - Math.sin(startYaw) * (ROAD_WIDTH / 2) * side,
    start.position[1] + Math.cos(startYaw) * (ROAD_WIDTH / 2) * side,
    start.position[2] + LIFT * 1.5,
  ]);
  const ring = stretch(geometry, 0, 0.9999, hs);
  ring.push(ring[0]);
  const lifted = (path: Vec3[], lift: number) => path.map(([x, y, z]): Vec3 => [x, y, z + lift]);
  // The wall under the road: a thin footprint along each stretch between two points, as tall as the road there
  const curtain = hs > 0
    ? ring.slice(1).map((b, i) => {
        const a = ring[i];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const [nx, ny] = [(-(b[1] - a[1]) / length) * CURTAIN_HALF_THICKNESS, ((b[0] - a[0]) / length) * CURTAIN_HALF_THICKNESS];
        return {
          polygon: [[a[0] + nx, a[1] + ny, 0], [b[0] + nx, b[1] + ny, 0], [b[0] - nx, b[1] - ny, 0], [a[0] - nx, a[1] - ny, 0]] as Vec3[],
          elevation: (a[2] + b[2]) / 2,
        };
      })
    : [];

  const layers = [
    ...(imageryOpacity > 0
      ? tiles.map(
          (tile) =>
            new BitmapLayer({
              id: `imagery-${tile.z}-${tile.x}-${tile.y}`,
              image: `/api/map-tiles/${tile.z}/${tile.x}/${tile.y}`,
              bounds: tile.bounds,
              opacity: imageryOpacity,
              parameters: UNDERNEATH,
            })
        )
      : []),
    new SolidPolygonLayer<(typeof curtain)[number]>({
      id: 'road-curtain',
      data: curtain,
      getPolygon: (piece) => piece.polygon,
      getElevation: (piece) => piece.elevation,
      getFillColor: CURTAIN_COLOR,
      extruded: true,
      parameters: { depthWriteEnabled: false },
      ...offsets,
    }),
    new PathLayer<Vec3[]>({
      id: 'road-edges',
      data: [lifted(ring, 0.05)],
      getPath: (path) => path,
      getColor: EDGE_COLOR,
      getWidth: ROAD_WIDTH + 1.6,
      widthUnits: 'meters',
      widthMinPixels: 7,
      jointRounded: true,
      ...offsets,
    }),
    new PathLayer<Vec3[]>({
      id: 'road',
      data: [lifted(ring, 0.1)],
      getPath: (path) => path,
      getColor: ROAD_COLOR,
      getWidth: ROAD_WIDTH,
      widthUnits: 'meters',
      widthMinPixels: 5,
      jointRounded: true,
      ...offsets,
    }),
    new PathLayer<Vec3[]>({
      id: 'start-finish',
      data: [across],
      getPath: (path) => path,
      getColor: START_FINISH_COLOR,
      getWidth: 1.5,
      widthUnits: 'meters',
      widthMinPixels: 2,
      ...offsets,
    }),
    // A white ring under the RacingCoach.app drivers' cars, as on the 2D map
    new ScatterplotLayer<Placed>({
      id: 'watched-rings',
      data: placed.filter((p) => !p.car.fieldCar),
      getPosition: (p) => [p.at.position[0], p.at.position[1], p.at.position[2] + LIFT * 1.5],
      getRadius: 4.2 * scale,
      radiusUnits: 'meters',
      stroked: true,
      filled: false,
      getLineColor: WHITE,
      getLineWidth: 0.5 * scale,
      lineWidthUnits: 'meters',
      lineWidthMinPixels: 1.5,
      ...offsets,
    }),
    ...[...modelled.entries()].map(
      ([url, group]) =>
        new ScenegraphLayer<Placed>({
          id: `model-${url}`,
          data: group,
          scenegraph: group[0].model!.scenegraph as never,
          getPosition: (p) => p.at.position,
          // The painted model's greys times the driver's color: the bodywork in it, the dark parts darker
          getColor: (p) => p.color,
          getTransformMatrix: (p) => multiply(deckPoseMatrix([0, 0, 0], p.at.pitch, p.at.yaw), multiply(scaling(scale), p.model!.normalization)),
          _lighting: 'pbr',
          pickable: true,
          updateTriggers: { getTransformMatrix: [scale], getColor: [group.map((p) => p.car.color).join()] },
          ...offsets,
        })
    ),
    ...GENERIC_PARTS.map(
      ({ id, mesh, color, material }) =>
        new SimpleMeshLayer<Placed>({
          id,
          data: generic,
          mesh,
          getPosition: (p) => p.at.position,
          getOrientation: (p) => [p.at.pitch, p.at.yaw, 0],
          getScale: [scale, scale, scale],
          getColor: color,
          material,
          pickable: id === 'car-bodies',
          ...offsets,
        })
    ),
    new SimpleMeshLayer<{ position: Vec3; orientation: Vec3 }>({
      id: 'wheels',
      data: scaledWheels,
      mesh: WHEEL_MESH,
      getPosition: (w) => w.position,
      getOrientation: (w) => w.orientation,
      getScale: [scale, scale, scale],
      getColor: WHITE,
      material: MATERIAL,
      ...offsets,
    }),
    new TextLayer<Area>({
      id: 'focus-area-names',
      data: areas,
      getPosition: (a) => {
        const path = area(a);
        const [x, y, z] = path[Math.floor(path.length / 2)] ?? [0, 0, 0];
        return [x, y, z + 1];
      },
      getText: (a) => a.name,
      getSize: 12,
      getColor: [226, 232, 240, 230],
      getPixelOffset: [0, 14],
      outlineWidth: 3,
      outlineColor: [15, 18, 24, 220],
      fontSettings: { sdf: true },
      characterSet: 'auto',
      ...offsets,
    }),
    new TextLayer<Placed>({
      id: 'car-labels',
      data: placed,
      getPosition: (p) => [p.at.position[0], p.at.position[1], p.at.position[2] + 1.4 * scale],
      getText: (p) => p.car.label,
      getSize: (p) => (p.car.fieldCar ? 12 : 14),
      getColor: WHITE,
      getPixelOffset: [0, -12],
      outlineWidth: 3,
      outlineColor: [0, 0, 0, 230],
      fontWeight: 700,
      fontSettings: { sdf: true },
      characterSet: 'auto',
      pickable: true,
      updateTriggers: { getPosition: [scale] },
      ...offsets,
    }),
  ];

  const credits = [...new Set(placed.map((p) => p.model?.model.attribution).filter((a): a is string => !!a))];
  const genericShown = generic.length > 0;
  const buttonClass =
    'px-2 py-1 rounded text-xs font-semibold whitespace-nowrap text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-primary';
  const pressedClass = 'bg-primary/15 text-primary hover:text-primary';

  return (
    <div className="relative w-full h-full bg-slate-800 touch-none" ref={boxRef} data-testid="live-map-3d">
      {size && (
        <DeckGL
          width={size.width}
          height={size.height}
          layers={layers}
          viewState={viewState}
          controller={{ dragRotate: true, touchRotate: true }}
          onViewStateChange={({ viewState: next, interactionState }) => {
            const byHand = interactionState.isDragging || interactionState.isZooming || interactionState.isRotating || interactionState.isPanning;
            // A step of the glide to a camera's view
            if (interactionState.inTransition && !byHand) {
              if (cameraKey !== null) setGlide({ key: cameraKey, view: { ...(next as MapViewState), ...VIEW_LIMITS } });
              return;
            }
            // Moving the view by hand leaves Follow and the cameras
            if (byHand) {
              setFollow(false);
              setCamera(null);
              setGlide(null);
            }
            setSaved({ view: { ...(next as MapViewState), ...VIEW_LIMITS }, outline });
          }}
          getTooltip={({ object }: PickingInfo<Placed>) =>
            object && 'car' in object ? { text: object.car.title ?? object.car.label } : null
          }
          onError={() => setFailed(true)}
        />
      )}
      {failed && <p className="absolute inset-x-4 top-4 rounded-md bg-black/70 px-3 py-2 text-sm text-white">{t.failed}</p>}

      {!following && (
        <div
          role="group"
          aria-label={t.cameras}
          className="absolute top-12 right-2 flex flex-col items-stretch gap-1 rounded-lg border border-border bg-card/90 p-1 shadow"
          data-testid="live-map-3d-cameras"
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-pressed={camera === 'auto'}
              title={t.autoSwitchHelp}
              className={`${buttonClass} ${camera === 'auto' ? pressedClass : ''}`}
              data-track="liveRacing.map3d.autoSwitch"
              onClick={() => {
                setCamera(camera === 'auto' ? null : 'auto');
                setGlide(null);
              }}
            >
              {t.autoSwitch}
            </button>
            {Array.from({ length: CAMERA_AREAS }, (_, quarter) => {
              const picked = camera === quarter;
              // With Auto Switch, the camera it's on now is marked too
              const live = camera === 'auto' && cameraQuarter === quarter;
              return (
                <button
                  key={quarter}
                  type="button"
                  aria-pressed={picked}
                  aria-current={live ? 'true' : undefined}
                  title={fmt(t.cameraHelp, { n: quarter + 1, from: quarter * 25, to: (quarter + 1) * 25 })}
                  className={`${buttonClass} ${picked ? pressedClass : live ? 'text-primary underline underline-offset-4' : ''}`}
                  data-track={`liveRacing.map3d.cam${quarter + 1}`}
                  onClick={() => {
                    setFollow(false);
                    setCamera(picked ? null : quarter);
                    setGlide(null);
                  }}
                >
                  {fmt(t.camera, { n: quarter + 1 })}
                </button>
              );
            })}
          </div>
          {/* How the cameras look: their tilt and how much of the quarter's width they take in */}
          <label className="flex items-center gap-2 px-2 text-xs font-semibold text-muted-foreground" title={t.cameraPitchHelp}>
            <span className="w-24 shrink-0">{t.cameraPitch}</span>
            <input
              type="range"
              min={AREA_CAMERA_PITCH_RANGE.min}
              max={AREA_CAMERA_PITCH_RANGE.max}
              step={1}
              value={cameraPitch}
              onChange={(event) => {
                const value = Number(event.target.value);
                setCameraPitch(value);
                storeNumber(PITCH_KEY, value);
              }}
              className="flex-1 accent-primary"
              data-track="liveRacing.map3d.cameraPitch"
              data-testid="live-map-3d-camera-pitch"
            />
            <span className="w-10 text-right tabular-nums">{cameraPitch}°</span>
          </label>
          <label className="flex items-center gap-2 px-2 pb-1 text-xs font-semibold text-muted-foreground" title={t.cameraShareHelp}>
            <span className="w-24 shrink-0">{t.cameraShare}</span>
            <input
              type="range"
              min={AREA_CAMERA_SHARE_RANGE.min}
              max={AREA_CAMERA_SHARE_RANGE.max}
              step={0.01}
              value={cameraShare}
              onChange={(event) => {
                const value = Number(event.target.value);
                setCameraShare(value);
                storeNumber(SHARE_KEY, value);
              }}
              className="flex-1 accent-primary"
              data-track="liveRacing.map3d.cameraShare"
              data-testid="live-map-3d-camera-share"
            />
            <span className="w-10 text-right tabular-nums">{Math.round(cameraShare * 100)}%</span>
          </label>
        </div>
      )}

      <div className="absolute top-2 right-2 flex items-center gap-1 rounded-lg border border-border bg-card/90 p-1 shadow">
        <button
          type="button"
          aria-pressed={!following}
          className={`${buttonClass} ${!following ? pressedClass : ''}`}
          data-track="liveRacing.map3d.overview"
          onClick={() => {
            setFollow(false);
            setSaved(null);
            setCamera(null);
            setGlide(null);
          }}
        >
          {t.overview}
        </button>
        <button
          type="button"
          aria-pressed={following}
          title={t.followHelp}
          disabled={!followed}
          className={`${buttonClass} ${following ? pressedClass : ''}`}
          data-track="liveRacing.map3d.follow"
          onClick={() => setFollow(!follow)}
        >
          {t.follow}
        </button>
        {hilly && (
          <select
            aria-label={t.heightScale}
            title={t.heightScaleHelp}
            value={heightScale}
            onChange={(event) => setHeightScale(Number(event.target.value))}
            data-track="liveRacing.map3d.heightScale"
            className="px-1 py-1 rounded bg-transparent text-xs font-semibold text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {HEIGHT_SCALES.map((n) => (
              <option key={n} value={n} className="bg-card text-foreground">
                {n === 0 ? t.heightFlat : fmt(t.heightOption, { n })}
              </option>
            ))}
          </select>
        )}
      </div>

      <p className="absolute bottom-0 left-0 max-w-[80%] px-1.5 py-0.5 text-[10px] text-white/85 bg-black/45 rounded-tr pointer-events-none">
        {[
          scale > 1 ? fmt(t.carScale, { n: scale }) : t.trueSize,
          !hilly ? t.flat : hs === 0 ? t.flatChosen : fmt(t.heights, { n: hs, rise: `${Math.round(distanceFromMeters(heightRange(geometry), units))} ${DISTANCE_UNIT[units]}` }),
          t.headings,
          genericShown ? t.generic : null,
          ...credits.map((credit) => fmt(dictionary.setups.carModels.credit, { credit })),
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {imageryOpacity > 0 && tiles.length > 0 && settings?.attribution && (
        <p className="absolute bottom-0 right-0 px-1.5 py-0.5 text-[10px] text-white/80 bg-black/45 rounded-tl pointer-events-none">
          {settings.attribution}
        </p>
      )}
    </div>
  );
}
