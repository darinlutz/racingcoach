'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import Button from '@/components/Button';
import { useLanguage } from '@/components/LanguageProvider';
import LocalTime from '@/components/LocalTime';
import type { RaceListItem } from '@/lib/raceDirector/store';
import { card, clock, send, useErrorText } from './raceWords';

// AI Race Director's race history (/race-director): the driver's own races, newest first
export default function RaceList() {
  const { t, number, plural, fmt } = useLanguage();
  const text = t.raceDirector;
  const list = text.list;
  const errorText = useErrorText();
  const [races, setRaces] = useState<RaceListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await send<{ races: RaceListItem[] }>('/api/race-director/races');
    setError(data ? null : 'load');
    if (data) setRaces(data.races);
  }, []);
  useEffect(() => {
    // The first load
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (error && !races)
    return (
      <div className={card} role="alert">
        <p className="mb-3 text-sm">{errorText(error)}</p>
        <Button variant="outline" onClick={() => void load()}>{text.retry}</Button>
      </div>
    );
  if (!races) return <p className="text-sm text-muted-foreground">{text.loading}</p>;
  if (races.length === 0)
    return (
      <div className={card}>
        <p className="font-semibold">{list.empty}</p>
        <p className="mt-1 text-sm text-muted-foreground">{list.emptyHelp}</p>
      </div>
    );

  const place = (n: number | null) => (n == null ? text.none : `P${number(n)}`);
  const count = (n: number | null) => (n == null ? text.none : number(n));
  const heads: [string, boolean][] = [
    [list.date, false], [list.track, false], [list.car, false], [list.start, true], [list.finish, true], [list.gained, true], [list.overtakes, true], [list.overtaken, true],
    [list.incidents, true], [list.battles, true], [list.duration, true], [list.timeline, false], [list.replay, false], [list.highlights, false],
  ];
  return (
    <section aria-label={list.title} className="overflow-x-auto rounded-xl border border-border bg-card">
      <table className="w-full whitespace-nowrap text-sm tabular-nums">
        <thead className="bg-secondary text-left text-xs text-muted-foreground">
          <tr>
            {heads.map(([label, right]) => (
              <th key={label} scope="col" className={`px-3 py-2 font-medium ${right ? 'text-right' : ''}`}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {races.map((race) => {
            const gained = race.start != null && race.finish != null ? race.start - race.finish : null;
            const track = race.trackConfig ? `${race.track} (${race.trackConfig})` : race.track;
            return (
              <tr key={race.id} className="border-t border-border hover:bg-secondary/50">
                <td className="px-3 py-2"><LocalTime iso={race.startedAt} format="dateTime" /></td>
                <td className="px-3 py-2">
                  <Link href={`/race-director/${race.id}`} aria-label={fmt(list.open, { track })} className="font-semibold text-primary hover:underline">{track}</Link>
                  {race.fromReplay && <span className="block text-xs text-muted-foreground">{list.fromReplay}</span>}
                </td>
                <td className="px-3 py-2">{race.car ?? text.none}</td>
                <td className="px-3 py-2 text-right">{place(race.start)}</td>
                <td className="px-3 py-2 text-right" title={race.finish != null && !race.finishOfficial ? list.provisional : undefined}>
                  {place(race.finish)}{race.finish != null && !race.finishOfficial && <span className="ml-1 text-xs text-muted-foreground">({list.provisional})</span>}
                </td>
                <td className={`px-3 py-2 text-right font-semibold ${gained ? (gained > 0 ? 'text-positive' : 'text-bad-text') : ''}`}>{gained == null ? text.none : gained > 0 ? `▲ ${number(gained)}` : gained < 0 ? `▼ ${number(-gained)}` : '0'}</td>
                <td className="px-3 py-2 text-right">{count(race.overtakes)}</td>
                <td className="px-3 py-2 text-right">{count(race.overtaken)}</td>
                <td className="px-3 py-2 text-right">{race.incidents == null ? text.none : `${number(race.incidents)}x`}</td>
                <td className="px-3 py-2 text-right">{count(race.battles)}</td>
                <td className="px-3 py-2 text-right">{race.seconds == null ? text.none : clock(race.seconds)}</td>
                <td className="px-3 py-2">{race.status === 'ready' && !race.sawFinish ? list.partial : list.status[race.status]}</td>
                <td className="px-3 py-2 text-muted-foreground">{list.replayStatus[race.replay ?? 'none']}</td>
                <td className="px-3 py-2 text-muted-foreground">{race.storyboards > 0 ? plural(race.storyboards, list.storyboards) : list.noStoryboards}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
