'use client';

import { useEffect, useId, useState } from 'react';

import DashboardCarView from '@/components/DashboardCarView';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import type { CollectorLapSummary, TireReading } from '@/lib/collectorLaps';
import {
  CORNERS,
  fuelInUnits,
  fuelSummary,
  tempInUnits,
  type Corner,
  type CornerTemps,
  type FuelStats,
  type LapFuelTires,
} from '@/lib/stintFuelTires';

type StintLap = LapFuelTires & { id: number; lapNumber: number };

// The most laps the route reads for one stint (MAX_LAPS in /api/collector/laps/stint): the last ones
const MAX_LAPS = 100;

// A clean lap for the fuel figures: no pit road (in or out), no off-track, no incidents
const isClean = (lap: CollectorLapSummary) => !lap.pitRoad && !lap.pitOut && !lap.offTrack && lap.incidents === 0;

// Session Debrief's Fuel & Tires for one stint (laps in the order driven): what the fuel did lap by lap, and the tires
// at the end of the run. The tires are the collector's pit stall reading (temperatures and tread remaining) of the last
// lap that has one, else the last lap's own temperatures, without tread. Everything is in the Preferred Units.
export default function StintFuelTires({ laps }: { laps: CollectorLapSummary[] }) {
  const { t: dictionary } = useLanguage();
  const t = dictionary.recordedLaps.fuelTires;
  const metric = useUnits() === 'metric';
  const [data, setData] = useState<StintLap[] | null>(null);
  const [failed, setFailed] = useState(false);

  const ids = laps.slice(-MAX_LAPS).map((lap) => lap.id).join(',');
  useEffect(() => {
    let current = true;
    fetch(`/api/collector/laps/stint?ids=${ids}`)
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const body = await res.json();
        if (current) setData(body.laps);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [ids]);

  if (failed) return <p className="text-xs text-primary">{t.failed}</p>;
  if (!data) return <p className="text-xs text-muted-foreground">{t.loading}</p>;

  const byId = new Map(data.map((lap) => [lap.id, lap]));
  const ordered = laps.flatMap((lap) => {
    const read = byId.get(lap.id);
    return read ? [{ lap, read }] : [];
  });

  return (
    <div className="grid gap-4 rounded-lg border border-border bg-background/60 p-4 lg:grid-cols-2">
      <FuelSection laps={ordered} metric={metric} />
      <TiresSection laps={laps} read={ordered} metric={metric} />
    </div>
  );
}

type Row = { lap: CollectorLapSummary; read: StintLap };

function FuelSection({ laps: rows, metric }: { laps: Row[]; metric: boolean }) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.recordedLaps.fuelTires;
  const summary = fuelSummary(
    rows.map(({ lap, read }) => ({ lapNumber: lap.lapNumber, clean: isClean(lap), usedLiters: read.usedLiters, endLiters: read.endLiters }))
  );
  const unit = metric ? t.liters : t.gallons;
  const amount = (liters: number) => `${fuelInUnits(liters, metric).toFixed(2)} ${unit}`;
  const statRows = (label: string, stats: FuelStats | null) => (
    <div className="grid grid-cols-[minmax(0,11rem)_1fr_1fr] gap-x-4 gap-y-0.5 py-2 text-sm">
      <span className="font-semibold text-foreground">{label}</span>
      {stats ? (
        <>
          <span>
            <span className="font-semibold text-foreground">{t.total}:</span> {amount(stats.total)}
          </span>
          <span>
            <span className="font-semibold text-foreground">{t.average}:</span> {amount(stats.average)}
          </span>
          <span />
          <span>
            <span className="font-semibold text-foreground">{t.min}:</span> {amount(stats.min.liters)}{' '}
            <span className="text-muted-foreground">{fmt(t.lapRef, { lap: stats.min.lap })}</span>
          </span>
          <span>
            <span className="font-semibold text-foreground">{t.max}:</span> {amount(stats.max.liters)}{' '}
            <span className="text-muted-foreground">{fmt(t.lapRef, { lap: stats.max.lap })}</span>
          </span>
        </>
      ) : (
        <span className="col-span-2 text-muted-foreground">—</span>
      )}
    </div>
  );

  return (
    <section className="min-w-0">
      <h4 className="mb-1 text-base font-semibold text-foreground">{t.fuel}</h4>
      {summary.all === null ? (
        <p className="text-sm text-muted-foreground">{t.noFuel}</p>
      ) : (
        <>
          <div className="divide-y divide-border text-muted-foreground">
            {statRows(t.consumed, summary.all)}
            {statRows(t.consumedClean, summary.clean)}
            <div className="grid grid-cols-[minmax(0,11rem)_1fr] gap-x-4 py-2 text-sm">
              <span className="font-semibold text-foreground">{t.remaining}</span>
              <span className="text-foreground">{summary.remainingLiters === null ? '—' : amount(summary.remainingLiters)}</span>
            </div>
          </div>
          <FuelChart
            laps={rows.map(({ lap, read }) => ({
              lap: lap.lapNumber,
              level: read.endLiters === null ? null : fuelInUnits(read.endLiters, metric),
              used: read.usedLiters === null ? null : fuelInUnits(read.usedLiters, metric),
            }))}
            unit={unit}
          />
        </>
      )}
    </section>
  );
}

