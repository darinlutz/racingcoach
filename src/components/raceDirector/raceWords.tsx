'use client';

// How AI Race Director's pages show an event: its color, icon, name, sentence and figures, all made from what was
// measured, in the user's language and units (docs/ai-race-director.md).

import { ArrowDown, ArrowUp, Flag, OctagonAlert, Pin, Swords, Timer, TriangleAlert, Wrench, type LucideIcon } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import type { ViewEvent } from '@/lib/raceDirector/edits';
import { categoryOf, type EventCategory, type EventType, type RaceDriverInfo } from '@/lib/raceDirector/types';
import { reportRateLimit } from '@/lib/rateLimitClient';
import { formatSpeed } from '@/lib/units';

export const CATEGORY_COLORS: Record<EventCategory, string> = {
  race: '#64748b', overtake: '#16a34a', battle: '#ea580c', incident: '#dc2626', pit: '#2563eb', lap: '#9333ea', caution: '#ca8a04',
};
const CATEGORY_ICONS: Record<EventCategory, LucideIcon> = { race: Flag, overtake: ArrowUp, battle: Swords, incident: OctagonAlert, pit: Wrench, lap: Timer, caution: TriangleAlert };

export const isCheckered = (type: EventType) => ['raceStart', 'finish', 'closeFinish', 'checkeredFlag'].includes(type);

// Places lost by the driver the race belongs to point down
const loses = (event: Pick<ViewEvent, 'type' | 'subtype' | 'car' | 'others'>, me: number | null) =>
  event.subtype === 'lost' || (me != null && ['overtake', 'multipleOvertakes'].includes(event.type) && event.car !== me && event.others.includes(me));

export function EventIcon({ event, me, size = 22 }: { event: Pick<ViewEvent, 'type' | 'subtype' | 'car' | 'others'>; me: number | null; size?: number }) {
  const category = categoryOf(event.type);
  const Icon = event.type === 'custom' ? Pin : loses(event, me) ? ArrowDown : CATEGORY_ICONS[category];
  const checkered = isCheckered(event.type);
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full text-white"
      style={{
        width: size, height: size, backgroundColor: checkered ? '#111' : CATEGORY_COLORS[category],
        ...(checkered ? { backgroundImage: 'conic-gradient(#fff 25%, #111 0 50%, #fff 0 75%, #111 0)', backgroundSize: '8px 8px', boxShadow: '0 0 0 1px #64748b' } : {}),
      }}
    >
      {!checkered && <Icon style={{ width: size * 0.6, height: size * 0.6 }} strokeWidth={2.5} />}
    </span>
  );
}

export function clock(seconds: number, tenths = false): string {
  const sign = seconds < -0.05 ? '-' : '';
  const s = Math.abs(tenths ? Math.round(seconds * 10) / 10 : Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = (s % 60).toFixed(tenths ? 1 : 0).padStart(tenths ? 4 : 2, '0');
  return h > 0 ? `${sign}${h}:${String(m).padStart(2, '0')}:${rest}` : `${sign}${m}:${rest}`;
}

const lapTime = (ms: number) => `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;
const SECONDS = new Set(['gapAfter', 'seconds', 'closestGap', 'averageGap', 'alongsideSeconds', 'aheadFor', 'pitRoadSeconds', 'stoppedSeconds', 'offSeconds', 'awaySeconds', 'gap', 'margin']);

export function useRaceWords(drivers: RaceDriverInfo[]) {
  const { t, fmt, number, locale } = useLanguage();
  const units = useUnits();
  const text = t.raceDirector;
  const byCar = new Map(drivers.map((d) => [d.carIdx, d]));
  const carName = (car: number | null) => {
    if (car == null) return text.none;
    const d = byCar.get(car);
    return d?.name || fmt(text.car, { number: d?.carNumber ?? car });
  };
  // At most three, so a big accident stays readable
  const others = (cars: number[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(cars.length > 3 ? [...cars.slice(0, 3).map(carName), `+${cars.length - 3}`] : cars.map(carName));
  return {
    text, fmt, number,
    carName,
    nameOf: (type: EventType) => text.types[type].name,
    story: (event: Pick<ViewEvent, 'type' | 'car' | 'others'>) => fmt(text.types[event.type].story, { car: carName(event.car), others: event.others.length > 0 ? others(event.others) : text.none }),
    share: (n: number) => `${number(Math.round(n * 100))}%`,
    // A measurement as its label and value; null for one there's nothing to say about
    figure: (key: string, value: number | string | boolean | null): { label: string; value: string } | null => {
      const label = text.details.data[key];
      if (!label || value === null || value === '') return null;
      if (typeof value === 'boolean') return { label, value: value ? text.details.yes : text.details.no };
      if (typeof value === 'string') return { label, value };
      if (key === 'lapMs') return { label, value: lapTime(value) };
      if (key === 'slowest' || key === 'before') return { label, value: formatSpeed(value, units, 0) };
      if (key === 'yawRate') return { label, value: `${number(value, { maximumFractionDigits: 1 })} rad/s` };
      if (key === 'places') return { label, value: `${value > 0 ? '+' : ''}${number(value)}` };
      if (SECONDS.has(key)) return { label, value: value >= 90 ? clock(value) : `${number(value, { maximumFractionDigits: key === 'margin' ? 3 : 2 })} s` };
      return { label, value: number(value) };
    },
  };
}

export async function send<T>(url: string, method = 'GET', body?: unknown): Promise<{ data: T | null; error: string | null; field: string | null }> {
  const response = await fetch(url, { method, cache: 'no-store', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }).catch(() => null);
  const json = await response?.json().catch(() => null);
  if (response?.ok) return { data: json as T, error: null, field: null };
  if (response) reportRateLimit(response, json);
  return { data: null, error: typeof json?.error === 'string' ? json.error : 'failed', field: json?.field ?? null };
}
export function useErrorText() {
  const errors = useLanguage().t.raceDirector.errors as Record<string, string>;
  // A rate limit or an unconfirmed address answers a sentence, already in the user's language
  return (code: string | null) => (code === null ? null : (errors[code] ?? (code.includes(' ') ? code : errors.failed)));
}

export const card = 'rounded-xl border border-border bg-card p-4';
export const field = 'w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm';
