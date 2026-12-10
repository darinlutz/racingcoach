'use client';

import { useMemo, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { markerRange } from '@/components/broadcastCameras/cameraLayers';
import {
  areaHeight,
  CAMERA_COLORS,
  CAMERA_NUMBERS,
  cameraCount,
  cameraTarget,
  footprint,
  visibilityByPoint,
  type CameraNumber,
  type LocalCamera,
} from '@/lib/broadcastCameras/cameraRules';
import { CAMERA_AREAS, type OutlineGeometry } from '@/lib/liveMap3d';

// The 3D Camera Manager's coverage map (docs/broadcast-cameras.md): the track from above, north up, with each
// camera's coverage area (its quarter of the lap) in its color, where each camera stands and which way it looks, the
// ground its view takes in (cameraRules.ts' footprint: its real perspective in the 4:3 reference view, not a circle),
// and the stretches of track no camera sees (gaps) or more than one does (overlaps), worked out point by point
// (visibilityByPoint). Each layer can be turned off. Updates as the cameras are edited.

type LayerKey = 'track' | 'areas' | 'footprints' | 'cameras' | 'directions' | 'gaps' | 'overlaps';
const LAYERS: LayerKey[] = ['track', 'areas', 'footprints', 'cameras', 'directions', 'gaps', 'overlaps'];

export default function CameraCoverageMap({
  geometry,
  cameras,
  selected,
  heightScale,
  onSelect,
}: {
  geometry: OutlineGeometry;
  cameras: { number: CameraNumber; camera: LocalCamera }[];
  selected: CameraNumber;
  heightScale: number;
  onSelect: (n: CameraNumber) => void;
}) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.broadcastCameras;
  const [shown, setShown] = useState<Set<LayerKey>>(() => new Set(LAYERS));

  const masks = useMemo(() => visibilityByPoint(geometry, cameras.map((c) => c.camera), heightScale), [geometry, cameras, heightScale]);
  const range = markerRange(geometry);
  const drawn = cameras.map((c) => {
    const plane = areaHeight(geometry, c.number, heightScale);
    return { ...c, corners: footprint(c.camera, plane, range), target: cameraTarget(c.camera, plane).target };
  });

  // The view: the track and the cameras, with a margin; north up (SVG's y runs down, so it's -north)
  const xs = [...geometry.points.map((p) => p[0]), ...cameras.map((c) => c.camera.eye[0])];
  const ys = [...geometry.points.map((p) => -p[1]), ...cameras.map((c) => -c.camera.eye[1])];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const pad = Math.max(x1 - x0, y1 - y0) * 0.08 + 20;
  const box = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
  const px = Math.max(box.w, box.h) / 640; // about one screen pixel
  const pt = ([x, y]: [number, number] | number[]) => `${x.toFixed(1)},${(-y).toFixed(1)}`;

  const n = geometry.points.length;
  const quarterPath = (q: number) => {
    const from = Math.floor((q * n) / CAMERA_AREAS);
    const to = Math.floor(((q + 1) * n) / CAMERA_AREAS);
    return Array.from({ length: to - from + 1 }, (_, k) => pt(geometry.points[(from + k) % n])).join(' ');
  };
  const gaps = masks.filter((m) => m === 0).length;
  const overlaps = masks.filter((m) => cameraCount(m) > 1).length;
  const on = (k: LayerKey) => shown.has(k);

  return (
    <div className="rounded-xl border border-border bg-card p-3" data-testid="camera-coverage-map">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-sm font-bold uppercase tracking-wide text-foreground">{t.coverageMap}</h3>
        <div className="flex flex-wrap gap-x-3 gap-y-1" role="group" aria-label={t.coverageMap}>
          {LAYERS.map((k) => (
            <label key={k} className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <input
                type="checkbox"
                className="accent-primary"
                checked={on(k)}
                onChange={() =>
                  setShown((s) => {
                    const next = new Set(s);
                    if (next.has(k)) next.delete(k);
                    else next.add(k);
                    return next;
                  })
                }
              />
              {t.layers[k]}
            </label>
          ))}
        </div>
      </div>
      <svg viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} className="aspect-[4/3] w-full rounded-lg bg-slate-900" role="img" aria-label={t.coverageMap}>
        {on('footprints') &&
          drawn.map((c) => (
            <polygon
              key={`fp${c.number}`}
              points={c.corners.map(pt).join(' ')}
              fill={CAMERA_COLORS[c.number]}
              fillOpacity={c.number === selected ? 0.2 : 0.1}
              stroke={CAMERA_COLORS[c.number]}
              strokeOpacity={c.number === selected ? 0.9 : 0.5}
              strokeWidth={px * (c.number === selected ? 2 : 1)}
              strokeDasharray={`${px * 6} ${px * 4}`}
            />
          ))}
        {on('areas') &&
          CAMERA_NUMBERS.map((num) => (
            <polyline key={`a${num}`} points={quarterPath(num - 1)} fill="none" stroke={CAMERA_COLORS[num]} strokeOpacity={0.55} strokeWidth={px * 9} strokeLinejoin="round" />
          ))}
        {on('track') && <polygon points={geometry.points.map(pt).join(' ')} fill="none" stroke="#e2e8f0" strokeWidth={px * 2.5} strokeLinejoin="round" />}
        {on('track') && (
          <circle cx={geometry.points[0][0]} cy={-geometry.points[0][1]} r={px * 5} fill="#ffffff" stroke="#0f172a" strokeWidth={px * 1.5} />
        )}
        {on('gaps') &&
          masks.map((m, i) =>
            m === 0 ? <circle key={`g${i}`} cx={geometry.points[i][0]} cy={-geometry.points[i][1]} r={px * 3} fill="#ef4444" /> : null
          )}
        {on('overlaps') &&
          masks.map((m, i) =>
            cameraCount(m) > 1 ? <circle key={`o${i}`} cx={geometry.points[i][0]} cy={-geometry.points[i][1]} r={px * 1.8} fill="#fde047" /> : null
          )}
        {on('directions') &&
          drawn.map((c) => (
            <line
              key={`d${c.number}`}
              x1={c.camera.eye[0]}
              y1={-c.camera.eye[1]}
              x2={c.target[0]}
              y2={-c.target[1]}
              stroke={CAMERA_COLORS[c.number]}
              strokeWidth={px * (c.number === selected ? 3 : 2)}
              markerEnd={`url(#arrow${c.number})`}
            />
          ))}
        <defs>
          {CAMERA_NUMBERS.map((num) => (
            <marker key={num} id={`arrow${num}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill={CAMERA_COLORS[num]} />
            </marker>
          ))}
        </defs>
        {on('cameras') &&
          drawn.map((c) => (
            <g key={`c${c.number}`} onClick={() => onSelect(c.number)} className="cursor-pointer">
              <circle cx={c.camera.eye[0]} cy={-c.camera.eye[1]} r={px * (c.number === selected ? 9 : 7)} fill={CAMERA_COLORS[c.number]} stroke="#fff" strokeWidth={px * 2} />
              <text x={c.camera.eye[0]} y={-c.camera.eye[1] - px * 13} fontSize={px * 12} fontWeight={700} textAnchor="middle" fill="#fff" stroke="#000" strokeWidth={px * 3} paintOrder="stroke">
                {c.number}
              </text>
            </g>
          ))}
      </svg>
      <p className="mt-2 text-xs text-muted-foreground">
        {fmt(t.coverageSummary, { gaps: Math.round((100 * gaps) / Math.max(1, n)), overlaps: Math.round((100 * overlaps) / Math.max(1, n)) })}
      </p>
      <p className="text-[11px] text-muted-foreground">{t.coverageNote}</p>
    </div>
  );
}
