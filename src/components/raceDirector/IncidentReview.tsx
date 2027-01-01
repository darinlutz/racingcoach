'use client';

import { ArrowLeft, Pause, Play } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import Button from '@/components/Button';
import { pathBetween, planePoints, pointAt } from '@/components/LiveTrackMap';
import { useUnits } from '@/components/UnitsProvider';
import type { MapTrack } from '@/lib/liveMapTrack';
import type { Assessment } from '@/lib/raceDirector/incidentAssessment';
import { OVERLAP_M, reviewOptions, reviewScenes, VIEWPOINTS, type IncidentReview as Review, type Step, type Viewpoint } from '@/lib/raceDirector/incidentReview';
import type { ReviewView, SavedAssessment } from '@/lib/raceDirector/reviewStore';
import type { Production } from '@/lib/raceDirector/store';
import { distanceFromMeters, DISTANCE_UNIT, roundBrakeChange, speedFromMetersPerSecond, SPEED_UNIT } from '@/lib/units';
import { card, clock, EventIcon, field, send, useErrorText, useRaceWords } from './raceWords';

// The reviewed car is red and the other blue everywhere on the page, whatever they are on the race's own page
const SUBJECT = 'var(--lap-compare)';
const OTHER = 'var(--lap-target)';
const RATES = [0.25, 0.5, 1] as const;

// One incident looked at closely (docs/ai-race-director.md, Incident review): what was measured, what can't be known, a
// storyboard of its viewpoints for the collector to film, and the AI's assessment when asked for
export default function IncidentReview({ raceId, eventId }: { raceId: string; eventId: string }) {
  const [view, setView] = useState<ReviewView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [other, setOther] = useState<number | null>(null);
  const { text } = useRaceWords([]);
  const errorText = useErrorText();
  const url = `/api/race-director/races/${raceId}/events/${eventId}/review`;

  useEffect(() => {
    let stale = false;
    void send<{ view: ReviewView }>(`${url}${other === null ? '' : `?other=${other}`}`).then(({ data, error: failed }) => {
      if (stale) return;
      if (data) setView(data.view);
      setError(failed);
    });
    return () => {
      stale = true;
    };
  }, [url, other]);

  const words = text.incident;
  return (
    <div className="space-y-4">
      <Link href={`/race-director/${raceId}`} className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" />{words.back}</Link>
      {error && <p role="alert" className="text-sm text-bad-text">{errorText(error)}</p>}
      {!view && !error && <p className="text-sm text-muted-foreground">{words.loading}</p>}
      {view && <Loaded key={eventId} raceId={raceId} url={url} view={view} onOther={setOther} />}
    </div>
  );
}

