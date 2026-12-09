'use client';

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import DeckGL from '@deck.gl/react';
import { WebMercatorViewport, type MapViewState, type PickingInfo } from '@deck.gl/core';
import { trackSceneLayers, type SceneArea } from '@/components/track3dSceneLayers';
import { cameraMarkerLayers, type CameraMarker } from '@/components/broadcastCameras/cameraLayers';
import { areaHeight, cameraOfView, viewOfCamera, type CameraNumber, type LocalCamera } from '@/lib/broadcastCameras/cameraRules';
import { DEFAULT_FOVY, heightRange, toLngLat, toLocal, type ImageryTile, type OutlineGeometry } from '@/lib/liveMap3d';

// The 3D Camera Manager's interactive preview (docs/broadcast-cameras.md): the Live Racing 3D map's own track
// (track3dSceneLayers.ts) in a 4:3 view, like Live Racing's.
// - Inspect: the viewer moves round the track freely, seeing every camera where it stands, its line of sight, the
//   edges of its view and the ground it takes in; clicking a camera picks it. Capture (captureView) turns the view
//   as it is into a camera.
// - Edit camera: the view is the selected camera's; dragging, turning, tilting and zooming it moves the camera, and
//   every change goes straight to onEdit (the draft: nothing is saved until the Admin saves).
// deck.gl's MapView has the camera altitudeOfFovy(fovy) view heights from the point it looks at, so the view is the
// camera exactly (cameraRules.ts' viewOfCamera and cameraOfView).

type ViewState = MapViewState & { fovy?: number };
const LIMITS = { minZoom: 8, maxZoom: 24, maxPitch: 80 };

export type CameraPreviewHandle = { captureView: () => LocalCamera | null };

export default function CameraPreview3D({
  geometry,
  tiles,
  imageryOpacity,
  areas,
  heightScale,
  markers,
  selected,
  mode,
  onEdit,
  onSelect,
  onError,
  handle,
}: {
  geometry: OutlineGeometry;
  tiles: ImageryTile[];
  imageryOpacity: number;
  areas: SceneArea[];
  heightScale: number;
  // The four cameras as they'd be on air now (drafts included)
  markers: CameraMarker[];
  selected: CameraNumber;
  mode: 'inspect' | 'edit';
  onEdit: (camera: LocalCamera) => void;
  onSelect: (n: CameraNumber) => void;
  onError: () => void;
  handle?: Ref<CameraPreviewHandle>;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const height = size?.height || 600;
  const width = size?.width || 800;

  // Inspect's view: the whole track, tilted, until moved (kept while editing, so going back finds it as it was)
  const [inspectView, setInspectView] = useState<{ view: ViewState; geometry: OutlineGeometry } | null>(null);
  const overview = (): ViewState => {
    const xs = geometry.points.map((p) => p[0]);
    const ys = geometry.points.map((p) => p[1]);
    const { longitude, latitude, zoom } = new WebMercatorViewport({ width, height }).fitBounds(
      [toLngLat(geometry.origin, [Math.min(...xs), Math.min(...ys)]), toLngLat(geometry.origin, [Math.max(...xs), Math.max(...ys)])],
      { padding: Math.min(40, width / 4, height / 4) }
    );
    return { longitude, latitude, zoom: zoom - 0.5, pitch: 50, bearing: 0, position: [0, 0, (heightRange(geometry) * heightScale) / 2], fovy: DEFAULT_FOVY, ...LIMITS };
  };
  const inspecting = inspectView && inspectView.geometry === geometry ? inspectView.view : overview();

  const current = markers.find((m) => m.number === selected)?.camera ?? null;
  const plane = areaHeight(geometry, selected, heightScale);
  const editView = (): ViewState | null => {
    if (!current) return null;
    const v = viewOfCamera(geometry, current, plane, height);
    const [longitude, latitude] = toLngLat(geometry.origin, v.center);
    return { longitude, latitude, zoom: v.zoom, pitch: v.pitch, bearing: v.bearing, position: [0, 0, v.height], fovy: v.fovy, ...LIMITS, minZoom: Math.min(LIMITS.minZoom, v.zoom), maxZoom: Math.max(LIMITS.maxZoom, v.zoom) };
  };
  const editing = mode === 'edit' ? editView() : null;
  const viewState = editing ?? inspecting;

  const cameraOf = (v: ViewState, fovy: number): LocalCamera =>
    cameraOfView(
      geometry,
      {
        center: toLocal(geometry.origin, [v.latitude, v.longitude]),
        height: (v.position as number[] | undefined)?.[2] ?? 0,
        bearing: v.bearing ?? 0,
        pitch: v.pitch ?? 0,
        zoom: v.zoom,
        fovy,
      },
      height
    );

  useImperativeHandle(handle, () => ({ captureView: () => cameraOf(inspecting, inspecting.fovy ?? DEFAULT_FOVY) }));

  const layers = [
    ...trackSceneLayers({ geometry, tiles, imageryOpacity, areas, heightScale }),
    ...cameraMarkerLayers({ geometry, markers, selected, heightScale, hidden: mode === 'edit' ? [selected] : [] }),
  ];

  return (
    <div ref={boxRef} className="absolute inset-0 touch-none" data-testid="camera-preview-3d">
      {size && (
        <DeckGL
          width={size.width}
          height={size.height}
          layers={layers}
          viewState={viewState}
          controller={{ dragRotate: true, touchRotate: true, keyboard: true }}
          onViewStateChange={({ viewState: next, interactionState }) => {
            const byHand = interactionState.isDragging || interactionState.isZooming || interactionState.isRotating || interactionState.isPanning;
            if (mode === 'edit' && current) {
              // The camera follows the view; its field of view isn't something the controller changes
              if (byHand) onEdit(cameraOf(next as ViewState, current.fov));
              return;
            }
            setInspectView({ view: { ...(next as ViewState), ...LIMITS }, geometry });
          }}
          onClick={(info: PickingInfo<{ number?: CameraNumber }>) => {
            if (mode === 'inspect' && info.object?.number) onSelect(info.object.number);
          }}
          getCursor={({ isDragging, isHovering }) => (isDragging ? 'grabbing' : isHovering ? 'pointer' : 'grab')}
          onError={onError}
        />
      )}
    </div>
  );
}
