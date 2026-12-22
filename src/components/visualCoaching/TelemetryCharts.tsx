'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { channelOnGrid, sharedDistanceGrid } from '@/lib/visualCoaching/align';
import type { LessonAction, LessonChannel } from '@/lib/visualCoaching/lessonSchema';
import type { TelemetrySegment } from '@/lib/visualCoaching/segment';
import { DISTANCE_UNIT, distanceFromMeters, SPEED_UNIT, speedFromMetersPerSecond } from '@/lib/units';
import { COLORS, REFERENCE_DASH, markerLabelRows, type Layers, type Subscribe } from './playerTypes';

const W = 1000;
const H = 150;
const PAD = { left: 46, right: 10, top: 10, bottom: 22 };

type ChartKey = 'steering' | 'speed' | 'timeDelta';

function niceRange(values: number[], symmetric: boolean): [number, number] {
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return [-1, 1];
  let [lo, hi] = [Math.min(...finite), Math.max(...finite)];
  if (symmetric) {
    const m = Math.max(Math.abs(lo), Math.abs(hi), 1e-3);
    [lo, hi] = [-m, m];
  }
  const pad = (hi - lo || 1) * 0.08;
  return [lo - pad, hi + pad];
}

// TelemetryChartAnimator in the design's terms: steering, speed and the time delta against distance along the segment,
// both laps on one scale, with a cursor moved straight on the SVG each frame (one line where both cars are at the same
// place; one per car when they're time-aligned). The lesson's highlights, markers, emphasis and zoom come in as
// overlays. Steering is plotted right up, like Lap Compare's.
export default function TelemetryCharts({
  driver,
  reference,
  overlays,
  layers,
  subscribe,
}: {
  driver: TelemetrySegment;
  reference: TelemetrySegment;
  overlays: LessonAction[];
  layers: Layers;
  subscribe: Subscribe;
}) {
  const { t } = useLanguage();
  const text = t.visualCoaching.player;
  const units = useUnits();
  const zoom = overlays.find((o): o is Extract<LessonAction, { type: 'zoomCorner' }> => o.type === 'zoomCorner');
  const emphasis = overlays.find((o): o is Extract<LessonAction, { type: 'emphasizeChannel' }> => o.type === 'emphasizeChannel')?.channel ?? null;

  const grid = useMemo(() => sharedDistanceGrid(driver, reference, 0.5), [driver, reference]);
  const series = useMemo(() => {
    const dTime = channelOnGrid(driver, 'time', grid);
    const rTime = channelOnGrid(reference, 'time', grid);
    return {
      steering: { driver: channelOnGrid(driver, 'steering', grid).map((v) => -v), reference: channelOnGrid(reference, 'steering', grid).map((v) => -v) },
      speed: {
        driver: channelOnGrid(driver, 'speed', grid).map((v) => speedFromMetersPerSecond(v, units)),
        reference: channelOnGrid(reference, 'speed', grid).map((v) => speedFromMetersPerSecond(v, units)),
      },
      timeDelta: { driver: dTime.map((v, i) => v - rTime[i]), reference: null as number[] | null },
    };
  }, [driver, reference, grid, units]);

  const [x0, x1] = zoom ? [zoom.fromM, zoom.toM] : [grid[0] ?? 0, grid[grid.length - 1] ?? 1];
  const xOf = (m: number) => PAD.left + ((m - x0) / (x1 - x0 || 1)) * (W - PAD.left - PAD.right);

  const cursors = useRef<Record<ChartKey, { driver: SVGLineElement | null; reference: SVGLineElement | null }>>({
    steering: { driver: null, reference: null },
    speed: { driver: null, reference: null },
    timeDelta: { driver: null, reference: null },
  });
  const range = useRef({ x0, x1 });
  useEffect(() => {
    range.current = { x0, x1 };
  }, [x0, x1]);

  useEffect(
    () =>
      subscribe((frame) => {
        const { x0: a, x1: b } = range.current;
        const toX = (m: number) => PAD.left + ((m - a) / (b - a || 1)) * (W - PAD.left - PAD.right);
        const sameSpot = frame.state.cursor.mode === 'distance';
        for (const key of Object.keys(cursors.current) as ChartKey[]) {
          const { driver: dl, reference: rl } = cursors.current[key];
          const dx = toX(frame.driver.dist);
          const rx = toX(frame.reference.dist);
          if (dl) {
            dl.setAttribute('x1', dx.toFixed(1));
            dl.setAttribute('x2', dx.toFixed(1));
            dl.style.display = dx >= PAD.left && dx <= W - PAD.right ? '' : 'none';
          }
          if (rl) {
            rl.setAttribute('x1', rx.toFixed(1));
            rl.setAttribute('x2', rx.toFixed(1));
            rl.style.display = !sameSpot && rx >= PAD.left && rx <= W - PAD.right ? '' : 'none';
          }
        }
      }),
    [subscribe]
  );

  const highlights = overlays.filter((o): o is Extract<LessonAction, { type: 'highlightTelemetry' }> => o.type === 'highlightTelemetry');
  const markers = overlays.filter((o): o is Extract<LessonAction, { type: 'showMarker' }> => o.type === 'showMarker');
  const labelRows = markerLabelRows(markers);
  const markerLabels = t.visualCoaching.markers;

  const chart = (key: ChartKey, title: string, unit: string) => {
    const s = series[key];
    const inView = (vals: number[]) => vals.filter((_, i) => grid[i] >= x0 && grid[i] <= x1);
    const [lo, hi] = niceRange([...inView(s.driver), ...(s.reference ? inView(s.reference) : [])], key !== 'speed');
    const yOf = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * (H - PAD.top - PAD.bottom);
    const path = (vals: number[]) => {
      let d = '';
      let pen = false;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] < x0 || grid[i] > x1 || !Number.isFinite(vals[i])) {
          pen = false;
          continue;
        }
        d += `${pen ? 'L' : 'M'}${xOf(grid[i]).toFixed(1)},${yOf(vals[i]).toFixed(1)}`;
        pen = true;
      }
      return d;
    };
    const channel: LessonChannel = key;
    const dim = emphasis !== null && emphasis !== channel;
    const ticks = 4;
    return (
      <figure key={key} className={`rounded-md border bg-background/40 px-2 pt-1 transition-opacity duration-300 ${emphasis === channel ? 'border-amber-500/70 ring-1 ring-amber-500/40' : 'border-border'} ${dim ? 'opacity-45' : ''}`}>
        <figcaption className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
          <span>{title}</span>
          <span className="font-normal">{unit}</span>
        </figcaption>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-28 w-full" preserveAspectRatio="none" role="img" aria-label={title}>
          {/* Highlighted stretches of this channel */}
          {highlights.filter((h) => h.channel === channel).map((h, i) => (
            <rect key={i} x={xOf(Math.max(h.fromM, x0))} y={PAD.top} width={Math.max(0, xOf(Math.min(h.toM, x1)) - xOf(Math.max(h.fromM, x0)))} height={H - PAD.top - PAD.bottom} fill={COLORS.emphasis} fillOpacity={0.16} />
          ))}
          {/* Grid */}
          {Array.from({ length: ticks + 1 }, (_, i) => lo + ((hi - lo) * i) / ticks).map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={W - PAD.right} y1={yOf(v)} y2={yOf(v)} stroke="currentColor" strokeOpacity={0.08} />
              <text x={PAD.left - 6} y={yOf(v)} dy="0.35em" textAnchor="end" fontSize="11" fill="currentColor" opacity={0.6}>
                {key === 'timeDelta' ? v.toFixed(2) : Math.round(v)}
              </text>
            </g>
          ))}
          {key !== 'speed' && <line x1={PAD.left} x2={W - PAD.right} y1={yOf(0)} y2={yOf(0)} stroke="currentColor" strokeOpacity={0.3} />}
          {layers.markers &&
            markers.map((m, i) =>
              m.atM >= x0 && m.atM <= x1 ? (
                <g key={i}>
                  <line x1={xOf(m.atM)} x2={xOf(m.atM)} y1={PAD.top} y2={H - PAD.bottom} stroke={m.source === 'reference' ? COLORS.reference : m.marker === 'reversal' ? COLORS.driver : COLORS.emphasis} strokeWidth={1.5} strokeDasharray="3 3" />
                  {key === 'steering' && labelRows.has(i) && (
                    <text x={xOf(m.atM) + 3} y={PAD.top + 10 + (labelRows.get(i) ?? 0) * 11} fontSize="10" fill="currentColor" opacity={0.75}>{markerLabels[m.marker]}</text>
                  )}
                </g>
              ) : null
            )}
          <g fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke">
            {s.reference && layers.reference && <path d={path(s.reference)} stroke={COLORS.reference} strokeDasharray={REFERENCE_DASH} vectorEffect="non-scaling-stroke" />}
            {(layers.driver || key === 'timeDelta') && <path d={path(s.driver)} stroke={key === 'timeDelta' ? COLORS.emphasis : COLORS.driver} vectorEffect="non-scaling-stroke" />}
          </g>
          <line ref={(el) => { cursors.current[key].reference = el; }} y1={PAD.top} y2={H - PAD.bottom} stroke={COLORS.reference} strokeWidth={2} style={{ display: 'none' }} />
          <line ref={(el) => { cursors.current[key].driver = el; }} y1={PAD.top} y2={H - PAD.bottom} stroke="currentColor" strokeWidth={2} />
        </svg>
      </figure>
    );
  };

  const distanceUnit = DISTANCE_UNIT[units];
  const axisTicks = 5;
  return (
    <div className="flex flex-col gap-2 p-3 text-foreground">
      {layers.steering && chart('steering', text.steeringChart, '°')}
      {layers.speed && chart('speed', text.speedChart, SPEED_UNIT[units])}
      {layers.timeDelta && chart('timeDelta', text.deltaChart, 's')}
      <div className="flex justify-between px-2 text-[10px] text-muted-foreground" style={{ paddingLeft: `${(PAD.left / W) * 100}%` }}>
        {Array.from({ length: axisTicks + 1 }, (_, i) => x0 + ((x1 - x0) * i) / axisTicks).map((m) => (
          <span key={m} className="tabular-nums">{Math.round(distanceFromMeters(m, units))}</span>
        ))}
      </div>
      <div className="text-center text-[10px] text-muted-foreground">{text.distanceAxis.replace('{unit}', distanceUnit)}</div>
    </div>
  );
}