function Loaded({ raceId, url, view, onOther }: { raceId: string; url: string; view: ReviewView; onOther: (car: number) => void }) {
  const { event, meta, review, zero } = view;
  const { text, fmt, nameOf, story } = useRaceWords(meta.drivers);
  const words = text.incident;
  return (
    <>
      <header className={card}>
        <div className="flex items-start gap-3">
          <EventIcon event={event} me={meta.playerCarIdx} size={34} />
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold leading-tight">{words.title}: {nameOf(event.type)}</h1>
            <p className="mt-1 text-sm">{story(event)}</p>
            <p className="mt-1 text-sm text-muted-foreground">{[[meta.track, meta.trackConfig].filter(Boolean).join(', '), clock(event.t - zero, true), event.lap != null && fmt(text.details.lap, { lap: event.lap }), event.place].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
        <p className="mt-3 rounded-md bg-secondary px-3 py-2 text-sm">{words.notRuling}</p>
      </header>
      {review ? <Measured raceId={raceId} url={url} view={view} review={review} onOther={onOther} /> : <p className={card}>{words.noPositions}</p>}
    </>
  );
}

function Measured({ raceId, url, view, review, onOther }: { raceId: string; url: string; view: ReviewView; review: Review; onOther: (car: number) => void }) {
  const { event, meta, zero } = view;
  const { text, fmt, number, carName } = useRaceWords(meta.drivers);
  const words = text.incident;
  const units = useUnits();
  const [low, high] = [review.from - review.at, review.to - review.at];
  const [time, setTime] = useState(Math.max(low, -6));
  const [rate, setRate] = useState<(typeof RATES)[number]>(1);
  const [playing, setPlaying] = useState(false);
  const last = useRef(0);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    last.current = performance.now();
    const tick = (now: number) => {
      const passed = ((now - last.current) / 1000) * rate;
      last.current = now;
      setTime((t) => Math.min(high, t + passed));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, rate, high]);
  const running = playing && time < high;

  const scrub = (t: number) => {
    setPlaying(false);
    setTime(Math.min(high, Math.max(low, t)));
  };
  const speed = (v: number) => Math.round(speedFromMetersPerSecond(v, units));
  const distance = (m: number) => `${number(Math.round(distanceFromMeters(m, units)))} ${DISTANCE_UNIT[units]}`;
  const [subject, other] = [carName(review.subject), review.other === null ? null : carName(review.other)];
  const lines = review.cars.filter((c) => c.car === review.subject || c.car === review.other);
  const signed = (t: number) => `${t > 0 ? '+' : t < 0 ? '−' : ''}${number(Math.abs(t), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
  const input = (column: number) => review.inputs!.rows.map((row) => row?.[column] ?? null);
  const own = { from: (review.inputs?.from ?? 0) - review.at, step: review.inputs?.step ?? 1 };
  const all = { from: low, step: review.step };
  const at = (values: (number | null)[], from: number, step: number, t: number) => values[Math.round((t - from) / step)] ?? null;
  const chart = { time, low, high, onTime: scrub, signed };
  const turn = (v: number) => `${number(Math.abs(Math.round(v)))}°${Math.round(v) === 0 ? '' : ` ${v > 0 ? words.right : words.left}`}`;
  const percent = (v: number) => `${number(Math.round(v))}%`;
  const seconds = Array.from({ length: Math.floor(high) - Math.ceil(low) + 1 }, (_, i) => Math.ceil(low) + i);

  const extra = (step: Step) => {
    const lasted = step.a === null ? null : `${number(step.a, { maximumFractionDigits: 1 })} s`;
    const parts = { follows: [lasted, step.b === null ? null : distance(step.b)], leads: [lasted, step.b === null ? null : distance(step.b)], overlap: [step.a ? lasted : null], brakes: [step.a === null ? null : `${number(speed(step.a))} ${SPEED_UNIT[units]}`, step.b === null ? null : percent(Math.round(step.b / 5) * 5)], slows: step.a === null || step.b === null ? [] : [`${number(speed(step.a))} → ${number(speed(step.b))} ${SPEED_UNIT[units]}`] }[step.code as 'follows'];
    const shown = parts?.filter(Boolean) ?? [];
    return shown.length ? ` (${shown.join(', ')})` : '';
  };
  const usual = review.usual;
  const brakeChange = usual?.brakeMeters == null ? null : roundBrakeChange(distanceFromMeters(Math.abs(usual.brakeMeters), units), units);
  const speedChange = usual?.speed == null ? null : speed(Math.abs(usual.speed));

  return (
    <>
      <div className={`${card} flex flex-wrap items-center gap-3 text-sm`}>
        <Button size="sm" onClick={() => { if (!running && time >= high) setTime(low); setPlaying(!running); }}>{running ? <Pause /> : <Play />}{running ? words.pause : words.play}</Button>
        <label className="flex items-center gap-2">{words.speed}
          <select className={`${field} w-auto`} value={rate} onChange={(e) => setRate(Number(e.target.value) as (typeof RATES)[number])}>{RATES.map((r) => <option key={r} value={r}>{number(r)}×</option>)}</select>
        </label>
        <label className="flex min-w-60 flex-1 items-center gap-2"><span className="sr-only">{words.time}</span>
          <input type="range" className="w-full accent-[var(--primary)]" min={low} max={high} step={0.1} value={time} aria-valuetext={signed(time)} onChange={(e) => scrub(Number(e.target.value))} />
        </label>
        <output className="w-20 text-right font-semibold tabular-nums">{signed(Math.round(time * 10) / 10 || 0)}</output>
        <Button size="sm" variant="outline" onClick={() => scrub(0)}>{words.atIncident}</Button>
        {review.choices.length > 0 ? (
          <label className="flex items-center gap-2"><span className="whitespace-nowrap">{words.otherCar}</span>
            <select className={`${field} w-auto`} value={review.other ?? ''} onChange={(e) => onOther(Number(e.target.value))}>
              {review.other === null && <option value="" disabled>{text.none}</option>}
              {review.choices.map((car) => <option key={car} value={car}>{carName(car)}</option>)}
            </select>
          </label>
        ) : <span className="text-muted-foreground">{words.noOther}</span>}
        {review.other !== null && !review.otherNamed && <p className="w-full text-xs text-muted-foreground">{words.onlyNear}</p>}
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Reconstruction review={review} trackKey={meta.trackKey} time={time} drivers={meta.drivers} />
          <section className={card} aria-label={words.sequence}>
            <h2 className="text-lg font-semibold">{words.sequence}</h2>
            {review.steps.length === 0 && <p className="mt-2 text-sm text-muted-foreground">{words.nothingMeasured}</p>}
            <ol className="mt-2 text-sm">
              {review.steps.map((step, i) => (
                <li key={i}>
                  <button type="button" className={`flex w-full gap-3 rounded px-2 py-1 text-left hover:bg-secondary ${Math.abs(step.t - time) < 0.15 ? 'bg-secondary' : ''}`} onClick={() => scrub(step.t)}>
                    <span className="w-16 shrink-0 text-right tabular-nums text-muted-foreground">{signed(step.t)}</span>
                    <span>{fmt(words.steps[step.code], { car: carName(step.car), other: carName(step.other), a: number(step.a ?? 0) })}{extra(step)}</span>
                  </button>
                </li>
              ))}
            </ol>
            {usual && (
              <>
                <h3 className="mt-4 font-semibold">{words.usual}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{fmt(words.usualLaps, { n: number(usual.laps) })}</p>
                <ul className="mt-1 list-disc pl-5 text-sm">
                  {brakeChange !== null && <li>{Math.abs(usual.brakeMeters!) < 1.5 ? words.sameBrake : fmt(usual.brakeMeters! > 0 ? words.later : words.earlier, { distance: `${number(brakeChange)} ${DISTANCE_UNIT[units]}` })}</li>}
                  {speedChange !== null && <li>{speedChange === 0 ? words.sameSpeed : fmt(usual.speed! > 0 ? words.faster : words.slower, { speed: `${number(speedChange)} ${SPEED_UNIT[units]}` })}</li>}
                </ul>
              </>
            )}
          </section>
          <section className={card} aria-label={words.missing}>
            <h2 className="text-lg font-semibold">{words.missing}</h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{review.missing.map((m) => <li key={m}>{words.missingFacts[m]}</li>)}</ul>
          </section>
        </div>
        <div className="space-y-4">
          <section className={`${card} space-y-5`}>
            <LineChart {...chart} {...all} title={`${words.speeds} (${SPEED_UNIT[units]})`} format={(v) => number(Math.round(v))} floor={0}
              lines={lines.map((c) => ({ name: c.estimated ? fmt(words.estimated, { car: carName(c.car) }) : carName(c.car), color: c.car === review.subject ? SUBJECT : OTHER, values: c.speeds.map((v) => (v === null ? null : speedFromMetersPerSecond(v, units))) }))} />
            {other !== null && review.gapMeters.some((m) => m !== null) && (
              <div>
                <LineChart {...chart} {...all} title={`${words.gap} (${DISTANCE_UNIT[units]})`} format={(v) => number(Math.round(v))} middle={distanceFromMeters(OVERLAP_M, units)}
                  lines={[{ name: `${subject} – ${other}`, color: SUBJECT, values: review.gapMeters.map((m) => (m === null ? null : distanceFromMeters(m, units))) }]} />
                <p className="mt-1 text-xs text-muted-foreground">{fmt(words.gapHint, { car: subject })}</p>
              </div>
            )}
            {review.inputs && (
              <>
                <LineChart {...chart} {...own} title={words.throttle} format={percent} floor={0} top={100} lines={[{ name: subject, color: SUBJECT, values: input(3) }]} />
                <LineChart {...chart} {...own} title={words.brake} format={percent} floor={0} top={100} lines={[{ name: subject, color: SUBJECT, values: input(4) }]} />
                <LineChart {...chart} {...own} title={words.steering} format={turn} middle={0} lines={[{ name: subject, color: SUBJECT, values: input(5) }]} />
              </>
            )}
            <details className="text-sm">
              <summary className="cursor-pointer">{words.table}</summary>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-right tabular-nums">
                  <thead><tr className="border-b border-border text-xs text-muted-foreground">
                    <th className="p-1">{words.second}</th>{lines.map((c) => <th key={c.car} className="p-1">{carName(c.car)} ({SPEED_UNIT[units]})</th>)}
                    {other !== null && <th className="p-1">{words.gap} ({DISTANCE_UNIT[units]})</th>}{review.inputs && [words.throttle, words.brake, words.steering].map((w) => <th key={w} className="p-1">{w}</th>)}
                  </tr></thead>
                  <tbody>
                    {seconds.map((t) => {
                      const cell = (key: string, v: number | null, show: (v: number) => string) => <td key={key} className="p-1">{v === null ? '–' : show(v)}</td>;
                      return (
                        <tr key={t} className="border-b border-border/50">
                          <th className="p-1 font-normal">{signed(t)}</th>
                          {lines.map((c) => cell(String(c.car), at(c.speeds, low, review.step, t), (v) => number(speed(v))))}
                          {other !== null && cell('gap', at(review.gapMeters, low, review.step, t), (v) => number(Math.round(distanceFromMeters(v, units))))}
                          {review.inputs && [percent, percent, turn].map((show, i) => cell(`i${i}`, at(input(3 + i), own.from, own.step, t), show))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          </section>
        </div>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Opinion url={url} view={view} review={review} />
        <Viewpoints raceId={raceId} event={event} review={review} name={fmt(words.videoName, { time: clock(event.t - zero) })} />
      </div>
    </>
  );
}

const [W, H, TOP, BOTTOM] = [600, 108, 6, 4];
type Line = { name: string; color: string; values: (number | null)[] };
// Lines over the seconds round the incident, all moving one clock. middle: a scale either side of 0, shaded that far from it
function LineChart({ title, lines, from, step, time, low, high, onTime, signed, format, floor, top, middle }: {
  title: string; lines: Line[]; from: number; step: number; time: number; low: number; high: number; onTime: (t: number) => void; signed: (t: number) => string;
  format: (v: number) => string; floor?: number; top?: number; middle?: number;
}) {
  const values = lines.flatMap((l) => l.values).filter((v): v is number => v !== null);
  const reach = Math.max(1, middle ?? 0, ...values.map(Math.abs)) * 1.05;
  const [bottom, ceiling] = middle !== undefined ? [-reach, reach] : [floor ?? 0, top ?? Math.max(1, ...values) * 1.05];
  const x = (t: number) => ((t - low) / (high - low)) * W;
  const y = (v: number) => TOP + (1 - (v - bottom) / (ceiling - bottom)) * (H - TOP - BOTTOM);
  const paths = useMemo(
    () => lines.map((l) => {
      let pen = 'M';
      return l.values.map((v, i) => {
        if (v === null) {
          pen = 'M';
          return '';
        }
        const point = `${pen}${x(from + i * step).toFixed(1)},${y(v).toFixed(1)}`;
        pen = 'L';
        return point;
      }).join('');
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- x and y follow from these
    [lines, from, step, low, high, bottom, ceiling]
  );
  const now = (l: Line) => l.values[Math.round((time - from) / step)] ?? null;
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    onTime(low + ((e.clientX - box.left) / box.width) * (high - low));
  };
  const keys = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -0.2, ArrowRight: 0.2 }[e.key];
    if (!by) return;
    e.preventDefault();
    onTime(time + by);
  };
  return (
    <figure>
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 text-sm">
        <span className="font-semibold">{title}</span>
        <span className="flex flex-wrap gap-x-4">
          {lines.map((l) => {
            const v = now(l);
            return <span key={l.name} className="flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4" style={{ backgroundColor: l.color }} /><strong className="tabular-nums">{v === null ? '–' : format(v)}</strong><span className="text-xs text-muted-foreground">{l.name}</span></span>;
          })}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 w-full cursor-crosshair touch-pan-y" role="slider" tabIndex={0} aria-label={title} aria-valuemin={low} aria-valuemax={high} aria-valuenow={time}
        aria-valuetext={`${signed(time)}: ${lines.map((l) => `${l.name} ${now(l) === null ? '–' : format(now(l)!)}`).join(', ')}`}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); point(e); }} onPointerMove={(e) => { if (e.pointerType === 'mouse' || e.buttons) point(e); }} onKeyDown={keys}>
        {!!middle && <rect x={0} width={W} y={y(middle)} height={y(-middle) - y(middle)} fill="var(--chart-dot)" fillOpacity={0.25} />}
        {[bottom, middle !== undefined ? 0 : (bottom + ceiling) / 2, ceiling].map((v) => <line key={v} x1={0} x2={W} y1={y(v)} y2={y(v)} stroke={v === 0 ? 'var(--chart-axis)' : 'var(--chart-grid)'} />)}
        <line x1={x(0)} x2={x(0)} y1={TOP} y2={H - BOTTOM} stroke="var(--chart-dot)" strokeDasharray="3 3" />
        {paths.map((d, i) => <path key={i} d={d} fill="none" stroke={lines[i].color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
        <line x1={x(time)} x2={x(time)} y1={TOP} y2={H - BOTTOM} stroke="var(--foreground)" />
        {lines.map((l) => now(l) !== null && <circle key={l.name} cx={x(time)} cy={y(now(l)!)} r={4} fill={l.color} stroke="var(--card)" strokeWidth={2} />)}
      </svg>
      <div aria-hidden className="relative h-4 text-[11px] tabular-nums text-muted-foreground">
        {[-8, -4, 0, 4, 8].filter((t) => t >= low && t <= high).map((t) => <span key={t} className="absolute -translate-x-1/2" style={{ left: `${(x(t) / W) * 100}%` }}>{signed(t).replace(/[.,]0/, '')}</span>)}
      </div>
    </figure>
  );
}

// The part of the track it happened on, with every car near it at the chosen time
function Reconstruction({ review, trackKey, time, drivers }: { review: Review; trackKey: string | null; time: number; drivers: ReviewView['meta']['drivers'] }) {
  const { text, carName } = useRaceWords(drivers);
  const words = text.incident;
  const [track, setTrack] = useState<MapTrack | null | undefined>(undefined);
  useEffect(() => {
    let stale = false;
    void (trackKey ? send<{ track: MapTrack | null }>(`/api/live/outline?key=${encodeURIComponent(trackKey)}`) : Promise.resolve({ data: null })).then(({ data }) => {
      if (!stale) setTrack(data?.track ?? null);
    });
    return () => {
      stale = true;
    };
  }, [trackKey]);
  const exact = track?.outline && !track.approximate ? track.outline : null;
  const { stretch } = review;
  const shape = useMemo(() => {
    if (!exact || !stretch) return null;
    const { points } = planePoints(exact);
    const part = Array.from({ length: 101 }, (_, i) => pointAt(points, stretch.from + ((stretch.to - stretch.from) * i) / 100));
    const [xs, ys] = [part.map((p) => p[0]), part.map((p) => -p[1])];
    const [x, y, w, h] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    const u = Math.max(w, h * 1.4) / 100;
    return { points, x: x - 5 * u, y: y - 5 * u, w: w + 10 * u, h: h + 10 * u, u, path: pathBetween(points, stretch.from, stretch.to), whole: `${pathBetween(points, 0, 1)} Z` };
  }, [exact, stretch]);
  const k = (time + review.at - review.from) / review.step;
  const placeOf = (pcts: (number | null)[]) => {
    const [a, b] = [pcts[Math.floor(k)], pcts[Math.min(pcts.length - 1, Math.floor(k) + 1)]];
    if (a == null || b == null) return a ?? null;
    const d = b - a;
    return a + (d > 0.5 ? d - 1 : d < -0.5 ? d + 1 : d) * (k % 1);
  };
  const numbers = new Map(drivers.map((d) => [d.carIdx, d.carNumber]));
  const colorOf = (car: number) => (car === review.subject ? SUBJECT : car === review.other ? OTHER : 'var(--chart-dot)');
  return (
    <section className={card} aria-label={words.map}>
      <h2 className="text-lg font-semibold">{words.map}</h2>
      {shape && (
        <svg viewBox={`${shape.x} ${shape.y} ${shape.w} ${shape.h}`} className="mt-2 max-h-[26rem] w-full" role="img" aria-label={words.map}>
          <path d={shape.whole} fill="none" stroke="var(--chart-grid)" strokeWidth={5 * shape.u} strokeLinejoin="round" />
          <path d={shape.path} fill="none" stroke="var(--chart-axis)" strokeWidth={5 * shape.u} strokeLinejoin="round" strokeLinecap="round" />
          {[...review.cars].reverse().map((c) => {
            const pct = placeOf(c.pcts);
            if (pct === null) return null;
            const [x, y] = pointAt(shape.points, pct);
            const main = c.car === review.subject || c.car === review.other;
            const r = (main ? 2.4 : 1.8) * shape.u;
            return (
              <g key={c.car}>
                <circle cx={x} cy={-y} r={r} fill={colorOf(c.car)} stroke="var(--card)" strokeWidth={0.4 * shape.u}><title>{carName(c.car)}</title></circle>
                <text x={x} y={-y} dy="0.35em" textAnchor="middle" fontSize={r} fontWeight={700} fill="#fff">{numbers.get(c.car) ?? ''}</text>
              </g>
            );
          })}
        </svg>
      )}
      {track !== undefined && !shape && <p className="mt-2 text-sm text-muted-foreground">{words.noOutline}</p>}
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {review.cars.map((c) => <li key={c.car} className="flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-full" style={{ backgroundColor: colorOf(c.car) }} />{numbers.get(c.car) && `#${numbers.get(c.car)} `}{carName(c.car)}</li>)}
      </ul>
      <p className="mt-2 text-xs text-muted-foreground">{words.mapNote}</p>
    </section>
  );
}

