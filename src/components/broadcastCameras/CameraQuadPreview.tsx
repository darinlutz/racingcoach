'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import DeckGL from '@deck.gl/react';
import { MapView, type MapViewState } from '@deck.gl/core';
import { trackSceneLayers, type SceneArea } from '@/components/track3dSceneLayers';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { DISTANCE_UNIT, distanceFromMeters } from '@/lib/units';
import { areaHeight, CAMERA_COLORS, coveragePercent, viewOfCamera, type CameraNumber, type CameraSource, type LocalCamera } from '@/lib/broadcastCameras/cameraRules';
import { toLngLat, type ImageryTile, type OutlineGeometry } from '@/lib/liveMap3d';

// The 3D Camera Manager's four-camera preview (docs/broadcast-cameras.md): what Cam 1-4 show, side by side in a 2×2
// grid, each 4:3 like Live Racing. One Deck with four views, so the track's layers, buffers and satellite textures are
// made once and shared by all four. Clicking one picks that camera for editing.

type ViewState = MapViewState & { fovy?: number };
const VIEW_IDS = ['cam1', 'cam2', 'cam3', 'cam4'] as const;

export type QuadCamera = { number: CameraNumber; camera: LocalCamera; source: CameraSource; dirty: boolean };

export default function CameraQuadPreview({
  geometry,
  tiles,
  imageryOpacity,
  areas,
  heightScale,
  cameras,
  selected,
  onSelect,
  onError,
  readOnly = false,
}: {
  geometry: OutlineGeometry;
  tiles: ImageryTile[];
  imageryOpacity: number;
  areas: SceneArea[];
  heightScale: number;
  cameras: QuadCamera[];
  readOnly?: boolean;
  selected?: CameraNumber;
  onSelect?: (n: CameraNumber) => void;
  onError: () => void;
}) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.broadcastCameras;
  const units = useUnits();
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const views = useMemo(
    () =>
      VIEW_IDS.map(
        (id, i) => new MapView({ id, x: `${(i % 2) * 50}%`, y: `${Math.floor(i / 2) * 50}%`, width: '50%', height: '50%', controller: false })
      ),
    []
  );
  const cellHeight = (size?.height || 600) / 2;
  const viewState: Record<string, ViewState> = {};
  for (const c of cameras) {
    const v = viewOfCamera(geometry, c.camera, areaHeight(geometry, c.number, heightScale), cellHeight);
    const [longitude, latitude] = toLngLat(geometry.origin, v.center);
    viewState[VIEW_IDS[c.number - 1]] = { longitude, latitude, zoom: v.zoom, pitch: v.pitch, bearing: v.bearing, position: [0, 0, v.height], fovy: v.fovy, maxPitch: 80, maxZoom: 30, minZoom: 0 };
  }
  const layers = trackSceneLayers({ geometry, tiles, imageryOpacity, areas, heightScale });

  return (
    <div ref={boxRef} className="absolute inset-0" data-testid="camera-quad-preview">
      {size && (
        <DeckGL width={size.width} height={size.height} views={views} layers={layers} viewState={viewState as never} onError={onError} />
      )}
      <div className="absolute inset-0 grid grid-cols-2 grid-rows-2">
        {cameras.map((c) => {
          const coverage = Math.round(coveragePercent(geometry, c.number, c.camera, heightScale));
          const isSelected = c.number === selected;
          return (
            <button
              key={c.number}
              type="button"
              onClick={() => onSelect?.(c.number)}
              disabled={readOnly}
              aria-pressed={isSelected}
              title={readOnly ? undefined : t.quadHint}
              data-track={`broadcastCameras.quad.cam${c.number}`}
              className={`relative text-left outline-none focus-visible:ring-2 focus-visible:ring-primary ${isSelected ? 'ring-2 ring-inset' : 'border border-black/40'}`}
              style={isSelected ? ({ '--tw-ring-color': CAMERA_COLORS[c.number] } as React.CSSProperties) : undefined}
            >
              <span className="absolute left-2 top-2 flex items-center gap-2 rounded bg-black/65 px-2 py-1 text-[11px] font-semibold text-white">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: CAMERA_COLORS[c.number] }} />
                {fmt(t.camera, { n: c.number })}
                <span className="font-normal text-white/80">{t.source[c.source]}</span>
                {c.dirty && <span className="text-amber-300">{t.unsaved}</span>}
              </span>
              {!readOnly && <span className="absolute bottom-2 left-2 rounded bg-black/65 px-2 py-1 font-mono text-[10px] text-white/90">
                {t.altitude} {distanceFromMeters(c.camera.altitude, units).toFixed(1)} {DISTANCE_UNIT[units]} · {t.tilt} {c.camera.tilt.toFixed(1)}° · {t.coverage} {coverage}%
              </span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