function FuelChart({ laps: points, unit }: { laps: { lap: number; level: number | null; used: number | null }[]; unit: string }) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.recordedLaps.fuelTires;
  const gradient = useId().replace(/:/g, '');
  const [hover, setHover] = useState<number | null>(null);
  const W = 600;
  const H = 230;
  const pad = { left: 52, right: 52, top: 14, bottom: 30 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const levelTicks = niceTicks(Math.max(0, ...points.map((p) => p.level ?? 0)));
  const usedTicks = niceTicks(Math.max(0, ...points.map((p) => p.used ?? 0)));
  const levelMax = levelTicks.at(-1)!;
  const usedMax = usedTicks.at(-1)!;
  const slot = plotW / Math.max(1, points.length);
  const x = (i: number) => pad.left + slot * (i + 0.5);
  const yLevel = (v: number) => pad.top + plotH - (v / levelMax) * plotH;
  const yUsed = (v: number) => pad.top + plotH - (v / usedMax) * plotH;
  const barW = Math.min(26, slot * 0.55);
  const levelPoints = points.flatMap((p, i) => (p.level === null ? [] : [[x(i), yLevel(p.level)] as const]));
  const line = levelPoints.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
  const area =
    levelPoints.length > 1
      ? `${line} L${levelPoints.at(-1)![0].toFixed(1)},${pad.top + plotH} L${levelPoints[0][0].toFixed(1)},${pad.top + plotH} Z`
      : '';
  // Lap labels thin out when there are many laps
  const labelEvery = Math.ceil(points.length / 14);
  const shown = hover === null ? null : points[hover];

  return (
    <figure className="mt-3">
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="flex items-center gap-1.5 text-sky-400">
          <span className="inline-block h-0.5 w-4 rounded bg-sky-400" />
          {t.fuelLevel} ({unit})
        </span>
        <span className="flex items-center gap-1.5 text-emerald-400">
          <span className="inline-block h-2.5 w-2.5 rounded-sm bg-emerald-500/80" />
          {t.fuelUsed} ({unit})
        </span>
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full text-muted-foreground" role="img" aria-label={t.fuel} onMouseLeave={() => setHover(null)}>
          <defs>
            <linearGradient id={`${gradient}-area`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.35" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${gradient}-bar`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#34d399" stopOpacity="0.95" />
              <stop offset="100%" stopColor="#059669" stopOpacity="0.55" />
            </linearGradient>
          </defs>
          {levelTicks.map((tick) => (
            <g key={`l${tick}`}>
              <line x1={pad.left} x2={W - pad.right} y1={yLevel(tick)} y2={yLevel(tick)} stroke="currentColor" strokeOpacity={tick === 0 ? 0.4 : 0.12} />
              <text x={pad.left - 8} y={yLevel(tick) + 4} textAnchor="end" fontSize="11" fill="#38bdf8">
                {formatTick(tick)}
              </text>
            </g>
          ))}
          {usedTicks.map((tick) => (
            <text key={`u${tick}`} x={W - pad.right + 8} y={yUsed(tick) + 4} fontSize="11" fill="#34d399">
              {formatTick(tick)}
            </text>
          ))}
          {hover !== null && <rect x={x(hover) - slot / 2} y={pad.top} width={slot} height={plotH} fill="currentColor" fillOpacity={0.08} rx={4} />}
          {points.map((p, i) =>
            p.used === null ? null : (
              <rect
                key={`b${i}`}
                x={x(i) - barW / 2}
                y={yUsed(p.used)}
                width={barW}
                height={Math.max(0, pad.top + plotH - yUsed(p.used))}
                rx={3}
                fill={`url(#${gradient}-bar)`}
              />
            )
          )}
          {area && <path d={area} fill={`url(#${gradient}-area)`} />}
          {line && <path d={line} fill="none" stroke="#38bdf8" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />}
          {points.map((p, i) =>
            p.level === null ? null : (
              <circle key={`c${i}`} cx={x(i)} cy={yLevel(p.level)} r={hover === i ? 5 : 3.5} fill="#0ea5e9" stroke="white" strokeWidth={1.5} />
            )
          )}
          {points.map((p, i) =>
            i % labelEvery === 0 || i === points.length - 1 ? (
              <text key={`x${i}`} x={x(i)} y={H - 10} textAnchor="middle" fontSize="11" fill="currentColor">
                {p.lap}
              </text>
            ) : null
          )}
          {/* Hover areas, one per lap */}
          {points.map((_, i) => (
            <rect key={`h${i}`} x={x(i) - slot / 2} y={pad.top} width={slot} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
          ))}
        </svg>
        {shown && hover !== null && (
          <div
            className="pointer-events-none absolute top-1 -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground shadow-lg"
            style={{ left: `${(x(hover) / W) * 100}%` }}
          >
            <div className="font-semibold">{fmt(t.lapN, { lap: shown.lap })}</div>
            <div className="text-sky-400">
              {t.fuelLevel}: {shown.level === null ? '—' : `${shown.level.toFixed(2)} ${unit}`}
            </div>
            <div className="text-emerald-400">
              {t.fuelUsed}: {shown.used === null ? '—' : `${shown.used.toFixed(2)} ${unit}`}
            </div>
          </div>
        )}
      </div>
      <figcaption className="mt-0.5 text-center text-xs text-muted-foreground">{t.lap}</figcaption>
    </figure>
  );
}

function TiresSection({
  laps: stint,
  read,
  metric,
}: {
  laps: CollectorLapSummary[];
  read: Row[];
  metric: boolean;
}) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.recordedLaps.fuelTires;
  // The pit stall reading at the end of the run, else the last lap's own temperatures
  const pit = stint.findLast((lap) => lap.tires !== null);
  const fallback = read.findLast(({ read: r }) => r.endTempsC !== null);
  const reading: { temps: CornerTemps; wear: Record<Corner, number[]> | null; lap: number; caption: string } | null = pit
    ? {
        temps: tempsOf(pit.tires!),
        wear: wearOf(pit.tires!),
        lap: pit.lapNumber,
        caption: fmt(t.afterPit, { lap: pit.lapNumber }),
      }
    : fallback
      ? { temps: fallback.read.endTempsC!, wear: null, lap: fallback.lap.lapNumber, caption: fmt(t.endOfLap, { lap: fallback.lap.lapNumber }) }
      : null;

  return (
    <section className="min-w-0">
      <h4 className="mb-1 text-base font-semibold text-foreground">
        {t.tires} {reading && <span className="text-xs font-normal text-muted-foreground">({reading.caption})</span>}
      </h4>
      {!reading ? (
        <p className="text-sm text-muted-foreground">{t.noTires}</p>
      ) : (
        <TireLayout temps={reading.temps} wear={reading.wear} metric={metric} />
      )}
      {reading && !reading.wear && <p className="mt-2 text-xs text-muted-foreground">{t.noTread}</p>}
    </section>
  );
}

