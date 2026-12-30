'use client';

import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import type { RaceDriverInfo, RaceSummary } from '@/lib/raceDirector/types';
import { card, useRaceWords } from './raceWords';

const HEIGHT = 300;
const M = { top: 10, right: 44, bottom: 26, left: 34 };

type Props = { summary: RaceSummary; drivers: RaceDriverInfo[]; me: number | null; driver: number | null; colors: Map<number, string>; time: number; onTime: (t: number) => void; onDriver: (car: number) => void };

// Every car's running position at the end of each lap: the driver's and the picked one's stand out
export default function ProgressChart({ summary, drivers, me, driver, colors, time, onTime, onDriver }: Props) {
  const { t, number } = useLanguage();
  const words = t.raceDirector.chart;
  const { carName } = useRaceWords(drivers);
  const classes = new Set(drivers.map((d) => d.classId)).size;
  const [byClass, setByClass] = useState(classes > 1);
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  const { lap, t: times } = summary.progress;
  const myClass = drivers.find((d) => d.carIdx === (driver ?? me))?.classId;
  const cars = summary.progress.cars.filter((c) => !byClass || myClass === undefined || drivers.find((d) => d.carIdx === c.car)?.classId === myClass);
  const values = (c: (typeof cars)[number]) => (byClass ? c.inClass : c.overall);
  const most = Math.max(2, ...cars.flatMap((c) => values(c).map((v) => v ?? 1)));
  const n = lap.length;
  const w = Math.max(0, width - M.left - M.right);
  const h = HEIGHT - M.top - M.bottom;
  const x = (i: number) => M.left + (n > 1 ? (i / (n - 1)) * w : 0);
  const y = (p: number) => M.top + ((p - 1) / (most - 1)) * h;
  // The chosen time, between the laps' ends
  const after = times.findIndex((s) => s > time);
  const now = after === 0 ? 0 : after < 0 ? n - 1 : after - 1 + (time - times[after - 1]) / (times[after] - times[after - 1]);
  const rowStep = Math.max(1, Math.ceil(most / 12));
  const lapStep = Math.max(1, Math.ceil(n / Math.max(1, w / 40)));
  const bold = (car: number) => car === me || car === driver || car === hover;
  const path = (list: (number | null)[]) => {
    let d = '';
    let pen = false;
    list.forEach((p, i) => {
      if (p == null) pen = false;
      else {
        d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(p).toFixed(1)}`;
        pen = true;
      }
    });
    return d;
  };

  return (
    <section className={card} aria-label={words.title}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{words.title}</h2>
        {classes > 1 && (
          <div className="flex overflow-hidden rounded-md border border-border text-xs">
            {([[false, words.overall], [true, words.inClass]] as const).map(([value, label]) => (
              <button key={label} type="button" aria-pressed={byClass === value} onClick={() => setByClass(value)} className={`px-2.5 py-1 font-semibold ${byClass === value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>{label}</button>
            ))}
          </div>
        )}
      </div>
      <div ref={box}>
        {n < 2 ? <p className="text-sm text-muted-foreground">{words.none}</p> : width > 0 && (
          <svg
            width={width} height={HEIGHT} role="img" aria-label={words.label} className="block cursor-pointer tabular-nums"
            onClick={(e) => {
              const i = Math.min(n - 1, Math.max(0, ((e.clientX - e.currentTarget.getBoundingClientRect().left - M.left) / w) * (n - 1)));
              const k = Math.min(n - 2, Math.floor(i));
              onTime(times[k] + (times[k + 1] - times[k]) * (i - k));
            }}
          >
            {Array.from({ length: most }, (_, i) => i + 1).filter((p) => (p - 1) % rowStep === 0).map((p) => (
              <g key={p}>
                <line x1={M.left} x2={M.left + w} y1={y(p)} y2={y(p)} stroke="var(--chart-grid)" />
                <text x={M.left - 6} y={y(p)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--muted-foreground)">P{p}</text>
              </g>
            ))}
            {lap.map((l, i) => i % lapStep === 0 && <text key={i} x={x(i)} y={HEIGHT - 8} textAnchor="middle" fontSize={11} fill="var(--muted-foreground)">{number(l)}</text>)}
            {[...cars].sort((a, b) => Number(bold(a.car)) - Number(bold(b.car))).map((c) => {
              const last = values(c).findLastIndex((v) => v != null);
              const on = bold(c.car);
              return (
                <g key={c.car} onPointerEnter={() => setHover(c.car)} onPointerLeave={() => setHover(null)} onClick={(e) => { e.stopPropagation(); onDriver(c.car); }}>
                  <title>{carName(c.car)}</title>
                  <path d={path(values(c))} fill="none" stroke="transparent" strokeWidth={9} />
                  <path d={path(values(c))} fill="none" stroke={on ? colors.get(c.car) : 'var(--chart-dot)'} strokeWidth={on ? 3 : 1.2} strokeOpacity={on ? 1 : 0.7} strokeLinejoin="round" />
                  {on && last >= 0 && <text x={x(last) + 6} y={y(values(c)[last]!)} dy="0.32em" fontSize={12} fontWeight={700} fill="var(--foreground)">#{drivers.find((d) => d.carIdx === c.car)?.carNumber ?? c.car}</text>}
                </g>
              );
            })}
            <line x1={x(now)} x2={x(now)} y1={M.top} y2={M.top + h} stroke="var(--foreground)" strokeWidth={1.5} pointerEvents="none" />
          </svg>
        )}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{words.lapAxis} · {hover != null ? carName(hover) : words.hint}</p>
    </section>
  );
}
