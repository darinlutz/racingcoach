'use client';

import { useEffect, useMemo, useRef } from 'react';
import { frameAtDistance } from '@/lib/visualCoaching/align';
import type { LessonAction } from '@/lib/visualCoaching/lessonSchema';
import type { TelemetrySegment } from '@/lib/visualCoaching/segment';
import { useLanguage } from '@/components/LanguageProvider';
import { COLORS, REFERENCE_DASH, markerLabelRows, prefersReducedMotion, type Layers, type Subscribe } from './playerTypes';

type Box = { x: number; y: number; w: number; h: number };

// The lines in SVG coordinates: x east, y south (north up), meters
function linePath(seg: TelemetrySegment, fromM = -Infinity, toM = Infinity): string {
  let d = '';
  let pen = false;
  for (let i = 0; i < seg.x.length; i++) {
    const [x, y, m] = [seg.x[i], seg.y[i], seg.dist[i]];
    if (!Number.isFinite(x) || !Number.isFinite(y) || m < fromM || m > toM) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${x.toFixed(2)},${(-y).toFixed(2)}`;
    pen = true;
  }
  return d;
}

function boxOf(segs: TelemetrySegment[], fromM = -Infinity, toM = Infinity): Box | null {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const seg of segs) {
    for (let i = 0; i < seg.x.length; i++) {
      if (!Number.isFinite(seg.x[i]) || seg.dist[i] < fromM || seg.dist[i] > toM) continue;
      minX = Math.min(minX, seg.x[i]);
      maxX = Math.max(maxX, seg.x[i]);
      minY = Math.min(minY, -seg.y[i]);
      maxY = Math.max(maxY, -seg.y[i]);
    }
  }
  if (!Number.isFinite(minX)) return null;
  // Square-ish with a margin, so a straight stretch doesn't become a sliver
  const size = Math.max(maxX - minX, maxY - minY, 40) * 1.18;
  const [cx, cy] = [(minX + maxX) / 2, (minY + maxY) / 2];
  return { x: cx - size / 2, y: cy - size / 2, w: size, h: size };
}

const MARKER_SIZE = 0.022; // of the view's width

// The corner from above (CornerMapRenderer, RacingLineAnimator, VehicleAnimator and ReferencePointMarker in the
// design's terms): both laps' recorded lines from their own Lat/Lon, a car on each at the frame's place pointing the way
// it travels, the lesson's markers, and its zoom. Nothing here is drawn from anything but the laps' positions: there
// are no track edges or curbs in RacingCoach's data, so none are drawn.
export default function CornerMap({
  driver,
  reference,
  overlays,
  layers,
  subscribe,
  areaFromM,
  areaToM,
}: {
  driver: TelemetrySegment;
  reference: TelemetrySegment;
  overlays: LessonAction[];
  layers: Layers;
  subscribe: Subscribe;
  areaFromM: number;
  areaToM: number;
}) {
  const { t } = useLanguage();
  const text = t.visualCoaching.player;
  const svgRef = useRef<SVGSVGElement>(null);
  const driverCar = useRef<SVGGElement>(null);
  const referenceCar = useRef<SVGGElement>(null);
  const view = useRef<Box | null>(null);
  const target = useRef<Box | null>(null);

  const paths = useMemo(
    () => ({
      driver: linePath(driver),
      reference: linePath(reference),
      driverArea: linePath(driver, areaFromM, areaToM),
    }),
    [driver, reference, areaFromM, areaToM]
  );
  const fullBox = useMemo(() => boxOf([driver, reference]), [driver, reference]);
  const zoom = overlays.find((o): o is Extract<LessonAction, { type: 'zoomCorner' }> => o.type === 'zoomCorner');
  const zoomBox = useMemo(
    () => (zoom ? boxOf([driver, reference], zoom.fromM, zoom.toM) : null),
    [driver, reference, zoom]
  );
  // Sized once from the whole segment, so the cars and markers don't grow and shrink with the zoom's animation
  const unit = (fullBox?.w ?? 100) * MARKER_SIZE;

  useEffect(() => {
    target.current = zoomBox ?? fullBox;
    if (!view.current || prefersReducedMotion()) view.current = target.current;
  }, [zoomBox, fullBox]);

  useEffect(
    () =>
      subscribe((frame) => {
        // The view eases towards the zoom asked for
        const [v, goal] = [view.current, target.current];
        if (v && goal) {
          const k = 0.12;
          view.current = { x: v.x + (goal.x - v.x) * k, y: v.y + (goal.y - v.y) * k, w: v.w + (goal.w - v.w) * k, h: v.h + (goal.h - v.h) * k };
          const b = view.current;
          svgRef.current?.setAttribute('viewBox', `${b.x.toFixed(2)} ${b.y.toFixed(2)} ${b.w.toFixed(2)} ${b.h.toFixed(2)}`);
        }
        for (const [ref, f, shown] of [
          [driverCar, frame.driver, frame.state.visible.driver],
          [referenceCar, frame.reference, frame.state.visible.reference],
        ] as const) {
          const g = ref.current;
          if (!g) continue;
          const ok = shown && Number.isFinite(f.x) && Number.isFinite(f.y);
          g.style.display = ok ? '' : 'none';
          if (ok) {
            const heading = Number.isFinite(f.heading) ? (f.heading * 180) / Math.PI : 0;
            g.setAttribute('transform', `translate(${f.x.toFixed(2)},${(-f.y).toFixed(2)}) rotate(${heading.toFixed(1)})`);
          }
        }
      }),
    [subscribe]
  );

  const markers = overlays.filter((o): o is Extract<LessonAction, { type: 'showMarker' }> => o.type === 'showMarker');
  const markerLabels = t.visualCoaching.markers;
  const annotation = overlays.find((o): o is Extract<LessonAction, { type: 'showAnnotation' }> => o.type === 'showAnnotation' && o.anchor === 'map');
  const noPositions = !driver.available.position && !reference.available.position;

  if (!fullBox || noPositions) {
    return <div className="flex h-full min-h-48 items-center justify-center p-6 text-center text-sm text-muted-foreground">{text.positionsMissing}</div>;
  }

  // A car: an arrow pointing where it travels; the driver's solid, the reference's outlined (not color alone)
  const car = (color: string, solid: boolean) => (
    <path
      d={`M0,${-unit * 1.4} L${unit * 0.75},${unit * 0.9} L0,${unit * 0.45} L${-unit * 0.75},${unit * 0.9} Z`}
      fill={solid ? color : 'var(--card)'}
      stroke={color}
      strokeWidth={unit * 0.25}
      strokeLinejoin="round"
    />
  );

  const labelRows = markerLabelRows(markers);
  const markerAt = (m: Extract<LessonAction, { type: 'showMarker' }>, which: 'driver' | 'reference', i: number) => {
    const seg = which === 'driver' ? driver : reference;
    const f = frameAtDistance(seg, m.atM);
    if (!Number.isFinite(f.x)) return null;
    const color = which === 'reference' ? COLORS.reference : m.marker === 'reversal' ? COLORS.driver : COLORS.emphasis;
    return (
      <g key={`${i}-${which}`} transform={`translate(${f.x},${-f.y})`}>
        <circle r={unit * 0.7} fill="none" stroke={color} strokeWidth={unit * 0.28} />
        {(which === 'driver' || m.source === 'reference') && labelRows.has(i) && (
          <text x={unit * 1.1} y={-unit * 0.9 + (labelRows.get(i) ?? 0) * unit * 1.8} fontSize={unit * 1.5} fill={color} className="font-semibold" style={{ paintOrder: 'stroke' }} stroke="var(--card)" strokeWidth={unit * 0.35}>
            {markerLabels[m.marker]}
          </text>
        )}
      </g>
    );
  };

  const b = fullBox;
  return (
    <div className="relative h-full w-full">
      <svg
        ref={svgRef}
        viewBox={`${b.x} ${b.y} ${b.w} ${b.h}`}
        className="h-full w-full"
        role="img"
        aria-label={`${text.driverLine}, ${text.referenceLine}`}
        preserveAspectRatio="xMidYMid meet"
      >
        {layers.lines && (
          <g fill="none" strokeLinecap="round" strokeLinejoin="round">
            {/* The focus area, under the lines */}
            <path d={paths.driverArea} stroke={COLORS.emphasis} strokeOpacity={0.18} strokeWidth={14} vectorEffect="non-scaling-stroke" />
            {layers.reference && (
              <path d={paths.reference} stroke={COLORS.reference} strokeWidth={3} strokeDasharray={REFERENCE_DASH} vectorEffect="non-scaling-stroke" />
            )}
            {layers.driver && <path d={paths.driver} stroke={COLORS.driver} strokeWidth={3} vectorEffect="non-scaling-stroke" />}
          </g>
        )}
        {layers.markers && markers.flatMap((m, i) => (m.source === 'both' ? (['driver', 'reference'] as const) : [m.source]).map((w) => markerAt(m, w, i)))}
        {layers.cars && (
          <>
            <g ref={referenceCar} style={{ display: layers.reference ? undefined : 'none' }}>
              {car(COLORS.reference, false)}
            </g>
            <g ref={driverCar} style={{ display: layers.driver ? undefined : 'none' }}>
              {car(COLORS.driver, true)}
            </g>
          </>
        )}
      </svg>
      <div className="pointer-events-none absolute right-2 top-2 flex flex-col items-center text-[10px] font-semibold text-muted-foreground" aria-hidden>
        <span>▲</span>
        <span>{text.north}</span>
      </div>
      <div className="pointer-events-none absolute bottom-2 left-2 flex flex-col gap-1 rounded bg-card/80 px-2 py-1 text-[11px]">
        <span className="flex items-center gap-2">
          <svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke={COLORS.driver} strokeWidth="3" /></svg>
          {text.driverLine}
        </span>
        <span className="flex items-center gap-2">
          <svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke={COLORS.reference} strokeWidth="3" strokeDasharray={REFERENCE_DASH} /></svg>
          {text.referenceLine}
        </span>
      </div>
      {layers.annotations && annotation && (
        <div className="absolute left-1/2 top-2 -translate-x-1/2 rounded-md border border-amber-500/60 bg-card/90 px-3 py-1 text-sm font-semibold text-amber-500">
          {annotation.text}
        </div>
      )}
    </div>
  );
}
