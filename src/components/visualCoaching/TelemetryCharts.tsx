'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { channelOnGrid, sharedDistanceGrid } from '@/lib/visualCoaching/align';
import { cornerDirection, insideOffsets } from '@/lib/visualCoaching/evidence';
import type { ChartChannel, LessonAction, LessonChannel } from '@/lib/visualCoaching/lessonSchema';
import type { TelemetrySegment } from '@/lib/visualCoaching/segment';
import { DISTANCE_UNIT, distanceFromMeters, SPEED_UNIT, speedFromMetersPerSecond } from '@/lib/units';
import { COLORS, REFERENCE_DASH, markerLabelRows, type Layers, type Subscribe } from './playerTypes';

const W = 1000;
const H = 150;
const PAD = { left: 46, right: 10, top: 10, bottom: 22 };

type ChartKey = ChartChannel;
// Charts drawn from 0 (pedals, 0-100 %) rather than about 0 (steering, the time delta, the line offset) or fitted (speed)
const FROM_ZERO: ReadonlySet<ChartKey> = new Set(['brake', 'throttle']);
const FITTED: ReadonlySet<ChartKey> = new Set(['speed']);

// Which of the player's Show switches each chart follows
function shownChart(key: ChartKey, layers: Layers): boolean {
  if (key === 'brake' || key === 'throttle') return layers.pedals;
  if (key === 'lineOffset') return layers.lines;
  return layers[key];
}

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

