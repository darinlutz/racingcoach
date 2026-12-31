'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import LocalTime from '@/components/LocalTime';
import { ME_COLOR, sessionCarColors } from '@/lib/driverColors';
import type { ViewEvent } from '@/lib/raceDirector/edits';
import type { RaceDetails } from '@/lib/raceDirector/store';
import AddEvent from './AddEvent';
import DetectorCheck from './DetectorCheck';
import EventDetails from './EventDetails';
import { shownEvents, startingFilters, type EventFilters } from './eventFilters';
import EventTimeline from './EventTimeline';
import ProgressChart from './ProgressChart';
import RaceMap from './RaceMap';
import { card, clock, send, useErrorText, useRaceWords } from './raceWords';
import Storyboards from './Storyboards';

const TABS = ['timeline', 'highlights', 'review'] as const;
type Tab = (typeof TABS)[number];
const POLL_MS = 5000;

// One race on AI Race Director: its summary, then the timeline with the map and chart, highlights, or detection check
export default function RaceView({ id }: { id: string }) {
  const { t } = useLanguage();
  const text = t.raceDirector;
  const errorText = useErrorText();
  const [race, setRace] = useState<RaceDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: failed } = await send<RaceDetails>(`/api/race-director/races/${id}`);
    setError(data ? null : failed === 'notFound' ? 'notFound' : 'load');
    if (data) setRace(data);
  }, [id]);
  useEffect(() => {
    // The first load
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  const waiting = race != null && (race.race.status === 'recording' || race.race.status === 'analyzing');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => document.visibilityState === 'visible' && void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  return (
    <div className="space-y-4">
      <Link href="/race-director" className="text-sm text-muted-foreground hover:text-primary">← {text.race.back}</Link>
      {error && (
        <div className={card} role="alert"><p className="mb-3 text-sm">{errorText(error)}</p>{error !== 'notFound' && <Button variant="outline" onClick={() => void load()}>{text.retry}</Button>}</div>
      )}
      {!race && !error && <p className="text-sm text-muted-foreground">{text.loading}</p>}
      {race && <Race key={race.analysis.at ?? 'new'} race={race} reload={load} />}
    </div>
  );
}

function Race({ race: details, reload }: { race: RaceDetails; reload: () => Promise<void> }) {
  const { race, meta, summary } = details;
  const { plural } = useLanguage();
  const drivers = useMemo(() => [...meta.drivers].sort((a, b) => a.name.localeCompare(b.name)), [meta.drivers]);
  const { text, number, carName } = useRaceWords(drivers);
  const words = text.race;
  const errorText = useErrorText();
  const ask = useConfirm();
  const router = useRouter();
  const me = meta.playerCarIdx >= 0 ? meta.playerCarIdx : null;
  const zero = summary?.green ?? summary?.from ?? 0;
  const [events, setEvents] = useState(details.events);
  const [tab, setTab] = useState<Tab>('timeline');
  const [filters, setFilters] = useState<EventFilters>(() => startingFilters(details.events, me != null));
  const [selected, setSelected] = useState<string | null>(null);
  const [time, setTime] = useState(zero);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const shown = useMemo(() => shownEvents(events, filters), [events, filters]);
  const colors = useMemo(() => sessionCarColors(meta.drivers.map((d) => d.carIdx), me == null ? new Map() : new Map([[me, ME_COLOR]])), [meta.drivers, me]);

  const select = (id: string) => {
    setSelected(id);
    const event = events.find((e) => e.id === id);
    if (event) setTime(event.t);
  };
  const changed = (event: ViewEvent) => setEvents((list) => list.map((e) => (e.id === event.id ? event : e)));
  const added = (event: ViewEvent) => {
    setEvents((list) => [...list, event].sort((a, b) => a.t - b.t));
    setSelected(event.id);
  };
  const analyze = async () => {
    setBusy(true);
    setProblem(null);
    const { data, error } = await send(`/api/race-director/races/${race.id}/analyze`, 'POST');
    setBusy(false);
    if (data) await reload();
    else setProblem(errorText(error));
  };
  const remove = async () => {
    if (!(await ask.confirm({ message: words.deleteConfirm, action: 'delete' }))) return;
    setBusy(true);
    const { data, error } = await send(`/api/race-director/races/${race.id}`, 'DELETE');
    if (data) return router.push('/race-director');
    setBusy(false);
    setProblem(errorText(error));
  };

  const gained = race.start != null && race.finish != null ? race.start - race.finish : null;
  const stats: [string, string][] = [
    [text.list.start, race.start == null ? text.none : `P${number(race.start)}`],
    [text.list.finish, race.finish == null ? text.none : `P${number(race.finish)}`],
    [gained == null || gained === 0 ? words.even : gained > 0 ? words.gained : words.lost, gained == null ? text.none : number(Math.abs(gained))],
    [text.list.overtakes, race.overtakes == null ? text.none : number(race.overtakes)],
    [text.list.overtaken, race.overtaken == null ? text.none : number(race.overtaken)],
    [text.list.battles, race.battles == null ? text.none : number(race.battles)],
    [text.list.incidents, race.incidents == null ? text.none : `${number(race.incidents)}x`],
    [text.list.duration, race.seconds == null ? text.none : clock(race.seconds)],
  ];
  const notes = summary
    ? [
        race.fromReplay && words.fromReplay, race.finish != null && !race.finishOfficial && words.provisional, summary.joinedLate && words.joinedLate, !race.sawFinish && words.endsEarly,
        summary.missing.length > 0 && words.missing.replace('{list}', summary.missing.map((m) => (text.evidence as Record<string, string>)[m] ?? m).join(', ')), race.outdated && words.outdated,
      ].filter((n): n is string => typeof n === 'string')
    : [];
  const results = new Map(meta.results.map((r) => [r.carIdx, r]));

  return (
    <>
      <section className={card} aria-label={words.summary}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-3xl font-bold uppercase">{race.track}{race.trackConfig && <span className="ml-2 text-xl font-semibold normal-case text-muted-foreground">{race.trackConfig}</span>}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              <LocalTime iso={race.startedAt} format="dateTime" />
              {race.car && ` · ${race.car}`}{race.official != null && ` · ${race.official ? words.official : words.unofficial}`}{summary && summary.laps > 0 && ` · ${plural(summary.laps, words.lapCount)}`}
            </p>
          </div>
          <div className="flex gap-2">
            {details.analysis.chunks > 0 && <Button variant="outline" size="sm" disabled={busy} title={words.analyzeNote} onClick={() => void analyze()}>{busy ? words.analyzing : words.analyzeAgain}</Button>}
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void remove()}>{words.delete}</Button>
          </div>
        </div>
        {summary && (
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
            {stats.map(([label, value], i) => (
              <div key={i}><dt className="text-xs text-muted-foreground">{label}</dt><dd className={`text-xl font-semibold tabular-nums ${i === 2 && gained ? (gained > 0 ? 'text-positive' : 'text-bad-text') : ''}`}>{value}</dd></div>
            ))}
          </dl>
        )}
        {notes.map((note) => <p key={note} className="mt-3 text-xs text-muted-foreground">{note}</p>)}
        {race.status !== 'ready' && <p role="status" className="mt-3 text-sm">{race.status === 'recording' ? words.stillArriving : race.status === 'analyzing' ? words.beingAnalyzed : words.analysisFailed}</p>}
        {problem && <p role="alert" className="mt-3 text-sm text-bad-text">{problem}</p>}
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer font-semibold">{words.drivers.replace('{n}', number(drivers.length))}</summary>
          <div className="mt-2 max-h-96 overflow-auto">
            <table className="w-full whitespace-nowrap tabular-nums">
              <thead className="sticky top-0 bg-secondary text-left text-xs text-muted-foreground">
                <tr>{[words.result, words.number, words.driver, words.carModel, words.carClass, words.rating, words.license, words.laps, text.list.incidents].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody>
                {[...drivers].sort((a, b) => (results.get(a.carIdx)?.position ?? 999) - (results.get(b.carIdx)?.position ?? 999)).map((d) => {
                  const r = results.get(d.carIdx);
                  return (
                    <tr key={d.carIdx} className={`border-t border-border ${d.carIdx === me ? 'font-semibold' : ''}`}>
                      <td className="px-3 py-1.5">{r?.position ? `P${r.position}` : text.none}</td><td className="px-3 py-1.5">{d.carNumber ?? text.none}</td>
                      <td className="px-3 py-1.5">{carName(d.carIdx)}{d.carIdx === me && ` (${words.you})`}{d.teamName && d.teamName !== d.name && <span className="ml-2 text-xs text-muted-foreground">{d.teamName}</span>}</td>
                      <td className="px-3 py-1.5">{d.car ?? text.none}</td><td className="px-3 py-1.5">{d.className ?? text.none}</td><td className="px-3 py-1.5">{d.iRating ? number(d.iRating) : text.none}</td>
                      <td className="px-3 py-1.5">{d.license ?? text.none}</td><td className="px-3 py-1.5">{r?.lapsComplete ?? text.none}</td><td className="px-3 py-1.5">{r?.incidents != null ? `${r.incidents}x` : text.none}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      </section>

      {summary && (
        <>
          <div role="tablist" className="flex flex-wrap gap-2 border-b border-border pb-2">
            {TABS.map((key) => (
              <button key={key} type="button" role="tab" id={`rd-tab-${key}`} aria-controls={`rd-${key}`} aria-selected={tab === key} onClick={() => setTab(key)} className={`rounded-md px-3 py-1.5 text-sm font-semibold ${tab === key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'}`}>{words.tabs[key]}</button>
            ))}
          </div>
          <div role="tabpanel" id="rd-timeline" aria-labelledby="rd-tab-timeline" hidden={tab !== 'timeline'} className="space-y-4">
            {tab === 'timeline' && (
              <>
                <div className="flex justify-end"><AddEvent raceId={race.id} time={time} zero={zero} drivers={drivers} me={me} onAdded={added} /></div>
                <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                  <div className="space-y-4">
                    <EventTimeline
                      events={shown} summary={summary} drivers={drivers} me={me} zero={zero} time={time} selected={selected} filters={filters} onFilters={setFilters} onSelect={select}
                      onTime={(next) => { setTime(Math.min(summary.to, Math.max(summary.from, next))); setSelected(null); }} onReset={() => setFilters(startingFilters(events, me != null))}
                    />
                    <ProgressChart summary={summary} drivers={drivers} me={me} driver={filters.driver} colors={colors} time={time} onTime={(next) => { setTime(next); setSelected(null); }} onDriver={(driver) => setFilters({ ...filters, driver: filters.driver === driver ? null : driver, mine: false })} />
                  </div>
                  <div className="space-y-4">
                    <RaceMap raceId={race.id} trackKey={meta.trackKey} events={shown} drivers={drivers} me={me} colors={colors} time={time} zero={zero} selected={selected} onSelect={select} />
                    <EventDetails raceId={race.id} event={events.find((e) => e.id === selected) ?? null} drivers={drivers} me={me} zero={zero} onChange={changed} onRemove={(id) => { setEvents((list) => list.filter((e) => e.id !== id)); setSelected(null); }} />
                  </div>
                </div>
              </>
            )}
          </div>
          {/* Kept while another tab is open, so a storyboard being changed isn't lost */}
          <div role="tabpanel" id="rd-highlights" aria-labelledby="rd-tab-highlights" hidden={tab !== 'highlights'}>
            <Storyboards raceId={race.id} events={events} drivers={drivers} me={me} zero={zero} onShow={(at, event) => { setTab('timeline'); setSelected(event); setTime(at); }} />
          </div>
          <div role="tabpanel" id="rd-review" aria-labelledby="rd-tab-review" hidden={tab !== 'review'}>{tab === 'review' && <DetectorCheck race={details} events={events} />}</div>
        </>
      )}
    </>
  );
}
