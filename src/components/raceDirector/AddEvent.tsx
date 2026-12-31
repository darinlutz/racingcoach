'use client';

import { useState } from 'react';
import Button from '@/components/Button';
import { useLanguage } from '@/components/LanguageProvider';
import type { ViewEvent } from '@/lib/raceDirector/edits';
import { clipFor } from '@/lib/raceDirector/importance';
import { EVENT_TYPE_NAMES, type EventType, type RaceDriverInfo } from '@/lib/raceDirector/types';
import { card, clock, field, send, useErrorText, useRaceWords } from './raceWords';

type Props = { raceId: string; time: number; zero: number; drivers: RaceDriverInfo[]; me: number | null; onAdded: (event: ViewEvent) => void };

// Adds an event at the chosen time: something detection missed, or a moment worth keeping
export default function AddEvent({ raceId, time, zero, drivers, me, onAdded }: Props) {
  const { text, fmt, nameOf, carName } = useRaceWords(drivers);
  const { locale } = useLanguage();
  const words = text.add;
  const errorText = useErrorText();
  const [at, setAt] = useState<number | null>(null); // the time when it was opened
  const [type, setType] = useState<EventType>('custom');
  const [car, setCar] = useState<number | null>(me);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (at === null) return <Button variant="outline" size="sm" onClick={() => setAt(time)}>{words.button}</Button>;
  const types = [...EVENT_TYPE_NAMES].filter((n) => !['recordingGap', 'joinedLate', 'custom'].includes(n)).sort((a, b) => nameOf(a).localeCompare(nameOf(b), locale));
  const add = async () => {
    setBusy(true);
    setError(null);
    const clip = clipFor({ type, t: at, start: at, end: at });
    const { data, error: failed, field: wrong } = await send<{ event: ViewEvent }>(`/api/race-director/races/${raceId}/events`, 'POST', { type, t: at, start: clip.start, end: clip.end, car, notes });
    setBusy(false);
    if (!data) return setError(wrong === 'limit' ? words.limit : errorText(failed));
    setAt(null);
    setNotes('');
    onAdded(data.event);
  };
  return (
    <section className={`${card} w-full`} aria-label={fmt(words.title, { time: clock(at - zero) })}>
      <h2 className="mb-3 font-semibold">{fmt(words.title, { time: clock(at - zero) })}</h2>
      <div className="grid gap-3 text-sm sm:grid-cols-3">
        <label>{words.type}
          <select className={`${field} mt-1`} value={type} onChange={(e) => setType(e.target.value as EventType)}>
            <option value="custom">{nameOf('custom')}</option>
            {types.map((n) => <option key={n} value={n}>{nameOf(n)}</option>)}
          </select>
        </label>
        <label>{words.car}
          <select className={`${field} mt-1`} value={car ?? ''} onChange={(e) => setCar(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">{words.noCar}</option>
            {drivers.map((d) => <option key={d.carIdx} value={d.carIdx}>{carName(d.carIdx)}</option>)}
          </select>
        </label>
        <label>{words.notes}<input className={`${field} mt-1`} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-bad-text">{error}</p>}
      <div className="mt-3 flex gap-2">
        <Button size="sm" disabled={busy} onClick={() => void add()}>{words.save}</Button>
        <Button size="sm" variant="ghost" onClick={() => setAt(null)}>{words.cancel}</Button>
      </div>
    </section>
  );
}
