import { LineLayer, PolygonLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import { sceneOffsets } from '@/components/track3dSceneLayers';
import { areaHeight, cameraTarget, CAMERA_COLORS, footprint, type CameraNumber, type LocalCamera } from '@/lib/broadcastCameras/cameraRules';
import type { OutlineGeometry } from '@/lib/liveMap3d';

// The 3D Camera Manager's camera markers in its 3D previews (docs/broadcast-cameras.md): each camera where it stands
// (a dot on a mast down to the ground), its line of sight to the point it looks at, the edges of its view down to the
// ground, and the ground its view takes in (its footprint, cameraRules.ts' footprint, from its real perspective in the
// 4:3 reference view), in its color. Cameras listed in `hidden` aren't drawn (the one being looked through).

type Rgba = [number, number, number, number];
export type CameraMarker = { number: CameraNumber; camera: LocalCamera };

const rgba = (hex: string, alpha: number): Rgba => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha];
};

// How far a view's edges are drawn past the horizon: a little beyond the track
export const markerRange = (geometry: OutlineGeometry) => 1.5 * Math.max(200, ...geometry.points.map(([x, y]) => Math.hypot(x, y)));

export function cameraMarkerLayers({
  geometry,
  markers,
  selected,
  heightScale,
  hidden = [],
  idPrefix = 'cam',
}: {
  geometry: OutlineGeometry;
  markers: CameraMarker[];
  selected: CameraNumber | null;
  heightScale: number;
  hidden?: CameraNumber[];
  idPrefix?: string;
}) {
  const offsets = sceneOffsets(geometry);
  const range = markerRange(geometry);
  const shown = markers.filter((m) => !hidden.includes(m.number));
  const items = shown.map((m) => {
    const plane = areaHeight(geometry, m.number, heightScale);
    const corners = footprint(m.camera, plane, range);
    const { target } = cameraTarget(m.camera, plane);
    const eye: [number, number, number] = [m.camera.eye[0], m.camera.eye[1], m.camera.altitude];
    const strong = selected === null || selected === m.number;
    return { ...m, plane, corners, target, eye, strong, color: CAMERA_COLORS[m.number] };
  });
  type Item = (typeof items)[number];
  const edges = items.flatMap((it) => it.corners.map(([x, y]) => ({ from: it.eye, to: [x, y, it.plane] as [number, number, number], it })));
  return [
    new PolygonLayer<Item>({
      id: `${idPrefix}-footprints`,
      data: items,
      getPolygon: (it) => it.corners.map(([x, y]) => [x, y, it.plane + 0.4]),
      getFillColor: (it) => rgba(it.color, it.strong ? 70 : 35),
      getLineColor: (it) => rgba(it.color, it.strong ? 230 : 140),
      getLineWidth: 2,
      lineWidthUnits: 'pixels',
      stroked: true,
      filled: true,
      parameters: { depthWriteEnabled: false },
      ...offsets,
    }),
    new LineLayer<(typeof edges)[number]>({
      id: `${idPrefix}-frustum`,
      data: edges,
      getSourcePosition: (e) => e.from,
      getTargetPosition: (e) => e.to,
      getColor: (e) => rgba(e.it.color, e.it.strong ? 170 : 80),
      getWidth: 1,
      ...offsets,
    }),
    new LineLayer<Item>({
      id: `${idPrefix}-sight`,
      data: items,
      getSourcePosition: (it) => it.eye,
      getTargetPosition: (it) => it.target,
      getColor: (it) => rgba(it.color, 255),
      getWidth: (it) => (it.strong ? 3 : 2),
      ...offsets,
    }),
    new LineLayer<Item>({
      id: `${idPrefix}-masts`,
      data: items,
      getSourcePosition: (it) => [it.eye[0], it.eye[1], 0],
      getTargetPosition: (it) => it.eye,
      getColor: [226, 232, 240, 160],
      getWidth: 1,
      ...offsets,
    }),
    new ScatterplotLayer<Item>({
      id: `${idPrefix}-eyes`,
      data: items,
      getPosition: (it) => it.eye,
      getRadius: (it) => (it.strong ? 9 : 7),
      radiusUnits: 'pixels',
      getFillColor: (it) => rgba(it.color, 255),
      getLineColor: [255, 255, 255, 255],
      getLineWidth: 2,
      lineWidthUnits: 'pixels',
      stroked: true,
      pickable: true,
      ...offsets,
    }),
    new TextLayer<Item>({
      id: `${idPrefix}-labels`,
      data: items,
      getPosition: (it) => it.eye,
      getText: (it) => `CAM ${it.number}`,
      getSize: 13,
      getColor: [255, 255, 255, 255],
      getPixelOffset: [0, -18],
      outlineWidth: 3,
      outlineColor: [0, 0, 0, 230],
      fontWeight: 700,
      fontSettings: { sdf: true },
      characterSet: 'auto',
      ...offsets,
    }),
  ];
}
