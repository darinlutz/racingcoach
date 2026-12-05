'use client';

import { memo, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ChevronsDownUp, ChevronsUpDown, ListChecks, X } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { BASE_LAP_COLOR, COMPARE_LAP_COLOR } from '@/lib/lapCharts';
import { DISTANCE_UNIT, SPEED_UNIT, distanceFromMeters, speedFromMetersPerSecond, type Units } from '@/lib/units';
import {
  CHART_CHANNELS,
  chartAvailability,
  chartPath,
  chartScale,
  chartValues,
  deltaAtPct,
  valueAtPct,
  type ChartChannel,
  type ChartLap,
} from '@/lib/track3d/lapAnalysis3d';

// 3D Track Analysis's telemetry charts (docs/track-3d-analysis.md, phase 5): the whole lap of both laps under the 3D
// view, on the same LapChannels3D the walls use (no second pipeline). Every chart shares one cursor, the playback
// clock's: the reference car's lap position, with the Compare car's dashed when Elapsed time sync puts it elsewhere.
// A click or drag moves both cars there (onSeek); picking a corner zooms them. The drawn paths are memoized, so playback
// only moves the cursor and the readouts.

const WIDTH = 1000;
const HEIGHT = 100;
const BUCKETS = 500;
// The plots and cursors each on a layer of their own, so moving a cursor during playback never repaints a plot
const LAYER = { willChange: 'transform', contain: 'strict' } as const;
const cursorStyle = (x: number) => ({ transform: `translateX(${x}%)`, willChange: 'transform' });

type Series = {
  id: ChartChannel;
  target: number[] | null;
  compare: number[] | null;
  // Each lap's lap positions, sample by sample
  targetPcts: number[];
  comparePcts: number[];
  scale: [number, number];
  unit: string;
  digits: number;
  signed: boolean;
  reason: string | null;
};

// A chart's values in the viewer's units, and how they're shown
export function displayValues(id: ChartChannel, lap: ChartLap | null, units: Units): number[] | null {
  if (!lap) return null;
  const v = chartValues(id, lap);
  if (!v) return null;
  if (id === 'speed') return v.map((x) => speedFromMetersPerSecond(x, units));
  if (id === 'elevation') return v.map((x) => distanceFromMeters(x, units));
  return v;
}
export function chartUnit(id: ChartChannel, units: Units): { unit: string; digits: number; signed: boolean } {
  switch (id) {
    case 'throttle':
    case 'brake':
    case 'abs':
    case 'tc':
      return { unit: '%', digits: 0, signed: false };
    case 'speed':
      return { unit: SPEED_UNIT[units], digits: 0, signed: false };
    case 'steering':
      return { unit: '°', digits: 0, signed: true };
    case 'gear':
    case 'rpm':
      return { unit: '', digits: 0, signed: false };
    case 'delta':
      return { unit: 's', digits: 2, signed: true };
    case 'frontSlip':
    case 'rearSlip':
    case 'balance':
      return { unit: '°', digits: 1, signed: true };
    case 'latG':
    case 'longG':
      return { unit: 'g', digits: 2, signed: true };
    case 'elevation':
      return { unit: DISTANCE_UNIT[units], digits: 0, signed: false };
    case 'gradient':
      return { unit: '%', digits: 1, signed: true };
  }
}

