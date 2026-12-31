'use client';

import { Bookmark, ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import Button from '@/components/Button';
import { useLanguage } from '@/components/LanguageProvider';
import type { ViewEvent } from '@/lib/raceDirector/edits';
import { categoryOf, EVENT_CATEGORIES, type RaceDriverInfo, type RaceSummary } from '@/lib/raceDirector/types';
import type { EventFilters } from './eventFilters';
import { card, CATEGORY_COLORS, clock, EventIcon, field, isCheckered, useRaceWords } from './raceWords';

const LANE = 24;
const AXIS = 22;
const PAGE = 100;

type Props = {
  events: ViewEvent[]; // the ones the filters show
  summary: RaceSummary;
  drivers: RaceDriverInfo[];
  me: number | null;
  zero: number; // the session time shown as 0:00
  time: number;
  onTime: (t: number) => void;
  selected: string | null;
  onSelect: (id: string) => void;
  filters: EventFilters;
  onFilters: (filters: EventFilters) => void;
  onReset: () => void;
};

// The race's events in order: a strip of them over the race, a lane for each kind, with the time everything on the page
// is shown at, then the filters and the same events as a list
export default function EventTimeline({ events, summary, drivers, me, zero, time, onTime, selected, onSelect, filters, onFilters, onReset }: Props) {
  const { plural, fmt } = useLanguage();
  const { text, story, nameOf, share, carName } = useRaceWords(drivers);
  const words = text.timeline;
  const [zoom, setZoom] = useState(1);
  const [pages, setPages] = useState(1);
  const strip = useRef<HTMLDivElement>(null);
  const selectedRow = useRef<HTMLLIElement>(null);
  const length = Math.max(1, summary.to - summary.from);
  const at = (t: number) => `${(((t - summary.from) / length) * 100).toFixed(3)}%`;

  const index = events.findIndex((e) => e.id === selected);
  const next = index >= 0 ? events[index + 1] : events.find((e) => e.t > time);
  const previous = index >= 0 ? events[index - 1] : events.findLast((e) => e.t < time);
  const shownCount = Math.max(pages * PAGE, index + 1);

  // The strip follows the time when it's zoomed in, and the list the chosen event
  useEffect(() => {
    const box = strip.current;
    if (!box || zoom === 1) return;
    const x = ((time - summary.from) / length) * box.scrollWidth;
    if (x < box.scrollLeft + 20 || x > box.scrollLeft + box.clientWidth - 20) box.scrollLeft = x - box.clientWidth / 2;
  }, [time, zoom, summary.from, length]);
  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const laps = summary.progress.t;
  const lap = laps.length > 0 ? Math.min(laps.length - 1, Math.max(0, laps.findIndex((t) => t > time) === -1 ? laps.length - 1 : laps.findIndex((t) => t > time))) : 0;
  const ticks = useMemo(() => {
    const step = [30, 60, 120, 300, 600, 900, 1800, 3600, 7200].find((s) => length / s <= 10 * zoom) ?? 14400;
    const list: number[] = [];
    for (let t = Math.ceil((summary.from - zero) / step) * step; zero + t <= summary.to; t += step) list.push(t);
    return list;
  }, [length, zoom, summary.from, summary.to, zero]);

  const set = (change: Partial<EventFilters>) => {
    setPages(1);
    onFilters({ ...filters, ...change });
  };
  const chip = (on: boolean) => `inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${on ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground'}`;

  return (
    <section className={card} aria-label={words.title}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-semibold">{words.title}</h2>
        <Button variant="outline" size="icon" aria-label={words.previous} title={words.previous} disabled={!previous} onClick={() => previous && onSelect(previous.id)}><ChevronLeft /></Button>
        <Button variant="outline" size="icon" aria-label={words.next} title={words.next} disabled={!next} onClick={() => next && onSelect(next.id)}><ChevronRight /></Button>
        <Button variant="outline" size="icon" aria-label={words.zoomOut} title={words.zoomOut} disabled={zoom <= 1} onClick={() => setZoom(zoom / 2)}><ZoomOut /></Button>
        <Button variant="outline" size="icon" aria-label={words.zoomIn} title={words.zoomIn} disabled={zoom >= 32} onClick={() => setZoom(zoom * 2)}><ZoomIn /></Button>
      </div>

      <div className="flex">
        {/* Each lane's name */}
        <ul aria-hidden className="shrink-0 pr-2 text-right text-[11px] text-muted-foreground max-sm:hidden">
          {EVENT_CATEGORIES.map((c) => (
            <li key={c} style={{ height: LANE, lineHeight: `${LANE}px` }}>{text.categories[c]}</li>
          ))}
        </ul>
        <div ref={strip} className="min-w-0 flex-1 overflow-x-auto">
          <div
            role="img" aria-label={words.strip} className="relative cursor-pointer select-none"
            style={{ width: `${zoom * 100}%`, height: EVENT_CATEGORIES.length * LANE + AXIS }}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              onTime(summary.from + ((e.clientX - box.left) / box.width) * length);
            }}
          >
            {EVENT_CATEGORIES.map((c, i) => (
              <div key={c} className="absolute inset-x-0 border-b border-border/60" style={{ top: i * LANE, height: LANE }} />
            ))}
            {ticks.map((t) => (
              <div key={t} className="absolute bottom-0 border-l border-border pl-1 text-[10px] leading-5 text-muted-foreground tabular-nums" style={{ left: at(zero + t), height: AXIS }}>{clock(t)}</div>
            ))}
            {events.map((e) => {
              const color = isCheckered(e.type) ? '#64748b' : CATEGORY_COLORS[categoryOf(e.type)];
              const on = e.id === selected;
              return (
                <div
                  key={e.id} title={`${clock(e.t - zero)} ${nameOf(e.type)}: ${story(e)}`}
                  className="absolute rounded-sm hover:brightness-125"
                  style={{
                    left: at(e.type === 'battle' ? e.start : e.t), top: EVENT_CATEGORIES.indexOf(categoryOf(e.type)) * LANE + (on ? 2 : 5), height: LANE - (on ? 4 : 10),
                    width: e.type === 'battle' || e.type === 'fullCourseCaution' || e.type === 'pitStop' ? `max(5px, ${(((e.end - e.start) / length) * 100).toFixed(3)}%)` : 5,
                    backgroundColor: color, opacity: on ? 1 : 0.35 + (0.6 * e.importance) / 100, zIndex: on ? 2 : 1, outline: on ? '2px solid var(--foreground)' : undefined,
                    ...(isCheckered(e.type) ? { width: 8, backgroundImage: 'conic-gradient(#fff 25%, #111 0 50%, #fff 0 75%, #111 0)', backgroundSize: '6px 6px' } : {}),
                  }}
                  onClick={(click) => {
                    click.stopPropagation();
                    onSelect(e.id);
                  }}
                />
              );
            })}
            <div className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-foreground" style={{ left: at(time) }} />
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex min-w-48 flex-1 items-center gap-2">
          <span className="whitespace-nowrap">{words.time} <strong className="tabular-nums">{clock(time - zero)}</strong></span>
          <input type="range" className="w-full accent-[var(--primary)]" min={summary.from} max={summary.to} step={0.5} value={time} aria-valuetext={clock(time - zero)} onChange={(e) => onTime(Number(e.target.value))} />
        </label>
        {laps.length > 0 && (
          <label className="flex items-center gap-2">
            <span className="whitespace-nowrap">{words.goToLap}</span>
            <select className={`${field} w-24`} value={lap} onChange={(e) => onTime(Number(e.target.value) === 0 ? (summary.green ?? summary.from) : laps[Number(e.target.value) - 1])}>
              {laps.map((_, i) => <option key={i} value={i}>{summary.progress.lap[i]}</option>)}
            </select>
          </label>
        )}
      </div>

      <fieldset className="mt-4 border-t border-border pt-3">
        <legend className="sr-only">{words.filters}</legend>
        <div className="flex flex-wrap items-center gap-2">
          {me != null &&
            ([[true, words.mine], [false, words.everyone]] as const).map(([mine, label]) => (
              <button key={label} type="button" aria-pressed={filters.mine === mine} className={chip(filters.mine === mine)} onClick={() => set({ mine, driver: null })}>{label}</button>
            ))}
          <button type="button" aria-pressed={filters.bookmarked} className={chip(filters.bookmarked)} onClick={() => set({ bookmarked: !filters.bookmarked })}><Bookmark className="size-3" />{words.bookmarkedOnly}</button>
          <span className="mx-1 h-5 w-px bg-border" />
          {EVENT_CATEGORIES.map((c) => {
            const on = filters.kinds.includes(c);
            return (
              <button key={c} type="button" aria-pressed={on} className={chip(on)} onClick={() => set({ kinds: on ? filters.kinds.filter((k) => k !== c) : [...filters.kinds, c] })}>
                <EventIcon event={{ type: SAMPLE[c], subtype: null, car: null, others: [] }} me={null} size={16} />{text.categories[c]}
              </button>
            );
          })}
        </div>
        <div className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
          <label>
            {words.driver}
            <select className={`${field} mt-1`} value={filters.driver ?? ''} onChange={(e) => set({ driver: e.target.value === '' ? null : Number(e.target.value), mine: false })}>
              <option value="">{words.anyDriver}</option>
              {drivers.map((d) => <option key={d.carIdx} value={d.carIdx}>{d.carNumber ? `#${d.carNumber} ` : ''}{carName(d.carIdx)}</option>)}
            </select>
          </label>
          <label>
            {words.confidence} <strong>{share(filters.confidence)}</strong>
            <input type="range" className="mt-2 w-full accent-[var(--primary)]" min={0} max={0.95} step={0.05} value={filters.confidence} onChange={(e) => set({ confidence: Number(e.target.value) })} />
          </label>
          <label>
            {words.importance} <strong>{filters.importance}</strong>
            <input type="range" className="mt-2 w-full accent-[var(--primary)]" min={0} max={95} step={5} value={filters.importance} onChange={(e) => set({ importance: Number(e.target.value) })} />
          </label>
        </div>
      </fieldset>

      <div className="mt-4 mb-2 flex items-center justify-between text-xs text-muted-foreground">
        <span role="status">{plural(events.length, words.found)}</span>
        <button type="button" className="font-semibold text-primary hover:underline" onClick={() => { setPages(1); onReset(); }}>{words.reset}</button>
      </div>
      {events.length === 0 && <p className="text-sm text-muted-foreground">{words.noneShown}</p>}
      <ul className="max-h-[28rem] divide-y divide-border overflow-y-auto">
        {events.slice(0, shownCount).map((e) => (
          <li key={e.id} ref={e.id === selected ? selectedRow : undefined}>
            <button
              type="button" aria-current={e.id === selected} onClick={() => onSelect(e.id)}
              className={`flex w-full items-start gap-3 px-2 py-2 text-left text-sm hover:bg-secondary ${e.id === selected ? 'bg-secondary' : ''} ${e.edits.highlight === 'exclude' || e.edits.verdict === 'wrong' || e.gone ? 'opacity-60' : ''}`}
            >
              <EventIcon event={e} me={me} />
              <span className="w-14 shrink-0 tabular-nums text-muted-foreground">{clock(e.t - zero)}</span>
              <span className="min-w-0 flex-1">
                <span className="font-semibold">{nameOf(e.type)}</span>
                {e.lap != null && <span className="ml-2 text-xs text-muted-foreground">{fmt(text.details.lap, { lap: e.lap })}{e.place ? ` · ${e.place}` : ''}</span>}
                <span className="block text-muted-foreground">{story(e)}</span>
                <EventBadges event={e} />
              </span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground" title={text.details.importance}>{e.importance}</span>
            </button>
          </li>
        ))}
      </ul>
      {events.length > shownCount && <Button variant="outline" size="sm" className="mt-2" onClick={() => setPages(pages + 1)}>{words.more}</Button>}
    </section>
  );
}

// An event of each kind, for the filters' icons
const SAMPLE = { race: 'raceStart', overtake: 'overtake', battle: 'battle', incident: 'offTrack', pit: 'pitStop', lap: 'fastestLap', caution: 'fullCourseCaution' } as const;

function EventBadges({ event }: { event: ViewEvent }) {
  const words = useLanguage().t.raceDirector.timeline;
  const { edits } = event;
  const badges = [
    edits.bookmarked && words.bookmarked, edits.highlight === 'include' && words.included, edits.highlight === 'exclude' && words.excluded, event.custom && words.addedByYou, event.gone && words.gone,
    !event.custom && (edits.type || edits.start !== undefined || edits.end !== undefined || edits.notes || edits.preferredCar !== undefined) && words.edited,
  ].filter((b): b is string => typeof b === 'string');
  if (badges.length === 0) return null;
  return <span className="mt-1 flex flex-wrap gap-1">{badges.map((b) => <span key={b} className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-semibold text-foreground">{b}</span>)}</span>;
}