function TireLayout({ temps, wear, metric }: { temps: CornerTemps; wear: Record<Corner, number[]> | null; metric: boolean }) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.recordedLaps.fuelTires;
  const all = CORNERS.flatMap((corner) => temps[corner]);
  const range = { min: Math.min(...all), max: Math.max(...all) };
  const unit = metric ? '°C' : '°F';
  const tire = (corner: Corner, left: boolean) => (
    <TireCard
      temps={temps[corner].map((c) => tempInUnits(c, metric))}
      colors={temps[corner].map((c) => heatColor(c, range))}
      wear={wear?.[corner] ?? null}
      // iRacing's L, M, R run left to right across the car: a left tire's L is its outside, a right tire's its inside
      labels={left ? [t.outside, t.middle, t.inside] : [t.inside, t.middle, t.outside]}
    />
  );
  // The axle's name level with its tires, and the rows' names level with the numbers under them (TireCard's 150 px)
  const rowNames = (label: string) => (
    <div className="flex flex-col items-end text-xs text-muted-foreground">
      <div className="flex h-[150px] items-center">
        <span className="text-sm font-semibold text-foreground">{label}</span>
      </div>
      <span className="whitespace-nowrap leading-5">{fmt(t.temperature, { unit })}</span>
      <span className="whitespace-nowrap leading-5">{t.tread}</span>
    </div>
  );
  return (
    <div className="space-y-3">
      {/* Names, left tires, the car, right tires. The car is the Balance tab's (DashboardCarView, without its wheels),
          scaled so its axles are level with the tires' centers: TireCard's tread is TREAD_CENTER_PX from its top and the
          rows are ROW_PX apart */}
      <div className="overflow-x-auto">
        <div className="mx-auto grid w-max grid-cols-[auto_auto_auto_auto] gap-x-1 gap-y-3">
          <span />
          <span className="text-center text-sm font-semibold text-foreground">{t.left}</span>
          <span />
          <span className="text-center text-sm font-semibold text-foreground">{t.right}</span>
          {rowNames(t.front)}
          <div className="flex justify-center">{tire('lf', true)}</div>
          <div className="relative row-span-2" style={{ width: CAR_WIDTH_PX }}>
            <DashboardCarView
              title={t.tires}
              showWheels={false}
              className="absolute left-0"
              // The car's front axle (y 109 of 440) at the front tires' center, its rear (y 350) at the rear tires'
              style={{ top: TREAD_CENTER_PX - CAR_FRONT_AXLE * CAR_SCALE, width: CAR_WIDTH_PX, height: 440 * CAR_SCALE }}
            />
          </div>
          <div className="flex justify-center">{tire('rf', false)}</div>
          {rowNames(t.rear)}
          <div className="flex justify-center">{tire('lr', true)}</div>
          <div className="flex justify-center">{tire('rr', false)}</div>
        </div>
      </div>
      <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
        <span>{t.cooler}</span>
        <span className="h-2 w-28 rounded-full" style={{ background: `linear-gradient(to right, ${HEAT.join(', ')})` }} />
        <span>{t.hotter}</span>
      </div>
    </div>
  );
}