// TelemetryChartAnimator in the design's terms: the lesson's charts (def.charts: steering, speed, brake, throttle, the
// time delta, the line offset) against distance along the segment, both laps on one scale, with a cursor moved straight
// on the SVG each frame (one line where both cars are at the same place; one per car when they're time-aligned). The
// lesson's highlights, markers, emphasis and zoom come in as overlays. Steering is plotted right up, like Lap
// Compare's; the line offset is the driver's line from the reference's, + towards the inside of the corner.
export default function TelemetryCharts({
  driver,
  reference,
  charts,
  areaFromM,
  areaToM,
  overlays,
  layers,
  subscribe,
}: {
  driver: TelemetrySegment;
  reference: TelemetrySegment;
  charts: ChartChannel[];
  areaFromM: number;
  areaToM: number;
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
      brake: { driver: channelOnGrid(driver, 'brake', grid).map((v) => v * 100), reference: channelOnGrid(reference, 'brake', grid).map((v) => v * 100) },
      throttle: { driver: channelOnGrid(driver, 'throttle', grid).map((v) => v * 100), reference: channelOnGrid(reference, 'throttle', grid).map((v) => v * 100) },
      timeDelta: { driver: dTime.map((v, i) => v - rTime[i]), reference: null as number[] | null },
      lineOffset: {
        driver: insideOffsets(driver, reference, grid, cornerDirection(reference, areaFromM, areaToM)).map((m) => distanceFromMeters(m, units)),
        reference: null as number[] | null,
      },
    } satisfies Record<ChartKey, { driver: number[]; reference: number[] | null }>;
  }, [driver, reference, grid, units, areaFromM, areaToM]);

  const [x0, x1] = zoom ? [zoom.fromM, zoom.toM] : [grid[0] ?? 0, grid[grid.length - 1] ?? 1];
  const xOf = (m: number) => PAD.left + ((m - x0) / (x1 - x0 || 1)) * (W - PAD.left - PAD.right);

  const cursors = useRef<Partial<Record<ChartKey, { driver: SVGLineElement | null; reference: SVGLineElement | null }>>>({});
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
        for (const lines of Object.values(cursors.current)) {
          if (!lines) continue;
          const { driver: dl, reference: rl } = lines;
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

  const labelChart = charts.find((c) => shownChart(c, layers));
  const chart = (key: ChartKey, title: string, unit: string) => {
    const s = series[key];
    const inView = (vals: number[]) => vals.filter((_, i) => grid[i] >= x0 && grid[i] <= x1);
    const values = [...inView(s.driver), ...(s.reference ? inView(s.reference) : [])];
    const [lo, hi] = FROM_ZERO.has(key) ? [-5, 105] : niceRange(values, !FITTED.has(key));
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
      <figure key={key} data-testid={`chart-${key}`} className={`rounded-md border bg-background/40 px-2 pt-1 transition-opacity duration-300 ${emphasis === channel ? 'border-amber-500/70 ring-1 ring-amber-500/40' : 'border-border'} ${dim ? 'opacity-45' : ''}`}>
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
          {(FROM_ZERO.has(key) ? [0, 25, 50, 75, 100] : Array.from({ length: ticks + 1 }, (_, i) => lo + ((hi - lo) * i) / ticks)).map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={W - PAD.right} y1={yOf(v)} y2={yOf(v)} stroke="currentColor" strokeOpacity={0.08} />
              <text x={PAD.left - 6} y={yOf(v)} dy="0.35em" textAnchor="end" fontSize="11" fill="currentColor" opacity={0.6}>
                {key === 'timeDelta' ? v.toFixed(2) : key === 'lineOffset' ? v.toFixed(1) : Math.round(v)}
              </text>
            </g>
          ))}
          {!FITTED.has(key) && <line x1={PAD.left} x2={W - PAD.right} y1={yOf(0)} y2={yOf(0)} stroke="currentColor" strokeOpacity={0.3} />}
          {layers.markers &&
            markers.map((m, i) =>
              m.atM >= x0 && m.atM <= x1 ? (
                <g key={i}>
                  <line x1={xOf(m.atM)} x2={xOf(m.atM)} y1={PAD.top} y2={H - PAD.bottom} stroke={m.source === 'reference' ? COLORS.reference : m.source === 'driver' ? COLORS.driver : COLORS.emphasis} strokeWidth={1.5} strokeDasharray="3 3" />
                  {key === labelChart && labelRows.has(i) && (
                    <text x={xOf(m.atM) + 3} y={PAD.top + 10 + (labelRows.get(i) ?? 0) * 11} fontSize="10" fill="currentColor" opacity={0.75}>{markerLabels[m.marker]}</text>
                  )}
                </g>
              ) : null
            )}
          <g fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke">
            {s.reference && layers.reference && <path d={path(s.reference)} stroke={COLORS.reference} strokeDasharray={REFERENCE_DASH} vectorEffect="non-scaling-stroke" />}
            {(layers.driver || !s.reference) && <path d={path(s.driver)} stroke={key === 'timeDelta' ? COLORS.emphasis : COLORS.driver} vectorEffect="non-scaling-stroke" />}
          </g>
          <line ref={(el) => { (cursors.current[key] ??= { driver: null, reference: null }).reference = el; }} y1={PAD.top} y2={H - PAD.bottom} stroke={COLORS.reference} strokeWidth={2} style={{ display: 'none' }} />
          <line ref={(el) => { (cursors.current[key] ??= { driver: null, reference: null }).driver = el; }} y1={PAD.top} y2={H - PAD.bottom} stroke="currentColor" strokeWidth={2} />
        </svg>
      </figure>
    );
  };

  const distanceUnit = DISTANCE_UNIT[units];
  const chartTitle: Record<ChartKey, string> = {
    steering: text.steeringChart, speed: text.speedChart, brake: text.brakeChart, throttle: text.throttleChart, timeDelta: text.deltaChart, lineOffset: text.lineOffsetChart,
  };
  const chartUnit: Record<ChartKey, string> = { steering: '°', speed: SPEED_UNIT[units], brake: '%', throttle: '%', timeDelta: 's', lineOffset: distanceUnit };
  const axisTicks = 5;
  return (
    <div className="flex flex-col gap-2 p-3 text-foreground">
      {charts.filter((c) => shownChart(c, layers)).map((c) => chart(c, chartTitle[c], chartUnit[c]))}
      <div className="flex justify-between px-2 text-[10px] text-muted-foreground" style={{ paddingLeft: `${(PAD.left / W) * 100}%` }}>
        {Array.from({ length: axisTicks + 1 }, (_, i) => x0 + ((x1 - x0) * i) / axisTicks).map((m) => (
          <span key={m} className="tabular-nums">{Math.round(distanceFromMeters(m, units))}</span>
        ))}
      </div>
      <div className="text-center text-[10px] text-muted-foreground">{text.distanceAxis.replace('{unit}', distanceUnit)}</div>
    </div>
  );
}
