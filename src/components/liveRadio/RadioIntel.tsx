'use client';

import type { LiveRadioText } from '@/lib/i18n/dictionaries/liveRadioText';
import type { RadioSnapshot } from '@/lib/liveRadio/snapshot';
import { clock } from '@/lib/liveRadio/radioClient';

// The Live Radio tab's Session Intelligence panel: the driver's live session as the engineer sees it (the same
// snapshot its tools answer from). Values the simulator didn't send show as a dash; worked-out ones are marked est.
const lapTime = (s: number | null) => (s === null ? null : s >= 60 ? `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, '0')}` : s.toFixed(3));

export default function RadioIntel({ text, snapshot, driverName }: { text: LiveRadioText; snapshot: RadioSnapshot | null; driverName: string | null }) {
  const t = text.intel;
  const dash = t.unavailable;
  if (!snapshot?.live) {
    return (
      <section className="rounded-xl border border-border bg-card p-4">
        <h3 className="text-sm font-bold uppercase tracking-widest text-foreground">{t.title}</h3>
        <p className="mt-3 text-sm text-muted-foreground">{t.noSession}</p>
      </section>
    );
  }
  const s = snapshot;
  const gap = (n: RadioSnapshot['ahead']) => {
    if (!n || n.gapSeconds === null) return dash;
    const value = Math.abs(n.gapSeconds).toFixed(1);
    return n.gapFrom === 'bestLaps' ? t.gapBestLaps.replace('{gap}', value) : `${value} s`;
  };
  const rows: [string, string, boolean?][] = [
    [t.driver, driverName ?? dash],
    [t.car, s.car ?? dash],
    [t.circuit, s.track ?? dash],
    [t.session, [s.sessionType, s.sessionName].filter(Boolean).join(' · ') || dash],
    [
      t.position,
      s.position === null
        ? dash
        : `P${s.position}${s.classPosition !== null && s.classCars ? ` · ${t.classPosition.replace('{pos}', String(s.classPosition)).replace('{cars}', String(s.classCars))}` : ''}`,
    ],
    [t.lap, s.lap === null ? dash : s.lapsTotal ? t.lapOf.replace('{lap}', String(s.lap)).replace('{total}', String(s.lapsTotal)) : String(s.lap)],
    [t.timeLeft, s.timeRemainingSeconds === null ? dash : clock(s.timeRemainingSeconds)],
    [t.lastLap, lapTime(s.lastLap) ?? dash],
    [t.bestLap, lapTime(s.bestLap) ?? dash],
    [t.gapAhead, gap(s.ahead)],
    [t.gapBehind, gap(s.behind)],
    [t.fuel, s.fuel ? `${s.fuel.level.toFixed(1)} ${s.fuel.unit}` : dash],
    [t.fuelLaps, s.fuel?.lapsOfFuel != null ? `${s.fuel.lapsOfFuel.toFixed(1)} (${t.estimated})` : dash, s.fuel?.lapsOfFuel != null],
    [t.trackTemp, s.weather?.trackTemp ? `${Math.round(s.weather.trackTemp.value)} ${s.weather.trackTemp.unit}` : dash],
    [t.flag, s.flag ? s.flag.flag : dash],
    [t.pitLimiter, s.pitLimiter === null ? dash : s.pitLimiter ? t.on : t.off],
    [t.corner, s.corner ?? dash],
  ];
  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold uppercase tracking-widest text-foreground">{t.title}</h3>
        {s.stale && s.ageMs !== null && <span className="text-xs font-semibold text-amber-500">{t.stale.replace('{seconds}', String(Math.round(s.ageMs / 1000)))}</span>}
      </div>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([label, value, estimated]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className={`text-right font-mono tabular-nums ${estimated ? 'text-muted-foreground' : 'text-foreground'}`}>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