// One tire from above: three tread bands, each colored by its temperature (cooler to hotter across the stint's twelve
// readings, not against any operating range) and filled to its tread remaining, with the numbers under it
function TireCard({ temps, colors, wear, labels }: { temps: number[]; colors: string[]; wear: number[] | null; labels: string[] }) {
  const clip = useId().replace(/:/g, '');
  const W = 96;
  const H = 128;
  const inset = 7;
  const bandW = (W - inset * 2) / 3;
  const bandTop = 10;
  const bandH = H - bandTop * 2;
  return (
    <div className="flex flex-col items-center">
      <div className="mb-0.5 grid h-4 w-24 grid-cols-3 text-center text-[11px] font-semibold leading-4 text-muted-foreground">
        {labels.map((label, i) => (
          <span key={i}>{label}</span>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-32 w-24" aria-hidden="true">
        <defs>
          <clipPath id={clip}>
            <rect x={inset} y={bandTop} width={W - inset * 2} height={bandH} rx={10} />
          </clipPath>
          <linearGradient id={`${clip}-shine`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="white" stopOpacity="0.18" />
            <stop offset="45%" stopColor="white" stopOpacity="0" />
            <stop offset="100%" stopColor="black" stopOpacity="0.25" />
          </linearGradient>
        </defs>
        {/* The tire's sidewall */}
        <rect x={1} y={1} width={W - 2} height={H - 2} rx={18} fill="#16181d" stroke="#3f4451" strokeWidth={2} />
        <g clipPath={`url(#${clip})`}>
          {temps.map((_, i) => {
            const x = inset + i * bandW;
            const left = wear?.[i] ?? 1;
            const filled = bandH * Math.max(0, Math.min(1, left));
            return (
              <g key={i}>
                {/* Worn away */}
                <rect x={x} y={bandTop} width={bandW} height={bandH} fill="#3b3f4a" />
                {/* Tread remaining, in its temperature's color */}
                <rect x={x} y={bandTop + bandH - filled} width={bandW} height={filled} fill={colors[i]} />
                {/* Grooves across the tread */}
                {Array.from({ length: 7 }, (_, k) => (
                  <line
                    key={k}
                    x1={x + 3}
                    x2={x + bandW - 3}
                    y1={bandTop + ((k + 1) * bandH) / 8}
                    y2={bandTop + ((k + 1) * bandH) / 8}
                    stroke="black"
                    strokeOpacity={0.12}
                    strokeWidth={1.5}
                  />
                ))}
              </g>
            );
          })}
          <rect x={inset} y={bandTop} width={W - inset * 2} height={bandH} fill={`url(#${clip}-shine)`} />
        </g>
        {/* The bands' edges */}
        {[1, 2].map((i) => (
          <line key={i} x1={inset + i * bandW} x2={inset + i * bandW} y1={bandTop} y2={bandTop + bandH} stroke="#16181d" strokeWidth={2} />
        ))}
      </svg>
      <div className="mt-1 grid w-24 grid-cols-3 text-center text-sm leading-5 tabular-nums text-foreground">
        {temps.map((temp, i) => (
          <span key={i}>{Math.round(temp)}</span>
        ))}
      </div>
      <div className="grid w-24 grid-cols-3 text-center text-sm leading-5 tabular-nums text-muted-foreground">
        {(wear ?? [null, null, null]).map((w, i) => (
          <span key={i}>{w === null ? '—' : Math.round(w * 100)}</span>
        ))}
      </div>
    </div>
  );
}

const tempsOf = (tires: TireReading): CornerTemps =>
  Object.fromEntries(CORNERS.map((corner) => [corner, tires[corner].tempC])) as CornerTemps;
const wearOf = (tires: TireReading): Record<Corner, number[]> =>
  Object.fromEntries(CORNERS.map((corner) => [corner, tires[corner].wear])) as Record<Corner, number[]>;

// The car between the tires (DashboardCarView, viewBox 200 x 440): its axles' y, and the scale that puts them level with
// the tires' centers. A TireCard is 190 px tall (16 + 2 + 128 + 4 + 2 x 20) with its tread's center 82 px from the top,
// and the axle rows are 12 px apart (gap-y-3)
const CAR_FRONT_AXLE = 109;
const CAR_REAR_AXLE = 350;
const TREAD_CENTER_PX = 82;
const ROW_PX = 190 + 12;
const CAR_SCALE = ROW_PX / (CAR_REAR_AXLE - CAR_FRONT_AXLE);
const CAR_WIDTH_PX = 200 * CAR_SCALE;

// Cooler to hotter
const HEAT = ['#2563eb', '#0d9488', '#16a34a', '#ca8a04', '#dc2626'];

function heatColor(value: number, range: { min: number; max: number }): string {
  const share = range.max > range.min ? (value - range.min) / (range.max - range.min) : 0.5;
  const pos = share * (HEAT.length - 1);
  const i = Math.min(HEAT.length - 2, Math.floor(pos));
  const f = pos - i;
  const mix = (a: string, b: string, k: number) => {
    const c = (hex: string, o: number) => Number.parseInt(hex.slice(o, o + 2), 16);
    const ch = (o: number) => Math.round(c(a, o) + (c(b, o) - c(a, o)) * k);
    return `rgb(${ch(1)}, ${ch(3)}, ${ch(5)})`;
  };
  return mix(HEAT[i], HEAT[i + 1], f);
}

// 0 and round steps up to at least max, about four of them
function niceTicks(max: number): number[] {
  if (!(max > 0)) return [0, 1];
  const target = max / 4;
  const power = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((candidate) => candidate >= target) ?? 10 * power;
  const count = Math.ceil(max / step - 1e-9);
  return Array.from({ length: count + 1 }, (_, i) => Number((i * step).toFixed(6)));
}

const formatTick = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(value < 1 ? 2 : 1));
