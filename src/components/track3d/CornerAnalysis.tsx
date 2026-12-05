'use client';

import type { ReactNode } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { BASE_LAP_COLOR, COMPARE_LAP_COLOR } from '@/lib/lapCharts';
import { DISTANCE_UNIT, SPEED_UNIT, distanceFromMeters, speedFromMetersPerSecond } from '@/lib/units';
import { pctDistance, SLOPE_THRESHOLD, type CornerComparison, type CornerLapStats } from '@/lib/track3d/lapAnalysis3d';

// 3D Track Analysis's corner analysis (docs/track-3d-analysis.md, phase 5): pick one of Track Data's focus areas (never
// a copy of them) and both laps through it are measured as Lap Compare's charts measure them (areaStats and its lap
// events). Each event's place is a button: the cars move there and the map marks it.

type EventKey = 'brakePoint' | 'turnIn' | 'apex' | 'throttlePickup';
const EVENTS: EventKey[] = ['brakePoint', 'turnIn', 'apex', 'throttlePickup'];

export default function CornerAnalysis({
  areas,
  selected,
  onSelect,
  comparison,
  lapLengthM,
  placeLabel,
  onJump,
}: {
  areas: { name: string }[];
  selected: string | null;
  onSelect(name: string | null): void;
  comparison: CornerComparison | null;
  lapLengthM: number;
  placeLabel(pct: number): string;
  // Move the cars to a lap position and mark it on the map
  onJump(pct: number): void;
}) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const units = useUnits();
  const t = dictionary.track3d.analysis.corners;
  const legend = dictionary.track3d.legend;
  const num = (v: number | null | undefined, digits = 0, signed = false) => {
    if (v === null || v === undefined || !Number.isFinite(v)) return t.notMeasured;
    const r = Number(v.toFixed(digits));
    return `${signed && r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  };
  const speed = (v: number | undefined) => (v === undefined ? t.notMeasured : `${num(speedFromMetersPerSecond(v, units))} ${SPEED_UNIT[units]}`);
  const slope = (g: number | null | undefined) => {
    if (g === null || g === undefined || !Number.isFinite(g)) return t.notMeasured;
    const word = g >= SLOPE_THRESHOLD ? t.uphillBraking : g <= -SLOPE_THRESHOLD ? t.downhillBraking : t.levelBraking;
    return `${num(g, 1, true)}% · ${word}`;
  };
  // Where the Compare lap did something against where the Target lap did it
  const offset = (a: number | null, b: number | null) => {
    if (a === null || b === null || !(lapLengthM > 0)) return null;
    const d = distanceFromMeters(pctDistance(a, b, lapLengthM), units);
    const shown = Math.round(Math.abs(d));
    if (shown === 0) return t.same;
    return fmt(d > 0 ? t.later : t.earlier, { d: shown.toLocaleString(locale), unit: DISTANCE_UNIT[units] });
  };
  const place = (pct: number | null, color: string) =>
    pct === null ? (
      <span className="text-muted-foreground">{t.notMeasured}</span>
    ) : (
      <button type="button" onClick={() => onJump(pct)} className="tele-num underline decoration-dotted underline-offset-2 hover:opacity-80" style={{ color }} title={t.seekHint}>
        {placeLabel(pct)}
      </button>
    );

  const tStats = comparison?.target ?? null;
  const cStats = comparison?.compare ?? null;
  const row = (label: string, a: ReactNode, b: ReactNode, d?: ReactNode, note?: string) => (
    <tr key={label} className="border-t border-border/50" title={note}>
      <th scope="row" className="py-1 pr-3 text-left font-normal text-muted-foreground">
        {label}
      </th>
      <td className="tele-num py-1 pr-3">{a}</td>
      <td className="tele-num py-1 pr-3">{b}</td>
      <td className="tele-num py-1 text-muted-foreground">{d}</td>
    </tr>
  );
  const pick = (s: CornerLapStats | null, key: EventKey) => (s ? s[key] : null);
  const delta = comparison?.delta ?? null;

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card px-3 py-2" data-track="track3d-corners">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h4 className="text-xs font-semibold text-foreground">{t.title}</h4>
        <label className="flex items-center gap-1.5 text-xs">
          <span className="tele-label">{t.select}</span>
          <select
            value={selected ?? ''}
            onChange={(e) => onSelect(e.target.value || null)}
            className="rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground"
            data-track="track3d-corner"
          >
            <option value="">{t.none}</option>
            {areas.map((a) => (
              <option key={a.name} value={a.name}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        {selected && (
          <button type="button" onClick={() => onSelect(null)} className="rounded-md border border-border bg-card px-2 py-1 text-xs font-semibold text-muted-foreground hover:text-foreground">
            {t.clear}
          </button>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">{t.note}</p>
      {comparison && (
        <>
          {!tStats && <p className="text-[11px] text-amber-200/90">{fmt(t.notOnLap, { lap: legend.target })}</p>}
          {!cStats && <p className="text-[11px] text-amber-200/90">{fmt(t.notOnLap, { lap: legend.compare })}</p>}
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[11px]">
                <th />
                <th className="pr-3 text-left font-semibold" style={{ color: BASE_LAP_COLOR }}>
                  {legend.target}
                </th>
                <th className="pr-3 text-left font-semibold" style={{ color: COMPARE_LAP_COLOR }}>
                  {legend.compare}
                </th>
                <th className="text-left font-semibold text-muted-foreground" title={t.deltaNote}>
                  {t.delta}
                </th>
              </tr>
            </thead>
            <tbody>
              {row(
                t.time,
                tStats ? `${num(tStats.seconds, 3)} s` : t.notMeasured,
                cStats ? `${num(cStats.seconds, 3)} s` : t.notMeasured,
                delta === null ? null : <span className={delta > 0 ? 'text-red-300' : delta < 0 ? 'text-emerald-300' : ''}>{`${num(delta, 3, true)} s`}</span>,
                t.deltaNote
              )}
              {row(t.entry, speed(tStats?.entrySpeed), speed(cStats?.entrySpeed))}
              {row(t.minimum, speed(tStats?.minSpeed), speed(cStats?.minSpeed))}
              {row(t.exit, speed(tStats?.exitSpeed), speed(cStats?.exitSpeed))}
              {row(t.maxBrake, tStats ? `${num(tStats.maxBrake * 100)}%` : t.notMeasured, cStats ? `${num(cStats.maxBrake * 100)}%` : t.notMeasured)}
              {EVENTS.map((key) =>
                row(t[key], place(pick(tStats, key), BASE_LAP_COLOR), place(pick(cStats, key), COMPARE_LAP_COLOR), offset(pick(tStats, key), pick(cStats, key)))
              )}
              {row(t.brakeGradient, slope(tStats?.brakeGradient), slope(cStats?.brakeGradient))}
            </tbody>
          </table>
          <p className="text-[11px] text-muted-foreground">{t.seekHint}</p>
        </>
      )}
      <p className="text-[11px] text-muted-foreground">{t.unavailable}</p>
    </div>
  );
}
