'use client';

import { useEffect, useMemo, useState } from 'react';
import { circlePoints, pathBetween, planePoints, pointAt } from '@/components/LiveTrackMap';
import { useLanguage } from '@/components/LanguageProvider';
import { textOn } from '@/lib/driverColors';
import type { MapTrack } from '@/lib/liveMapTrack';
import type { ViewEvent } from '@/lib/raceDirector/edits';
import type { FieldCar } from '@/lib/raceDirector/store';
import { categoryOf, type RaceDriverInfo } from '@/lib/raceDirector/types';
import { card, CATEGORY_COLORS, clock, send, useRaceWords } from './raceWords';

type Props = { raceId: string; trackKey: string | null; events: ViewEvent[]; drivers: RaceDriverInfo[]; me: number | null; colors: Map<number, string>; time: number; zero: number; selected: string | null; onSelect: (id: string) => void };

// The track with the shown events where they happened, and every car where it was at the chosen time
export default function RaceMap({ raceId, trackKey, events, drivers, me, colors, time, zero, selected, onSelect }: Props) {
  const { t, fmt } = useLanguage();
  const words = t.raceDirector.map;
  const { nameOf, story, carName } = useRaceWords(drivers);
  const [track, setTrack] = useState<MapTrack | null | undefined>(undefined);
  const [cars, setCars] = useState<FieldCar[] | null>(null);

  useEffect(() => {
    let stale = false;
    void (trackKey ? send<{ track: MapTrack | null }>(`/api/live/outline?key=${encodeURIComponent(trackKey)}`) : Promise.resolve({ data: null })).then(({ data }) => {
      if (!stale) setTrack(data?.track ?? null);
    });
    return () => {
      stale = true;
    };
  }, [trackKey]);

  // A moment after the time stops moving
  useEffect(() => {
    let stale = false;
    const id = setTimeout(() => {
      void send<{ cars: FieldCar[] }>(`/api/race-director/races/${raceId}/field?t=${time.toFixed(1)}`).then(({ data }) => {
        if (!stale) setCars(data?.cars ?? []);
      });
    }, 200);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [raceId, time]);

  const exact = track?.outline && !track.approximate ? track.outline : null;
  const points = useMemo(() => (exact ? planePoints(exact).points : circlePoints()), [exact]);
  const box = useMemo(() => {
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => -p[1])];
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    const [w, h] = [Math.max(...xs) - x, Math.max(...ys) - y];
    return { x, y, w, h, u: Math.max(w, h) / 100 };
  }, [points]);
  const { u } = box;
  const pad = 6 * u;
  const spot = (pct: number) => {
    const [x, y] = pointAt(points, pct);
    return [x, -y] as const;
  };
  const line = spot(0);
  const marked = events.filter((e) => e.pct != null).sort((a, b) => Number(a.id === selected) - Number(b.id === selected) || a.importance - b.importance);
  const numbers = new Map(drivers.map((d) => [d.carIdx, d.carNumber]));

  return (
    <section className={card} aria-label={words.title}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{words.title}</h2>
        <p className="text-xs text-muted-foreground">{fmt(words.at, { time: clock(time - zero) })}</p>
      </div>
      <svg viewBox={`${box.x - pad} ${box.y - pad} ${box.w + 2 * pad} ${box.h + 2 * pad}`} className="max-h-[26rem] w-full" role="img" aria-label={words.label}>
        <path d={`${pathBetween(points, 0, 1)} Z`} fill="none" stroke="var(--chart-axis)" strokeWidth={2.6 * u} strokeLinejoin="round" />
        <path d={`${pathBetween(points, 0, 1)} Z`} fill="none" stroke="var(--card)" strokeWidth={1.4 * u} strokeLinejoin="round" />
        <circle cx={line[0]} cy={line[1]} r={1.5 * u} fill="var(--foreground)"><title>{words.startFinish}</title></circle>
        {marked.map((e) => {
          const [x, y] = spot(e.pct!);
          const on = e.id === selected;
          return (
            <circle
              key={e.id} cx={x} cy={y} r={(on ? 3 : 1.5) * u} fill={CATEGORY_COLORS[categoryOf(e.type)]} fillOpacity={on ? 1 : 0.65}
              stroke={on ? 'var(--foreground)' : 'none'} strokeWidth={0.6 * u} className="cursor-pointer" onClick={() => onSelect(e.id)}
            >
              <title>{`${clock(e.t - zero)} ${nameOf(e.type)}: ${story(e)}`}</title>
            </circle>
          );
        })}
        {(cars ?? []).map((c) => {
          const [x, y] = spot(c.pct);
          const color = colors.get(c.car) ?? '#888888';
          const r = (c.car === me ? 2.5 : 2) * u;
          return (
            <g key={c.car} opacity={c.pit ? 0.45 : 1} className="pointer-events-none">
              <circle cx={x} cy={y} r={r} fill={color} stroke={c.car === me ? '#fff' : 'var(--card)'} strokeWidth={0.4 * u}><title>{carName(c.car)}</title></circle>
              <text x={x} y={y} dy="0.35em" textAnchor="middle" fontSize={r * 1.05} fontWeight={700} fill={textOn(color)}>{numbers.get(c.car) ?? ''}</text>
            </g>
          );
        })}
      </svg>
      {track !== undefined && !exact && <p className="mt-2 text-xs text-muted-foreground">{words.noOutline}</p>}
      {cars?.length === 0 && <p className="mt-2 text-xs text-muted-foreground">{words.noCars}</p>}
    </section>
  );
}
