import { COORDINATE_SYSTEM } from '@deck.gl/core';
import { BitmapLayer, PathLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { placeCar, stretch, type ImageryTile, type OutlineGeometry, type Vec3 } from '@/lib/liveMap3d';

// The Live Racing 3D map's track (src/components/LiveTrackMap3D.tsx), shared with the 3D Camera Manager's previews
// (src/components/broadcastCameras/), so an Admin sets the cameras up on exactly the picture Live Racing shows: the
// satellite tiles under the track, the road at the outline's altitudes (times heightScale) with a see-through wall
// under it down to the imagery, the start/finish line and the focus areas' names. Every layer is in meters round the
// outline's middle (sceneOffsets). Layer ids are fixed, so deck.gl reuses their buffers and textures from frame to
// frame, and between the views of one Deck (the Camera Manager's four-camera grid shares one set).

type Rgba = [number, number, number, number];
export type SceneArea = { name: string; start: number; end: number };

export const ROAD_WIDTH = 14; // m
const ROAD_COLOR: Rgba = [58, 63, 72, 235];
const EDGE_COLOR: Rgba = [230, 232, 236, 230];
const START_FINISH_COLOR: Rgba = [255, 255, 255, 255];
// The imagery under everything, never hiding the road or cars
const UNDERNEATH = { depthWriteEnabled: false, depthCompare: 'always' as const };
// The see-through wall under a raised road, down to the imagery (at the track's lowest point), so its height reads
const CURTAIN_COLOR: Rgba = [148, 163, 184, 70];
const CURTAIN_HALF_THICKNESS = 0.4; // m
// The start/finish line on the road, above it so it isn't hidden in it
export const LIFT = 0.15; // m

export const sceneOffsets = (geometry: OutlineGeometry) => ({
  coordinateSystem: COORDINATE_SYSTEM.METER_OFFSETS,
  coordinateOrigin: [geometry.origin[1], geometry.origin[0], 0] as Vec3,
});

export function trackSceneLayers({
  geometry,
  tiles,
  imageryOpacity,
  areas,
  heightScale,
}: {
  geometry: OutlineGeometry;
  tiles: ImageryTile[];
  // 0-1; 0 hides the imagery
  imageryOpacity: number;
  areas: SceneArea[];
  heightScale: number;
}) {
  const offsets = sceneOffsets(geometry);
  const hs = heightScale;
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
  const curtain =
    hs > 0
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

  return [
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
    new TextLayer<SceneArea>({
      id: 'focus-area-names',
      data: areas,
      getPosition: (a) => {
        const path = stretch(geometry, a.start, a.end, hs);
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
  ];
}
