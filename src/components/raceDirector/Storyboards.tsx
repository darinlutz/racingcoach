'use client';

import { ArrowDown, ArrowUp, Crosshair, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import LocalTime from '@/components/LocalTime';
import type { ViewEvent } from '@/lib/raceDirector/edits';
import {
  DEFAULT_LENGTHS, INCLUDES, optionsFor, PLAY_SPEEDS, PRESETS, sceneSeconds, TARGET_SECONDS, totalSeconds, type ClipLengths, type HighlightOptions, type Scene, type Storyboard,
} from '@/lib/raceDirector/highlights';
import type { Production } from '@/lib/raceDirector/store';
import { CAMERA_KINDS, type CameraKind, type RaceDriverInfo } from '@/lib/raceDirector/types';
import Commentary from './Commentary';
import { card, clock, EventIcon, field, send, useErrorText, useRaceWords } from './raceWords';

type Props = { raceId: string; events: ViewEvent[]; drivers: RaceDriverInfo[]; me: number | null; zero: number; onShow: (time: number, event: string | null) => void };

// Plans a highlight video: the kind and choices, the scenes the rules pick for them, and the driver's own changes.
// Making the video isn't offered: that needs iRacing's replay (docs/ai-race-director.md)
export default function Storyboards({ raceId, events, drivers, me, zero, onShow }: Props) {
  const { plural } = useLanguage();
  const { text, fmt, number, share, carName, nameOf } = useRaceWords(drivers);
  const words = text.highlights;
  const errorText = useErrorText();
  const ask = useConfirm();
  const url = `/api/race-director/races/${raceId}`;
  const [longest, setLongest] = useState<number>(TARGET_SECONDS.max);
  const [options, setOptions] = useState<HighlightOptions>(() => ({ ...optionsFor(me == null ? 'fullRace' : 'myRace') }));
  const [scenes, setScenes] = useState<Scene[] | null>(null);
  const [left, setLeft] = useState(0);
  const [open, setOpen] = useState<Production | null>(null); // the saved one being changed
  const [name, setName] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState<Production[] | null>(null);
  const [busy, setBusy] = useState<'plan' | 'save' | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const byId = new Map(events.map((e) => [e.id, e]));
  const classes = [...new Map(drivers.filter((d) => d.classId != null).map((d) => [d.classId!, d.className ?? String(d.classId)]))];

  useEffect(() => {
    let stale = false;
    void send<{ productions: Production[]; maxSeconds: number }>(`${url}/productions`).then(({ data }) => {
      if (stale || !data) return;
      setSaved(data.productions);
      setLongest(data.maxSeconds);
      // A longer choice than an Admin allows would only be refused
      setOptions((now) => (now.targetSeconds > data.maxSeconds ? { ...now, targetSeconds: data.maxSeconds } : now));
    });
    return () => {
      stale = true;
    };
  }, [url]);

  const failed = (code: string | null, wrong: string | null) => setMessage({ text: wrong === 'limit' ? words.limit : errorText(code)!, bad: true });
  const set = (change: Partial<HighlightOptions>) => setOptions({ ...options, ...change });
  const pick = (preset: (typeof PRESETS)[number]) => setOptions({ ...optionsFor(preset), targetSeconds: Math.min(optionsFor(preset).targetSeconds, longest), driver: options.driver, classId: options.classId });
  const edit = (next: Scene[]) => {
    setScenes(next);
    setDirty(true);
    setMessage(null);
  };
  const change = (i: number, part: Partial<Scene>) => edit(scenes!.map((s, k) => (k === i ? { ...s, ...part } : s)));
  const move = (i: number, by: number) => {
    const next = [...scenes!];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    edit(next);
  };
  const newId = (list: Scene[]) => `s${Math.max(0, ...list.map((s) => Number(s.id.slice(1)) || 0)) + 1}`;

  const plan = async () => {
    if (dirty && scenes?.length && !(await ask.confirm({ message: words.replaceConfirm, tone: 'primary' }))) return;
    setBusy('plan');
    setMessage(null);
    const { data, error, field: wrong } = await send<{ storyboard: Storyboard }>(`${url}/storyboard`, 'POST', options);
    setBusy(null);
    if (!data) return failed(error, wrong);
    setScenes(data.storyboard.scenes);
    setLeft(data.storyboard.left);
    setDirty(data.storyboard.scenes.length > 0);
    if (!name) setName(text.presets[options.preset].name);
  };
  const save = async (asNew: boolean) => {
    setBusy('save');
    setMessage(null);
    const target = asNew ? null : open;
    const { data, error, field: wrong } = await send<{ production: Production }>(`${url}/productions${target ? `/${target.id}` : ''}`, target ? 'PUT' : 'POST', { name, options, scenes, revision: target?.revision });
    setBusy(null);
    if (!data) return failed(error, wrong);
    setOpen(data.production);
    setDirty(false);
    setSaved([data.production, ...(saved ?? []).filter((p) => p.id !== data.production.id)]);
    setMessage({ text: words.savedNow, bad: false });
  };
  const show = async (production: Production) => {
    if (dirty && !(await ask.confirm({ message: words.replaceConfirm, tone: 'primary' }))) return;
    setOpen(production);
    setOptions(production.options);
    setScenes(production.scenes);
    setName(production.name);
    setLeft(0);
    setDirty(false);
    setMessage(null);
  };
  const remove = async (production: Production) => {
    if (!(await ask.confirm({ message: fmt(words.deleteConfirm, { name: production.name }), action: 'delete' }))) return;
    const { data, error, field: wrong } = await send(`${url}/productions/${production.id}`, 'DELETE');
    if (!data && error !== 'notFound') return failed(error, wrong);
    setSaved((saved ?? []).filter((p) => p.id !== production.id));
    if (open?.id === production.id) {
      setOpen(null);
      setDirty(true);
    }
  };

  const check = (label: string, on: boolean, onChange: (on: boolean) => void) => (
    <label key={label} className="flex items-center gap-2"><input type="checkbox" className="accent-[var(--primary)]" checked={on} onChange={(e) => onChange(e.target.checked)} />{label}</label>
  );
  const driversList = drivers.map((d) => <option key={d.carIdx} value={d.carIdx}>{carName(d.carIdx)}</option>);

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <section className={card} aria-label={words.title}>
        <h2 className="text-lg font-semibold">{words.title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{words.intro}</p>
        <p className="mt-2 rounded-md bg-secondary px-3 py-2 text-xs text-muted-foreground">{words.makeIt}</p>
        <div className="mt-4 space-y-3 text-sm">
          <label className="block">{words.preset}
            <select className={`${field} mt-1`} value={options.preset} onChange={(e) => pick(e.target.value as (typeof PRESETS)[number])}>
              {options.preset === 'incidentReview' && <option value="incidentReview" disabled>{text.presets.incidentReview.name}</option>}
              {PRESETS.map((p) => <option key={p} value={p}>{text.presets[p].name}</option>)}
            </select>
            <span className="text-xs text-muted-foreground">{text.presets[options.preset].about}</span>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>{words.length}<input type="number" min={TARGET_SECONDS.min} max={longest} step={5} className={`${field} mt-1`} value={options.targetSeconds || ''} onChange={(e) => set({ targetSeconds: Number(e.target.value) })} />{longest < TARGET_SECONDS.max && <span className="text-xs text-muted-foreground">{fmt(words.most, { n: clock(longest) })}</span>}</label>
            <label>{words.scope}
              <select className={`${field} mt-1`} value={options.scope} onChange={(e) => set({ scope: e.target.value as HighlightOptions['scope'] })}><option value="mine">{words.mine}</option><option value="field">{words.field}</option></select>
            </label>
            {options.scope === 'mine' && (
              <label>{words.driver}
                <select className={`${field} mt-1`} value={options.driver ?? me ?? ''} onChange={(e) => set({ driver: e.target.value === '' || Number(e.target.value) === me ? null : Number(e.target.value) })}>
                  {me == null && <option value="">{text.none}</option>}{driversList}
                </select>
              </label>
            )}
            {classes.length > 1 && (
              <label>{words.carClass}
                <select className={`${field} mt-1`} value={options.classId ?? ''} onChange={(e) => set({ classId: e.target.value === '' ? null : Number(e.target.value) })}>
                  <option value="">{words.allClasses}</option>{classes.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
            )}
          </div>
          <fieldset><legend className="mb-1 font-medium">{words.include}</legend>
            <div className="grid grid-cols-2 gap-1">{INCLUDES.map((i) => check(text.includes[i], options.include.includes(i), (on) => set({ include: on ? [...options.include, i] : options.include.filter((x) => x !== i) })))}</div>
          </fieldset>
          <div className="space-y-1">
            {check(words.slowMotion, options.slowMotion, (slowMotion) => set({ slowMotion }))}
            {check(words.angles, options.alternateAngles, (alternateAngles) => set({ alternateAngles }))}
          </div>
          <label className="block">{words.confidence} <strong>{share(options.minConfidence)}</strong>
            <input type="range" min={0} max={0.95} step={0.05} className="mt-1 w-full accent-[var(--primary)]" value={options.minConfidence} onChange={(e) => set({ minConfidence: Number(e.target.value) })} />
          </label>
          <details>
            <summary className="cursor-pointer font-medium">{words.lengths}</summary>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
              {(Object.keys(DEFAULT_LENGTHS) as (keyof ClipLengths)[]).map((key) => (
                <label key={key}>{words.clip[key]}<input type="number" min={0} max={key === 'battleMax' ? 180 : 60} className={`${field} mt-1`} value={options.lengths[key]} onChange={(e) => set({ lengths: { ...options.lengths, [key]: Number(e.target.value) } })} /></label>
              ))}
            </div>
          </details>
          <Button disabled={busy !== null || options.preset === 'incidentReview'} onClick={() => void plan()}>{busy === 'plan' ? words.planning : words.plan}</Button>
        </div>
        <h3 className="mt-6 border-t border-border pt-4 font-semibold">{words.saved}</h3>
        {saved?.length === 0 && <p className="mt-1 text-sm text-muted-foreground">{words.noSaved}</p>}
        <ul className="mt-2 divide-y divide-border">
          {(saved ?? []).map((p) => (
            <li key={p.id} className="flex items-center gap-2 py-2 text-sm">
              <span className="min-w-0 flex-1"><strong className="block truncate">{p.name}</strong><span className="text-xs text-muted-foreground">{plural(p.scenes.length, words.scenes)} · {clock(totalSeconds(p.scenes))} · {words.updated} <LocalTime iso={p.updatedAt} format="relative" /></span></span>
              <Button variant={open?.id === p.id ? 'default' : 'outline'} size="sm" onClick={() => void show(p)}>{words.open}</Button>
              <Button variant="ghost" size="icon" aria-label={`${words.delete}: ${p.name}`} title={words.delete} onClick={() => void remove(p)}><Trash2 /></Button>
            </li>
          ))}
        </ul>
      </section>

      <section className={card} aria-live="polite">
        {message && <p role={message.bad ? 'alert' : 'status'} className={`mb-3 text-sm ${message.bad ? 'text-bad-text' : 'text-positive'}`}>{message.text}</p>}
        {scenes === null ? <p className="text-sm text-muted-foreground">{text.presets[options.preset].about}</p> : (
          <>
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <p className="mr-auto font-semibold tabular-nums">
                {fmt(words.result, { scenes: plural(scenes.length, words.scenes), length: clock(totalSeconds(scenes)) })}
                {left > 0 && <span className="ml-2 text-xs font-normal text-muted-foreground">{plural(left, words.leftOut)}</span>}
                {dirty && <span className="ml-2 text-xs font-normal text-muted-foreground">{words.unsaved}</span>}
              </p>
              <label className="text-xs text-muted-foreground">{words.name}<input className={`${field} mt-1 w-52 text-foreground`} maxLength={120} value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} /></label>
              {open && <Button size="sm" disabled={busy !== null || !dirty || !name.trim()} onClick={() => void save(false)}>{words.saveChanges}</Button>}
              <Button size="sm" variant={open ? 'outline' : 'default'} disabled={busy !== null || !name.trim() || scenes.length === 0} onClick={() => void save(true)}>{open ? words.saveAsNew : words.save}</Button>
            </div>
            {scenes.length === 0 && <p className="text-sm text-muted-foreground">{words.empty}</p>}
            <ol className="space-y-2">
              {scenes.map((scene, i) => {
                const n = i + 1;
                return (
                  <li key={scene.id} className="rounded-lg border border-border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <EventIcon event={byId.get(scene.events[0]) ?? { type: scene.type, subtype: null, car: null, others: [] }} me={me} />
                      <strong>{fmt(words.scene, { n: number(n) })}: {nameOf(scene.type)}</strong>
                      {scene.replay && <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-semibold">{words.replay}</span>}
                      <span className="mr-auto text-xs text-muted-foreground tabular-nums">{clock(scene.start - zero)} · {fmt(words.lasts, { n: number(Math.round(sceneSeconds(scene) * 10) / 10) })}</span>
                      <Button variant="ghost" size="icon" title={fmt(words.show, { n })} aria-label={fmt(words.show, { n })} onClick={() => onShow(scene.start, scene.events[0] ?? null)}><Crosshair /></Button>
                      <Button variant="ghost" size="icon" title={fmt(words.up, { n })} aria-label={fmt(words.up, { n })} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                      <Button variant="ghost" size="icon" title={fmt(words.down, { n })} aria-label={fmt(words.down, { n })} disabled={i === scenes.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                      <Button variant="ghost" size="icon" title={fmt(words.remove, { n })} aria-label={fmt(words.remove, { n })} onClick={() => edit(scenes.filter((_, k) => k !== i))}><Trash2 /></Button>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-muted-foreground sm:grid-cols-5">
                      {(['start', 'end'] as const).map((key) => (
                        <label key={key}>{key === 'start' ? words.from : words.to} (s)
                          <input type="number" step={0.5} className={`${field} mt-1 text-foreground`} value={Math.round((scene[key] - zero) * 10) / 10} onChange={(e) => e.target.value !== '' && change(i, { [key]: Math.round((Number(e.target.value) + zero) * 10) / 10 })} />
                        </label>
                      ))}
                      <label>{words.camera}<select className={`${field} mt-1 text-foreground`} value={scene.camera} onChange={(e) => change(i, { camera: e.target.value as CameraKind })}>{CAMERA_KINDS.map((c) => <option key={c} value={c}>{text.cameras[c]}</option>)}</select></label>
                      <label>{words.follow}<select className={`${field} mt-1 text-foreground`} value={scene.car ?? ''} onChange={(e) => change(i, { car: e.target.value === '' ? null : Number(e.target.value) })}><option value="">{words.nobody}</option>{driversList}</select></label>
                      <label>{words.speed}<select className={`${field} mt-1 text-foreground`} value={scene.speed} onChange={(e) => change(i, { speed: Number(e.target.value) })}>{PLAY_SPEEDS.map((s) => <option key={s} value={s}>{number(s)}×</option>)}</select></label>
                    </div>
                  </li>
                );
              })}
            </ol>
            <label className="mt-3 block text-sm">{words.addScene}
              <select
                className={`${field} mt-1`} value=""
                onChange={(e) => {
                  const event = byId.get(e.target.value);
                  if (event) edit([...scenes, { id: newId(scenes), events: [event.id], type: event.type, start: event.clip.start, end: event.clip.end, car: event.edits.preferredCar ?? event.car, camera: event.clip.camera, speed: 1, replay: false }]);
                }}
              >
                <option value="">{words.pickEvent}</option>
                {events.filter((e) => e.importance >= 20 || e.custom || e.edits.bookmarked || e.involvesUser).map((e) => <option key={e.id} value={e.id}>{clock(e.t - zero)} {nameOf(e.type)}{e.car != null ? `: ${carName(e.car)}` : ''}</option>)}
              </select>
            </label>
          </>
        )}
        {open && !dirty && open.scenes.length > 0 ? <Commentary key={open.id} url={`${url}/productions/${open.id}/commentary`} scenes={open.scenes} drivers={drivers} /> : (
          // Said rather than left out: nobody looks for what they can't see
          <section className={`${card} mt-4`} aria-label={text.commentary.title}>
            <h2 className="text-lg font-semibold">{text.commentary.title}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{text.commentary.saveFirst}</p>
          </section>
        )}
      </section>
    </div>
  );
}