const ChartPlot = memo(function ChartPlot({
  series,
  from,
  to,
  bands,
}: {
  series: Series;
  from: number;
  to: number;
  bands: { name: string; from: number; to: number; selected: boolean }[];
}) {
  const [lo, hi] = series.scale;
  const x = (p: number) => ((p - from) / (to - from)) * WIDTH;
  const y = (v: number) => HEIGHT - ((v - lo) / (hi - lo || 1)) * HEIGHT;
  const d = (pcts: number[], values: number[] | null) => {
    if (!values) return '';
    const pts = chartPath(pcts, values, from, to, BUCKETS);
    return pts.map(([px, py], i) => `${i ? 'L' : 'M'}${x(px).toFixed(1)},${y(py).toFixed(2)}`).join('');
  };
  const targetPath = d(series.targetPcts, series.target);
  const comparePath = d(series.comparePcts, series.compare);
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full" style={LAYER} aria-hidden>
      {bands.map((b) => (
        <rect
          key={b.name}
          x={x(b.from)}
          width={Math.max(0, x(b.to) - x(b.from))}
          y={0}
          height={HEIGHT}
          fill={b.selected ? 'rgba(250, 204, 21, 0.12)' : 'rgba(148, 163, 184, 0.07)'}
        />
      ))}
      {lo < 0 && hi > 0 && <line x1={0} x2={WIDTH} y1={y(0)} y2={y(0)} stroke="rgba(148,163,184,0.35)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
      {targetPath && <path d={targetPath} fill="none" stroke={BASE_LAP_COLOR} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
      {comparePath && <path d={comparePath} fill="none" stroke={COMPARE_LAP_COLOR} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
});

export default function Track3DCharts({
  target,
  compare,
  selected,
  onSelected,
  cursor,
  zoom,
  onClearZoom,
  areas,
  selectedCorner,
  onSeek,
  timeSync,
}: {
  target: ChartLap | null;
  compare: ChartLap | null;
  selected: ChartChannel[];
  onSelected(next: ChartChannel[]): void;
  // The cars' lap positions (each lap's own, unwrapped), null where a car isn't drawn
  cursor: { reference: number | null; compare: number | null };
  zoom: { from: number; to: number; name: string; wraps: boolean } | null;
  onClearZoom(): void;
  areas: { name: string; start: number; end: number }[];
  selectedCorner: string | null;
  // A lap position to move both cars to
  onSeek(pct: number): void;
  timeSync: boolean;
}) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const units = useUnits();
  const t = dictionary.track3d;
  const tc = t.analysis.charts;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<ChartChannel>>(new Set());
  const name = (id: ChartChannel) => (id === 'gradient' ? tc.gradient : t.walls.modes[id]);

  const targetChannels = target?.channels ?? null;
  const compareChannels = compare?.channels ?? null;
  const availability = useMemo(
    () => Object.fromEntries(CHART_CHANNELS.map((id) => [id, chartAvailability(id, targetChannels, compareChannels)])) as Record<ChartChannel, ReturnType<typeof chartAvailability>>,
    [targetChannels, compareChannels]
  );

  // Every chart's values and scale, worked out once per lap and units
  const series = useMemo(() => {
    const out = new Map<ChartChannel, Series>();
    for (const id of CHART_CHANNELS) {
      const reason = availability[id];
      const tv = id === 'delta' ? null : displayValues(id, target, units);
      const cv = displayValues(id, compare, units);
      const { unit, digits, signed } = chartUnit(id, units);
      out.set(id, {
        id,
        target: tv,
        compare: cv,
        targetPcts: target?.channels.pcts ?? [],
        comparePcts: compare?.channels.pcts ?? [],
        scale: chartScale(id, [tv, cv]), unit, digits, signed, reason: reason ? t.walls.unavailable[reason] : null });
    }
    return out;
  }, [availability, target, compare, units, t]);

  const from = zoom?.from ?? 0;
  const to = zoom?.to ?? 1;
  const bands = useMemo(
    () =>
      areas.flatMap((a) => {
        const end = a.end < a.start ? a.end + 1 : a.end;
        return [0, -1, 1]
          .map((shift) => ({ name: `${a.name}:${shift}`, from: a.start + shift, to: end + shift, selected: a.name === selectedCorner }))
          .filter((b) => b.to > from && b.from < to);
      }),
    [areas, selectedCorner, from, to]
  );

  const number = (v: number, digits: number, signed: boolean) => {
    if (!Number.isFinite(v)) return '—';
    const r = Number(v.toFixed(digits));
    const sign = signed && r > 0 ? '+' : r < 0 ? '−' : '';
    return `${sign}${Math.abs(r).toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  };
  const position = (pct: number | null) => (pct === null || !Number.isFinite(pct) ? null : ((pct - from) / (to - from)) * 100);
  const refX = position(cursor.reference);
  const compareX = timeSync ? position(cursor.compare) : null;

  // Pointer and keys: a lap position from where on the chart, sent to the playback
  const seekAt = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    onSeek(from + share * (to - from));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const step = (to - from) / 200;
    onSeek(Math.min(to, Math.max(from, (cursor.reference ?? from) + (e.key === 'ArrowRight' ? step : -step))));
  };

  const toggle = (id: ChartChannel) => onSelected(selected.includes(id) ? selected.filter((x) => x !== id) : CHART_CHANNELS.filter((x) => x === id || selected.includes(x)));
  const shown = selected.filter((id) => !availability[id]);
  const deltaHere = targetChannels && compareChannels && cursor.reference !== null ? deltaAtPct(targetChannels, compareChannels, cursor.reference) : NaN;

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card px-3 py-2" data-track="track3d-charts">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h4 className="text-xs font-semibold text-foreground">{tc.title}</h4>
        {zoom && (
          <span className="flex items-center gap-1 rounded-md bg-amber-400/15 px-2 py-0.5 text-[11px] text-amber-200">
            {fmt(tc.zoomed, { name: zoom.name })}
            <button type="button" onClick={onClearZoom} className="hover:text-white" aria-label={tc.wholeLap} title={tc.wholeLap}>
              <X className="h-3 w-3" />
            </button>
          </span>
        )}
        <button
          type="button"
          onClick={() => setPickerOpen((v) => !v)}
          aria-expanded={pickerOpen}
          className="ml-auto flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
        >
          <ListChecks className="h-3.5 w-3.5" />
          {tc.choose}
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground">{tc.note}</p>
      {zoom?.wraps && <p className="text-[11px] text-amber-200/90">{tc.wraps}</p>}
      {pickerOpen && (
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border border-border bg-background/50 p-2 sm:grid-cols-4">
          {CHART_CHANNELS.map((id) => {
            const reason = series.get(id)?.reason ?? null;
            return (
              <label key={id} className={`flex items-center gap-1.5 text-xs ${reason ? 'text-muted-foreground/60' : 'text-muted-foreground'}`} title={reason ?? undefined}>
                <input type="checkbox" disabled={!!reason} checked={!reason && selected.includes(id)} onChange={() => toggle(id)} className="accent-primary" />
                {reason ? fmt(t.walls.notAvailable, { mode: name(id) }) : name(id)}
              </label>
            );
          })}
        </div>
      )}
      {shown.length === 0 && <p className="text-xs text-muted-foreground">{tc.none}</p>}

      <div className="space-y-1">
        {shown.map((id) => {
          const s = series.get(id)!;
          const big = expanded.has(id);
          const tValue = s.target && target && cursor.reference !== null ? valueAtPct(target.channels.pcts, s.target, cursor.reference) : NaN;
          const cPct = timeSync ? cursor.compare : cursor.reference;
          const cValue = id === 'delta' ? deltaHere : s.compare && compare && cPct !== null ? valueAtPct(compare.channels.pcts, s.compare, cPct) : NaN;
          return (
            <div key={id}>
              <div className="flex items-center gap-2 text-[11px]">
                <span className="font-semibold text-foreground">{name(id)}</span>
                {s.unit && <span className="text-muted-foreground">{s.unit}</span>}
                {id !== 'delta' && (
                  <span className="tele-num" style={{ color: BASE_LAP_COLOR }}>
                    {number(tValue, s.digits, s.signed)}
                  </span>
                )}
                <span className="tele-num" style={{ color: COMPARE_LAP_COLOR }} title={id === 'delta' ? tc.deltaNote : undefined}>
                  {number(cValue, s.digits, s.signed)}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setExpanded((prev) => {
                      const next = new Set(prev);
                      if (next.has(id)) next.delete(id);
                      else next.add(id);
                      return next;
                    })
                  }
                  className="ml-auto text-muted-foreground hover:text-foreground"
                  aria-label={fmt(big ? tc.collapse : tc.expand, { chart: name(id) })}
                  title={fmt(big ? tc.collapse : tc.expand, { chart: name(id) })}
                >
                  {big ? <ChevronsDownUp className="h-3.5 w-3.5" /> : <ChevronsUpDown className="h-3.5 w-3.5" />}
                </button>
              </div>
              <div
                role="slider"
                tabIndex={0}
                aria-label={name(id)}
                aria-valuemin={Math.round(from * 1000) / 10}
                aria-valuemax={Math.round(to * 1000) / 10}
                aria-valuenow={cursor.reference === null ? undefined : Math.round(cursor.reference * 1000) / 10}
                className={`relative cursor-crosshair touch-none overflow-hidden rounded border border-border/60 bg-background/40 ${big ? 'h-48' : 'h-16'}`}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  seekAt(e);
                }}
                onPointerMove={(e) => {
                  if (e.buttons & 1) seekAt(e);
                }}
                onKeyDown={onKey}
              >
                <ChartPlot series={s} from={from} to={to} bands={bands} />
                {compareX !== null && compareX >= 0 && compareX <= 100 && (
                  <div className="pointer-events-none absolute inset-0 border-l border-dashed" style={{ ...cursorStyle(compareX), borderColor: COMPARE_LAP_COLOR }} />
                )}
                {refX !== null && refX >= 0 && refX <= 100 && <div className="pointer-events-none absolute inset-0 border-l border-white/80" style={cursorStyle(refX)} />}
              </div>
            </div>
          );
        })}
      </div>
      {shown.includes('delta') && <p className="text-[11px] text-muted-foreground">{tc.deltaNote}</p>}
      {timeSync && compareX !== null && <p className="text-[11px] text-muted-foreground">{tc.compareCursor}</p>}
    </div>
  );
}