// The review as a storyboard, which the collector films like any other
function Viewpoints({ raceId, event, review, name }: { raceId: string; event: ReviewView['event']; review: Review; name: string }) {
  const { text } = useRaceWords([]);
  const words = text.incident;
  const errorText = useErrorText();
  const offered = VIEWPOINTS.filter((v) => v !== 'other' || review.other !== null);
  const [off, setOff] = useState<Viewpoint[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const picked = offered.filter((v) => !off.includes(v));
  const save = async () => {
    const scenes = reviewScenes(event, review, picked);
    setBusy(true);
    setMessage(null);
    const { data, error, field: wrong } = await send<{ production: Production }>(`/api/race-director/races/${raceId}/productions`, 'POST', { name, options: reviewOptions(scenes), scenes });
    setBusy(false);
    setMessage(data ? { text: words.saved, bad: false } : { text: wrong === 'limit' ? text.highlights.limit : errorText(error)!, bad: true });
  };
  return (
    <section className={card} aria-label={words.video}>
      <h2 className="text-lg font-semibold">{words.video}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{words.videoIntro}</p>
      <div className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        {offered.map((v) => (
          <label key={v} className="flex items-center gap-2"><input type="checkbox" className="accent-[var(--primary)]" checked={!off.includes(v)} onChange={(e) => setOff(e.target.checked ? off.filter((o) => o !== v) : [...off, v])} />{words.viewpoints[v]}</label>
        ))}
      </div>
      <Button className="mt-3" disabled={busy || picked.length === 0} onClick={() => void save()}>{words.save}</Button>
      <p role="status" className={`mt-2 text-sm ${message?.bad ? 'text-bad-text' : ''}`}>{picked.length === 0 ? words.pickOne : message?.text}</p>
    </section>
  );
}

function Opinion({ url, view, review }: { url: string; view: ReviewView; review: Review }) {
  const { text, fmt, carName } = useRaceWords(view.meta.drivers);
  const words = text.incident;
  const errorText = useErrorText();
  const [written, setWritten] = useState<SavedAssessment | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = written ?? view.saved;
  const write = async () => {
    setBusy(true);
    setError(null);
    const { data, error: failed } = await send<{ saved: SavedAssessment }>(url, 'POST', { other: review.other });
    setBusy(false);
    if (data) setWritten(data.saved);
    else setError(failed);
  };
  const part = (key: Exclude<keyof Assessment, 'avoidableWhy'>, content: string | string[]) =>
    content.length > 0 && (
      <div key={key}><h3 className="font-semibold">{words.parts[key]}</h3>{typeof content === 'string' ? <p className="mt-1">{content}</p> : <ul className="mt-1 list-disc space-y-1 pl-5">{content.map((t, i) => <li key={i}>{t}</li>)}</ul>}</div>
    );
  const a = saved?.assessment;
  return (
    <section className={card} aria-label={words.ai}>
      <h2 className="text-lg font-semibold">{words.ai}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{words.aiIntro}</p>
      {a && (
        <div className="mt-3 space-y-3 text-sm" lang={saved.language}>
          <p className="rounded-md bg-secondary px-3 py-2">{words.notRuling}</p>
          {saved.outdated && <p className="text-muted-foreground">{words.outdated}</p>}
          {saved.other !== null && saved.other !== review.other && <p className="text-muted-foreground">{fmt(review.own ? words.anotherCar : words.anotherCarOnly, { car: carName(saved.other) })}</p>}
          {part('developed', a.developed)}
          {part('overlap', a.overlap)}
          {part('braking', a.braking)}
          {part('factors', a.factors)}
          {part('avoidable', [words.avoidable[a.avoidable], a.avoidableWhy].filter(Boolean).join('. '))}
          {part('alternatives', a.alternatives)}
          {part('advice', a.advice)}
          {part('doubts', a.doubts)}
        </div>
      )}
      {view.unavailable ? <p className="mt-3 text-sm">{view.unavailable === 'aiOff' ? words.aiOff : view.unavailable === 'assessmentOff' ? errorText('assessmentOff') : words.membership}</p> : <Button className="mt-3" variant={a ? 'outline' : 'default'} disabled={busy} onClick={() => void write()}>{busy ? words.writing : a ? words.again : words.write}</Button>}
      {error && <p role="alert" className="mt-2 text-sm text-bad-text">{errorText(error)}</p>}
    </section>
  );
}
