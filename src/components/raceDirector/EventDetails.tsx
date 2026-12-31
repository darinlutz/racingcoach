'use client';

import { Bookmark, ScanSearch, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import type { ViewEvent } from '@/lib/raceDirector/edits';
import { reviewable } from '@/lib/raceDirector/incidentReview';
import { EVENT_TYPE_NAMES, type Positions, type RaceDriverInfo } from '@/lib/raceDirector/types';
import { card, clock, EventIcon, field, send, useErrorText, useRaceWords } from './raceWords';

type Props = {
  raceId: string; event: ViewEvent | null; drivers: RaceDriverInfo[]; me: number | null; zero: number;
  onChange: (event: ViewEvent) => void; onRemove: (id: string) => void;
};

// Everything measured about the chosen event, and what the driver can change about it. Each change saves at once,
// except the notes and the footage, which are typed
export default function EventDetails({ raceId, event, drivers, me, zero, onChange, onRemove }: Props) {
  const { text, fmt, share, number, nameOf, story, carName, figure } = useRaceWords(drivers);
  const words = text.details;
  if (!event) return <section className={card} aria-label={words.title}><h2 className="text-lg font-semibold">{words.title}</h2><p className="mt-2 text-sm text-muted-foreground">{words.pick}</p></section>;

  const level = event.confidence >= 0.8 ? words.highConfidence : event.confidence >= 0.55 ? words.mediumConfidence : words.lowConfidence;
  const moved = (key: keyof Positions) => {
    const [a, b] = [event.before?.[key], event.after?.[key]];
    return a == null && b == null ? null : a == null || b == null || a === b ? `P${b ?? a}` : `P${a} → P${b}`;
  };
  const rows: [string, string | null][] = [
    [words.when, `${clock(event.t - zero, true)}${event.lap != null ? ` · ${fmt(words.lap, { lap: event.lap })}` : ''}`],
    [words.where, event.pct == null ? null : [event.place, fmt(words.lapShare, { pct: number(Math.round(event.pct * 100)) })].filter(Boolean).join(' · ')],
    [words.cars, event.car == null ? null : [event.car, ...event.others].slice(0, 12).map(carName).join(', ')],
    [words.position, moved('overall')],
    [words.positionInClass, moved('inClass')],
    [words.points, event.incidentPoints == null ? null : `${number(event.incidentPoints)}x`],
    [words.confidence, `${level} (${share(event.confidence)})`],
    [words.importance, `${number(event.importance)} / 100`],
  ];
  const figures = Object.entries(event.data).flatMap(([key, value]) => figure(key, value) ?? []);
  return (
    <section className={card} aria-label={words.title}>
      <div className="flex items-start gap-3">
        <EventIcon event={event} me={me} size={30} />
        <div className="min-w-0">
          <h2 className="text-lg font-semibold leading-tight">{nameOf(event.type)}{event.subtype && words.subtypes[event.subtype] && <span className="ml-2 text-sm font-normal text-muted-foreground">{words.subtypes[event.subtype]}</span>}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{story(event)}</p>
          {event.edits.type && event.source.type !== event.type && <p className="mt-1 text-xs text-muted-foreground">{fmt(words.wasDetectedAs, { type: nameOf(event.source.type) })}</p>}
        </div>
      </div>
      {event.tags.length > 0 && <p className="mt-3 flex flex-wrap gap-1">{event.tags.map((tag) => <span key={tag} className="rounded bg-secondary px-1.5 py-0.5 text-xs font-medium">{text.tags[tag]}</span>)}</p>}
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {rows.filter(([, value]) => value).map(([label, value]) => (
          <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="tabular-nums">{value}</dd></div>
        ))}
        {figures.map(({ label, value }) => (
          <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="tabular-nums">{value}</dd></div>
        ))}
      </dl>
      {event.evidence.length > 0 && <p className="mt-3 text-xs text-muted-foreground">{words.evidence}: {event.evidence.map((e) => text.evidence[e]).join(', ')}</p>}
      {reviewable(event) && (
        <Link href={`/race-director/${raceId}/incidents/${event.id}`} className="mt-4 inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"><ScanSearch className="size-4" />{text.incident.open}</Link>
      )}
      <EventEditor key={event.id} raceId={raceId} event={event} drivers={drivers} onChange={onChange} onRemove={onRemove} />
    </section>
  );
}

function EventEditor({ raceId, event, drivers, onChange, onRemove }: Pick<Props, 'raceId' | 'drivers' | 'onChange' | 'onRemove'> & { event: ViewEvent }) {
  const { text, fmt, number, nameOf, carName } = useRaceWords(drivers);
  const words = text.edit;
  const { locale } = useLanguage();
  const errorText = useErrorText();
  const ask = useConfirm();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [notes, setNotes] = useState(event.edits.notes ?? '');
  const seconds = (n: number) => String(Math.round(n * 10) / 10);
  const [before, setBefore] = useState(seconds(event.t - event.clip.start));
  const [after, setAfter] = useState(seconds(event.clip.end - event.t));
  const { edits } = event;

  const change = async (body: Record<string, unknown>) => {
    setBusy(true);
    setMessage(null);
    const { data, error } = await send<{ event: ViewEvent }>(`/api/race-director/races/${raceId}/events/${event.id}`, 'PATCH', body);
    setBusy(false);
    setMessage(data ? { text: words.saved, bad: false } : { text: errorText(error)!, bad: true });
    if (!data) return;
    onChange(data.event);
    if ('start' in body || 'type' in body) {
      setBefore(seconds(data.event.t - data.event.clip.start));
      setAfter(seconds(data.event.clip.end - data.event.t));
    }
  };
  const remove = async () => {
    if (!(await ask.confirm({ message: words.removeConfirm, action: 'remove' }))) return;
    setBusy(true);
    const { data, error } = await send(`/api/race-director/races/${raceId}/events/${event.id}`, 'DELETE');
    setBusy(false);
    if (data) onRemove(event.id);
    else setMessage({ text: errorText(error)!, bad: true });
  };
  const types = [...EVENT_TYPE_NAMES].filter((type) => type !== 'recordingGap' && type !== 'joinedLate').sort((a, b) => nameOf(a).localeCompare(nameOf(b), locale));
  const footageChanged = before !== seconds(event.t - event.clip.start) || after !== seconds(event.clip.end - event.t);

  return (
    <div className="mt-4 space-y-3 border-t border-border pt-3 text-sm">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">{words.title}</h3>
        <span role="status" className={`text-xs ${message?.bad ? 'text-bad-text' : 'text-muted-foreground'}`}>{busy ? words.saving : message?.text}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant={edits.bookmarked ? 'default' : 'outline'} size="sm" aria-pressed={edits.bookmarked === true} disabled={busy} onClick={() => void change({ bookmarked: !edits.bookmarked })}>
          <Bookmark />{edits.bookmarked ? words.bookmarked : words.bookmark}
        </Button>
        {(event.custom || event.gone) && <Button variant="outline" size="sm" disabled={busy} onClick={() => void remove()}><Trash2 />{words.remove}</Button>}
      </div>
      {!event.custom && (
        <div className="flex items-center gap-2" role="group" aria-label={words.verdict}>
          <span className="mr-1">{words.verdict}</span>
          {(['right', 'wrong'] as const).map((verdict) => (
            <Button key={verdict} variant={edits.verdict === verdict ? 'default' : 'outline'} size="sm" aria-pressed={edits.verdict === verdict} disabled={busy} onClick={() => void change({ verdict: edits.verdict === verdict ? null : verdict })}>{words[verdict]}</Button>
          ))}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label>{words.highlight}
          <select className={`${field} mt-1`} disabled={busy} value={edits.highlight ?? ''} onChange={(e) => void change({ highlight: e.target.value || null })}>
            <option value="">{words.auto}</option><option value="include">{words.include}</option><option value="exclude">{words.exclude}</option>
          </select>
        </label>
        <label>{words.type}
          <select className={`${field} mt-1`} disabled={busy} value={edits.type ?? ''} onChange={(e) => void change({ type: e.target.value || null })}>
            <option value="">{event.custom ? nameOf(event.source.type) : `${words.asDetected}: ${nameOf(event.source.type)}`}</option>
            {types.map((type) => <option key={type} value={type}>{nameOf(type)}</option>)}
          </select>
        </label>
        <label>{words.preferredCar}
          <select className={`${field} mt-1`} disabled={busy} value={edits.preferredCar ?? ''} onChange={(e) => void change({ preferredCar: e.target.value === '' ? null : Number(e.target.value) })}>
            <option value="">{words.automatic}</option>
            {drivers.map((d) => <option key={d.carIdx} value={d.carIdx}>{carName(d.carIdx)}</option>)}
          </select>
        </label>
      </div>
      <fieldset>
        <legend className="mb-1">{words.clip} <span className="text-xs text-muted-foreground">({fmt(words.clipLength, { n: number(Math.round((event.clip.end - event.clip.start) * 10) / 10) })})</span></legend>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-muted-foreground">{words.before}<input type="number" step={0.5} className={`${field} mt-1 w-24`} value={before} onChange={(e) => setBefore(e.target.value)} /></label>
          <label className="text-xs text-muted-foreground">{words.after}<input type="number" step={0.5} className={`${field} mt-1 w-24`} value={after} onChange={(e) => setAfter(e.target.value)} /></label>
          <Button variant="outline" size="sm" disabled={busy || !footageChanged || before === '' || after === ''} onClick={() => void change({ start: event.t - Number(before), end: event.t + Number(after) })}>{words.save}</Button>
          {(edits.start !== undefined || edits.end !== undefined) && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void change({ start: null, end: null })}>{words.resetClip}</Button>}
        </div>
      </fieldset>
      <label className="block">{words.notes}
        <textarea className={`${field} mt-1`} rows={2} maxLength={1000} placeholder={words.notesPlaceholder} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <Button variant="outline" size="sm" disabled={busy || notes === (edits.notes ?? '')} onClick={() => void change({ notes })}>{words.save}</Button>
    </div>
  );
}
