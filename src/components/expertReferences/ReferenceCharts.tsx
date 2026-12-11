'use client';

import { useMemo, useRef, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import type { ChartSeries, LineSeries } from '@/lib/expertReferences/normalize';
import { distanceFromMeters, DISTANCE_UNIT, speedFromMetersPerSecond, SPEED_UNIT } from '@/lib/units';
import { fmtNumber } from './shared';

// An Expert Reference's telemetry by distance from the line (docs/expert-references.md): stacked charts sharing one
// distance axis and one crosshair, and the driving line. Up to two laps: the reference (blue) and one compared with it
// (red), each drawn at its own distances, never resampled onto the other's. The series come already thinned by the
// server (chartSeries keeps each bucket's min and max), so peaks survive. Gear is drawn as steps, never a slope.

export type ChartLap = { label: string; series: ChartSeries; line?: LineSeries };

const COLORS = ['#3b82f6', '#ef4444'];
const WIDTH = 1000;
const PANEL_HEIGHT = 120;
const PAD_LEFT = 56;
const PAD_RIGHT = 12;

type PanelSpec = {
  id: string;
  title: string;
  unit: string;
  // The channels drawn and how a value is shown; the second channel of a pair is dashed
  channels: { name: string; label?: string; dashed?: boolean; color?: string }[];
  convert: (v: number) => number;
  step?: boolean;
  fixed?: [number, number];
  unverified?: boolean;
  digits: number;
};

export default function ReferenceCharts({ laps }: { laps: ChartLap[] }) {
  const { t: dictionary, locale } = useLanguage();
  const t = dictionary.expertReferences.charts;
  const units = useUnits();
  const [hover, setHover] = useState<number | null>(null);
  const [zoom, setZoom] = useState<[number, number] | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number | null } | null>(null);

  const has = (name: string) => laps.some((l) => l.series.channels[name]?.some((v) => v !== null));
  const panels: PanelSpec[] = useMemo(() => {
    const deg = (v: number) => (v * 180) / Math.PI;
    const list: PanelSpec[] = [
      { id: 'speed', title: t.speed, unit: SPEED_UNIT[units], channels: [{ name: 'Speed' }], convert: (v) => speedFromMetersPerSecond(v, units), digits: 1 },
      {
        id: 'pedals',
        title: t.pedals,
        unit: '%',
        channels: [
          { name: 'Throttle', label: t.throttle, color: '#22c55e' },
          { name: 'Brake', label: t.brake, color: '#ef4444' },
        ],
        convert: (v) => v * 100,
        fixed: [0, 100],
        digits: 0,
      },
      { id: 'steering', title: t.steering, unit: '°', channels: [{ name: 'SteeringWheelAngle' }], convert: deg, digits: 0 },
      { id: 'gear', title: t.gear, unit: '', channels: [{ name: 'Gear' }], convert: (v) => v, step: true, digits: 0 },
      {
        id: 'slip',
        title: t.tireSlip,
        unit: '',
        channels: [
          { name: 'FrontAxleSlip', label: t.front },
          { name: 'RearAxleSlip', label: t.rear, dashed: true },
        ],
        convert: (v) => v,
        unverified: true,
        digits: 3,
      },
      { id: 'yaw', title: t.yawRate, unit: '°/s', channels: [{ name: 'YawRate' }], convert: deg, digits: 1 },
      { id: 'balance', title: t.balance, unit: '', channels: [{ name: 'CarBalance' }], convert: (v) => v, unverified: true, digits: 3 },
    ];
    // Two laps: one channel per panel colored by lap (the pedals keep their colors, dashed for the second lap)
    return list.filter((p) => p.channels.some((c) => has(c.name)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laps, units, t]);

  const fullRange = useMemo<[number, number]>(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const l of laps) {
      const d = l.series.distanceM;
      if (d.length) {
        lo = Math.min(lo, d[0]);
        hi = Math.max(hi, d[d.length - 1]);
      }
    }
    return Number.isFinite(lo) && hi > lo ? [lo, hi] : [0, 1];
  }, [laps]);
  const [x0, x1] = zoom ?? fullRange;
  const xOf = (d: number) => PAD_LEFT + ((d - x0) / (x1 - x0)) * (WIDTH - PAD_LEFT - PAD_RIGHT);
  const dOf = (px: number) => x0 + ((px - PAD_LEFT) / (WIDTH - PAD_LEFT - PAD_RIGHT)) * (x1 - x0);

  const pointerDistance = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * WIDTH;
    return Math.min(x1, Math.max(x0, dOf(px)));
  };

  const nearest = (distances: number[], d: number) => {
    let lo = 0;
    let hi = distances.length - 1;
    if (hi < 0) return -1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (distances[mid] < d) lo = mid;
      else hi = mid;
    }
    return Math.abs(distances[lo] - d) <= Math.abs(distances[hi] - d) ? lo : hi;
  };

  const height = panels.length * PANEL_HEIGHT + 28;
  const ticks = useMemo(() => {
    const span = distanceFromMeters(x1 - x0, units);
    const raw = span / 8;
    const pow = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw;
    const first = Math.ceil(distanceFromMeters(x0, units) / step) * step;
    const out: number[] = [];
    for (let v = first; v <= distanceFromMeters(x1, units) + 1e-9; v += step) out.push(v);
    return out;
  }, [x0, x1, units]);

  if (!panels.length) return <p className="text-sm text-muted-foreground">{t.noData}</p>;

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        {laps.map((l, i) => (
          <span key={i} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-5" style={{ background: COLORS[i] }} />
            {l.label}
          </span>
        ))}
        {zoom && (
          <button type="button" onClick={() => setZoom(null)} className="ml-auto rounded border border-border px-2 py-0.5 hover:bg-secondary">
            ⤢
          </button>
        )}
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${WIDTH} ${height}`}
        className="w-full touch-none select-none rounded-lg bg-secondary/40"
        role="img"
        aria-label={panels.map((p) => p.title).join(', ')}
        onPointerMove={(e) => {
          const d = pointerDistance(e);
          setHover(d);
          if (drag) setDrag({ from: drag.from, to: d });
        }}
        onPointerLeave={() => setHover(null)}
        onPointerDown={(e) => {
          setDrag({ from: pointerDistance(e), to: null });
        }}
        onPointerUp={(e) => {
          const start = drag?.from ?? null;
          setDrag(null);
          if (start === null) return;
          const end = pointerDistance(e);
          if (Math.abs(end - start) > (x1 - x0) / 100) setZoom([Math.min(start, end), Math.max(start, end)]);
        }}
      >
        {panels.map((panel, pi) => {
          const top = pi * PANEL_HEIGHT + 6;
          const plotH = PANEL_HEIGHT - 22;
          let lo = Infinity;
          let hi = -Infinity;
          if (panel.fixed) [lo, hi] = panel.fixed;
          else {
            for (const l of laps)
              for (const c of panel.channels) {
                const values = l.series.channels[c.name];
                if (!values) continue;
                l.series.distanceM.forEach((d, i) => {
                  const v = values[i];
                  if (v === null || d < x0 || d > x1) return;
                  const cv = panel.convert(v);
                  lo = Math.min(lo, cv);
                  hi = Math.max(hi, cv);
                });
              }
            if (!Number.isFinite(lo)) [lo, hi] = [0, 1];
            if (hi - lo < 1e-9) [lo, hi] = [lo - 1, hi + 1];
            const padding = (hi - lo) * 0.08;
            lo -= padding;
            hi += padding;
          }
          const yOf = (v: number) => top + 14 + (1 - (v - lo) / (hi - lo)) * plotH;
          return (
            <g key={panel.id}>
              <text x={PAD_LEFT} y={top + 9} className="fill-muted-foreground" fontSize={11} fontWeight={600}>
                {panel.title}
                {panel.unit ? ` (${panel.unit})` : ''}
                {panel.unverified ? ` · ${t.unverified}` : ''}
              </text>
              <line x1={PAD_LEFT} x2={WIDTH - PAD_RIGHT} y1={top + 14 + plotH} y2={top + 14 + plotH} stroke="currentColor" className="text-border" />
              {[lo, hi].map((v, i) => (
                <text key={i} x={PAD_LEFT - 6} y={yOf(v) + (i ? 9 : -2)} textAnchor="end" className="fill-muted-foreground" fontSize={10}>
                  {fmtNumber(v, panel.digits, locale)}
                </text>
              ))}
              {lo < 0 && hi > 0 && <line x1={PAD_LEFT} x2={WIDTH - PAD_RIGHT} y1={yOf(0)} y2={yOf(0)} stroke="currentColor" strokeDasharray="2 4" className="text-border" />}
              {laps.map((lap, li) =>
                panel.channels.map((c) => {
                  const values = lap.series.channels[c.name];
                  if (!values) return null;
                  let d = '';
                  let pen = false;
                  lap.series.distanceM.forEach((dist, i) => {
                    const v = values[i];
                    if (v === null || dist < x0 - (x1 - x0) * 0.01 || dist > x1 + (x1 - x0) * 0.01) {
                      pen = false;
                      return;
                    }
                    const x = xOf(dist);
                    const y = yOf(panel.convert(v));
                    if (!pen) d += `M${x.toFixed(1)},${y.toFixed(1)}`;
                    else if (panel.step) d += `H${x.toFixed(1)}V${y.toFixed(1)}`;
                    else d += `L${x.toFixed(1)},${y.toFixed(1)}`;
                    pen = true;
                  });
                  const color = laps.length > 1 ? COLORS[li] : c.color ?? COLORS[0];
                  const dashed = (laps.length > 1 && panel.channels.length > 1 && c !== panel.channels[0]) || (laps.length === 1 && c.dashed) || (li === 1 && !!c.color);
                  return <path key={`${li}-${c.name}`} d={d} fill="none" stroke={color} strokeWidth={1.4} strokeDasharray={dashed ? '5 3' : undefined} vectorEffect="non-scaling-stroke" />;
                })
              )}
              {hover !== null &&
                laps.map((lap, li) => {
                  const idx = nearest(lap.series.distanceM, hover);
                  if (idx < 0) return null;
                  return panel.channels.map((c, ci) => {
                    const v = lap.series.channels[c.name]?.[idx];
                    if (v == null) return null;
                    return (
                      <text key={`${li}-${c.name}`} x={WIDTH - PAD_RIGHT} y={top + 9 + (li * panel.channels.length + ci) * 11} textAnchor="end" fontSize={10} fontWeight={600} fill={laps.length > 1 ? COLORS[li] : c.color ?? COLORS[0]}>
                        {c.label ? `${c.label} ` : ''}
                        {fmtNumber(panel.convert(v), panel.digits, locale)}
                      </text>
                    );
                  });
                })}
            </g>
          );
        })}
        {ticks.map((v) => {
          const x = xOf(v / distanceFromMeters(1, units));
          return (
            <g key={v}>
              <line x1={x} x2={x} y1={0} y2={height - 22} stroke="currentColor" strokeOpacity={0.25} className="text-border" />
              <text x={x} y={height - 8} textAnchor="middle" className="fill-muted-foreground" fontSize={10}>
                {fmtNumber(v, 0, locale)}
              </text>
            </g>
          );
        })}
        <text x={WIDTH - PAD_RIGHT} y={height - 8} textAnchor="end" className="fill-muted-foreground" fontSize={10}>
          {t.distance.replace('{unit}', DISTANCE_UNIT[units])}
        </text>
        {hover !== null && <line x1={xOf(hover)} x2={xOf(hover)} y1={0} y2={height - 22} stroke="currentColor" className="text-foreground" strokeOpacity={0.6} />}
        {drag && drag.to !== null && (
          <rect x={Math.min(xOf(drag.from), xOf(drag.to))} y={0} width={Math.abs(xOf(drag.to) - xOf(drag.from))} height={height - 22} fill="currentColor" className="text-primary" opacity={0.12} />
        )}
      </svg>
    </div>
  );
}

// The driving line(s) from above: latitude and longitude placed on a flat projection around their middle, or the
// provider's own x/y (not on the earth, said so). A second lap is drawn only when both are on the earth or both local.
export function ReferenceLine({ lines, labels }: { lines: LineSeries[]; labels: string[] }) {
  const { t: dictionary } = useLanguage();
  const t = dictionary.expertReferences.charts;
  const usable = lines.filter((l): l is NonNullable<LineSeries> => !!l && l.points.length > 1);
  const kind = usable[0]?.kind;
  const drawn = usable.filter((l) => l.kind === kind);
  const projected = useMemo(() => {
    if (!drawn.length) return null;
    const all = drawn.flatMap((l) => l.points);
    const lat0 = kind === 'latlon' ? all.reduce((s, p) => s + p[0], 0) / all.length : 0;
    const k = Math.cos((lat0 * Math.PI) / 180);
    // [east, north] in comparable units
    const xy = drawn.map((l) => l.points.map(([a, b]) => (kind === 'latlon' ? [b * k, a] : [a, b]) as [number, number]));
    const xs = xy.flat().map((p) => p[0]);
    const ys = xy.flat().map((p) => p[1]);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const span = Math.max(maxX - minX, maxY - minY) || 1;
    const size = 400;
    const pad = 12;
    return xy.map((pts) =>
      pts
        .map(([x, y], i) => `${i ? 'L' : 'M'}${(pad + ((x - minX) / span) * (size - 2 * pad)).toFixed(1)},${(size - pad - ((y - minY) / span) * (size - 2 * pad)).toFixed(1)}`)
        .join('')
    );
  }, [drawn, kind]);
  if (!projected) return <p className="text-sm text-muted-foreground">{t.noData}</p>;
  return (
    <figure>
      <svg viewBox="0 0 400 400" className="mx-auto w-full max-w-md rounded-lg bg-secondary/40">
        {projected.map((d, i) => (
          <path key={i} d={d} fill="none" stroke={COLORS[i]} strokeWidth={2} strokeLinejoin="round" opacity={i ? 0.85 : 1} />
        ))}
      </svg>
      <figcaption className="mt-1 text-center text-xs text-muted-foreground">
        {drawn.map((_, i) => labels[i]).join(' · ')}
        {kind === 'local' ? ` · ${t.lineLocal}` : ''}
      </figcaption>
    </figure>
  );
}

// A thumbnail of the line for the library's table
export function LineThumbnail({ line }: { line: LineSeries | null }) {
  const d = useMemo(() => {
    if (!line || line.points.length < 2) return null;
    const lat0 = line.kind === 'latlon' ? line.points[0][0] : 0;
    const k = Math.cos((lat0 * Math.PI) / 180);
    const xy = line.points.map(([a, b]) => (line.kind === 'latlon' ? [b * k, a] : [a, b]));
    const xs = xy.map((p) => p[0]);
    const ys = xy.map((p) => p[1]);
    const [minX, minY] = [Math.min(...xs), Math.min(...ys)];
    const span = Math.max(Math.max(...xs) - minX, Math.max(...ys) - minY) || 1;
    return xy.map(([x, y], i) => `${i ? 'L' : 'M'}${(2 + ((x - minX) / span) * 36).toFixed(1)},${(38 - ((y - minY) / span) * 36).toFixed(1)}`).join('');
  }, [line]);
  if (!d) return <div className="h-10 w-10 rounded bg-secondary" />;
  return (
    <svg viewBox="0 0 40 40" className="h-10 w-10 rounded bg-secondary">
      <path d={d} fill="none" stroke="#3b82f6" strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}
