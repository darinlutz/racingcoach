'use client';

import { Check, Pause, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import { MAX_PER_SCENE, MAX_TEXT, placeScript, sceneKey, SCENES_A_CALL, SPEAKERS, type Segment, type Speaker } from '@/lib/raceDirector/commentary';
import type { CommentaryView } from '@/lib/raceDirector/commentaryStore';
import { sceneSeconds, type Scene } from '@/lib/raceDirector/highlights';
import { type RaceDriverInfo } from '@/lib/raceDirector/types';
import { card, field, send, useErrorText, useRaceWords } from './raceWords';

type Props = { url: string; scenes: Scene[]; drivers: RaceDriverInfo[] };

const same = (a: Segment, b: Segment | undefined) => b != null && a.text === b.text && (a.spoken ?? '') === (b.spoken ?? '') && a.speaker === b.speaker && a.intensity === b.intensity;

// The commentary of a saved storyboard: the Race Announcers write it, the driver changes what they like, and only then is
// it spoken. The collector mixes it into the video (docs/ai-race-director.md, Commentary)
export default function Commentary({ url, scenes, drivers }: Props) {
  const { plural } = useLanguage();
  const { text, fmt, number, nameOf } = useRaceWords(drivers);
  const words = text.commentary;
  const errorText = useErrorText();
  const ask = useConfirm();
  const [view, setView] = useState<CommentaryView | null>(null);
  const [lines, setLines] = useState<(Segment & { keep?: boolean })[]>([]);
  const [settings, setSettings] = useState({ enabled: true, color: true, reporter: true });
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null); // what it's doing, in words
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  const take = (next: CommentaryView) => {
    setView(next);
    setLines(next.segments);
    setSettings({ enabled: next.enabled, color: next.color, reporter: next.reporter });
    setDirty(false);
  };
  useEffect(() => {
    let stale = false;
    void send<{ commentary: CommentaryView }>(url).then(({ data }) => {
      if (stale || !data) return;
      setView(data.commentary);
      setLines(data.commentary.segments);
      setSettings({ enabled: data.commentary.enabled, color: data.commentary.color, reporter: data.commentary.reporter });
    });
    return () => {
      stale = true;
      audio.current?.pause();
    };
  }, [url]);
  if (!view) return null;

  const failed = (code: string | null) => setMessage({ text: errorText(code)!, bad: true });
  const change = (next: typeof lines) => {
    setLines(next);
    setDirty(true);
    setMessage(null);
  };
  const edit = (id: string, part: Partial<Segment & { keep: boolean }>) => change(lines.map((l) => (l.id === id ? { ...l, ...part } : l)));
  const choose = (part: Partial<typeof settings>) => {
    setSettings({ ...settings, ...part });
    setDirty(true);
  };

  // Everything below works on the script as saved, so what's on the page is saved first. Answers false when it couldn't be
  const save = async (): Promise<boolean> => {
    if (!dirty) return true;
    const { data, error, field: wrong } = await send<{ commentary: CommentaryView }>(url, 'PUT', { ...settings, segments: lines, revision: view.revision });
    if (data) take(data.commentary);
    else setMessage({ text: wrong === 'text' ? fmt(words.badText, { n: number(MAX_TEXT) }) : errorText(error === 'stale' ? 'staleCommentary' : error)!, bad: true });
    return data !== null;
  };
  const work = async (what: string, run: () => Promise<boolean>, done: string) => {
    setBusy(what);
    setMessage(null);
    if ((await save()) && (await run())) setMessage({ text: done, bad: false });
    setBusy(null);
  };
  const ask1 = async (path: string, body?: unknown) => {
    const { data, error } = await send<{ commentary: CommentaryView; left?: number }>(`${url}${path}`, 'POST', body ?? {});
    if (data) take(data.commentary);
    else failed(error);
    return data;
  };

  const writeAll = async () => {
    if (lines.length > 0 && !(await ask.confirm({ message: words.writeConfirm, tone: 'primary' }))) return;
    await work(words.writing, async () => {
      for (let i = 0; i < scenes.length; i += SCENES_A_CALL) {
        setBusy(`${words.writing} ${number(Math.round((i / scenes.length) * 100))}%`);
        if (!(await ask1('', { scenes: scenes.slice(i, i + SCENES_A_CALL).map((s) => s.id), fresh: i === 0 }))) return false;
      }
      return true;
    }, words.writtenNow);
  };
  const writeScene = (scene: Scene) => work(words.writing, async () => !!(await ask1('', { scenes: [scene.id] })), words.writtenNow);
  const writeLine = (id: string, seconds?: number) => work(words.writing, async () => !!(await ask1('', { line: id, seconds })), words.writtenNow);
  const speak = () =>
    work(words.speaking, async () => {
      for (let left = Infinity; left > 0; ) {
        const data = await ask1('/voices');
        // The same number left twice: those lines fail
        if (!data || (data.left ?? 0) >= left) return false;
        left = data.left ?? 0;
        if (left > 0) setBusy(`${words.speaking} ${plural(left, words.lines)}`);
      }
      return true;
    }, words.spokenNow);
  const listen = (id: string) => {
    audio.current?.pause();
    const clip = view.voices[id];
    if (playing === id || !clip) return setPlaying(null);
    audio.current = new Audio(`/api/race-director/speech/${clip.id}`);
    audio.current.onended = () => setPlaying(null);
    audio.current.onerror = () => {
      setPlaying(null);
      failed('failed');
    };
    setPlaying(id);
    void audio.current.play().catch(() => setPlaying(null));
  };
  const add = (scene: Scene) => {
    let n = 1;
    while (lines.some((l) => l.id === `${scene.id}-m${n}`)) n++;
    const after = placed.filter((p) => p.scene === scene.id && !p.problem).reduce((end, p) => Math.max(end, p.at + p.seconds + 0.6), 0.6);
    change([...lines, { id: `${scene.id}-m${n}`, scene: scene.id, key: sceneKey(scene), speaker: 'lead', text: '', spoken: null, at: Math.round(Math.min(after, Math.max(0.6, sceneSeconds(scene) - 2)) * 10) / 10, intensity: 3, edited: true }]);
  };

  const asSaved = new Map(view.segments.map((s) => [s.id, s]));
  const voiced = new Map(lines.filter((l) => view.voices[l.id] && same(l, asSaved.get(l.id))).map((l) => [l.id, view.voices[l.id].seconds]));
  const placed = placeScript(scenes, lines.map((l) => (l.keep || !asSaved.has(l.id) || !same(l, asSaved.get(l.id)) ? { ...l, key: sceneKey(scenes.find((s) => s.id === l.scene) ?? scenes[0]) } : l)), voiced);
  const at = new Map(placed.map((p) => [p.id, p]));
  const gone = lines.filter((l) => !scenes.some((s) => s.id === l.scene));
  const silent = placed.filter((p) => !p.measured && p.problem !== 'sceneGone' && p.problem !== 'sceneChanged').length;
  const spoken = placed.filter((p) => !p.problem).reduce((n, p) => n + p.seconds, 0);
  const total = scenes.reduce((n, s) => n + sceneSeconds(s), 0);
  const speakers = SPEAKERS.filter((s) => s !== 'reporter' || view.reporterName);
  const idle = busy === null;
  const can = idle && view.unavailable === null;
  const toggle = (label: string, key: keyof typeof settings) => (
    <label className="flex items-center gap-2"><input type="checkbox" className="accent-[var(--primary)]" checked={settings[key]} disabled={!idle} onChange={(e) => choose({ [key]: e.target.checked })} />{label}</label>
  );

  const line = (l: Segment) => {
    const p = at.get(l.id);
    const label = `${words.speakers[l.speaker]}, ${fmt(words.at, { n: number(p?.at ?? l.at) })}`;
    return (
      <li key={l.id} className="rounded-md bg-secondary p-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select aria-label={words.speaker} className={`${field} w-auto py-1`} value={l.speaker} disabled={!idle} onChange={(e) => edit(l.id, { speaker: e.target.value as Speaker })}>
            {(speakers.includes(l.speaker) ? speakers : SPEAKERS).map((s) => <option key={s} value={s}>{words.speakers[s]}</option>)}
          </select>
          <label className="flex items-center gap-1 text-muted-foreground">{words.startsAt}
            <input type="number" min={0} step={0.5} className={`${field} w-20 py-1 text-foreground`} value={l.at} disabled={!idle} onChange={(e) => e.target.value !== '' && edit(l.id, { at: Math.max(0, Number(e.target.value)) })} />
          </label>
          {p && <span className="text-muted-foreground tabular-nums">{fmt(p.measured ? words.seconds : words.about, { n: number(Math.round(p.seconds * 10) / 10) })}</span>}
          <span className="ml-auto flex items-center">
            {voiced.has(l.id) && <Button variant="ghost" size="icon" title={words.listen} aria-label={`${words.listen}: ${label}`} onClick={() => listen(l.id)}>{playing === l.id ? <Pause /> : <Play />}</Button>}
            {l.text && p?.problem !== 'sceneGone' && <Button variant="ghost" size="icon" title={words.again} aria-label={`${words.again}: ${label}`} disabled={!can} onClick={() => void writeLine(l.id)}><RefreshCw /></Button>}
            <Button variant="ghost" size="icon" title={words.remove} aria-label={`${words.remove}: ${label}`} disabled={!idle} onClick={() => change(lines.filter((x) => x.id !== l.id))}><Trash2 /></Button>
          </span>
        </div>
        <textarea aria-label={fmt(words.textOf, { who: label })} rows={2} maxLength={MAX_TEXT} className={`${field} mt-2`} value={l.text} disabled={!idle} onChange={(e) => edit(l.id, { text: e.target.value, spoken: null })} />
        <details className="mt-1 text-xs text-muted-foreground">
          <summary className="cursor-pointer">{words.saidAs}</summary>
          <textarea aria-label={words.saidAs} rows={2} maxLength={MAX_TEXT} placeholder={l.text} className={`${field} mt-1 text-foreground`} value={l.spoken ?? ''} disabled={!idle} onChange={(e) => edit(l.id, { spoken: e.target.value || null })} />
        </details>
        {p?.problem === 'tooLong' && (
          <p className="mt-1 text-xs text-bad-text">{fmt(words.tooLong, { n: number(p.over) })}{' '}
            <button type="button" className="underline disabled:opacity-50" disabled={!can} onClick={() => void writeLine(l.id, Math.max(1.5, Math.round((p.seconds - p.over) * 9) / 10))}>{words.shorten}</button>
          </p>
        )}
        {p?.problem === 'sceneChanged' && (
          <p className="mt-1 text-xs text-bad-text">{words.sceneChanged}{' '}
            <button type="button" className="inline-flex items-center gap-1 underline disabled:opacity-50" disabled={!idle} onClick={() => edit(l.id, { keep: true })}><Check className="size-3" />{words.keep}</button>
          </p>
        )}
      </li>
    );
  };

  return (
    <section className={`${card} mt-4`} aria-label={words.title}>
      <h2 className="text-lg font-semibold">{words.title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{words.intro}</p>
      {view.unavailable && <p className="mt-2 rounded-md bg-secondary px-3 py-2 text-sm">{errorText(view.unavailable)}</p>}
      {!view.unavailable && view.voicesOff && <p className="mt-2 rounded-md bg-secondary px-3 py-2 text-sm">{errorText('voicesOff')}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        {toggle(words.enabled, 'enabled')}
        {toggle(words.useColor, 'color')}
        {view.reporterName && toggle(words.useReporter, 'reporter')}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2" aria-live="polite">
        <Button size="sm" variant={lines.length > 0 ? 'outline' : 'default'} disabled={!can} onClick={() => void writeAll()}>{lines.length > 0 ? words.writeAgain : words.write}</Button>
        {lines.length > 0 && <Button size="sm" disabled={!can || view.voicesOff || silent === 0} onClick={() => void speak()}>{words.speak}</Button>}
        <Button size="sm" variant="outline" disabled={!idle || !dirty} onClick={() => void work(words.saving, async () => true, words.saved)}>{words.save}</Button>
        <span className="text-xs text-muted-foreground">
          {busy ?? (lines.length > 0 ? `${plural(lines.length, words.lines)} · ${fmt(words.spokenShare, { pct: number(Math.round((spoken / Math.max(1, total)) * 100)) })}${silent > 0 ? ` · ${plural(silent, words.noVoice)}` : ''}${dirty ? ` · ${text.highlights.unsaved}` : ''}` : '')}
        </span>
      </div>
      {message && <p role={message.bad ? 'alert' : 'status'} className={`mt-2 text-sm ${message.bad ? 'text-bad-text' : 'text-positive'}`}>{message.text}</p>}
      {lines.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{words.checkIt}</p>}
      <ol className="mt-3 space-y-3">
        {scenes.map((scene, i) => {
          const own = lines.filter((l) => l.scene === scene.id).sort((a, b) => a.at - b.at);
          const n = number(i + 1);
          return (
            <li key={scene.id} className="rounded-lg border border-border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <strong className="mr-auto">{fmt(text.highlights.scene, { n })}: {nameOf(scene.type)} <span className="font-normal text-muted-foreground">({fmt(text.highlights.lasts, { n: number(Math.round(sceneSeconds(scene))) })}{scene.replay ? `, ${text.highlights.replay}` : ''})</span></strong>
                <Button variant="ghost" size="sm" aria-label={`${words.writeScene}: ${fmt(text.highlights.scene, { n })}`} disabled={!can} onClick={() => void writeScene(scene)}><RefreshCw /> {words.writeScene}</Button>
                <Button variant="ghost" size="sm" aria-label={`${words.add}: ${fmt(text.highlights.scene, { n })}`} disabled={!idle || own.length >= MAX_PER_SCENE} onClick={() => add(scene)}><Plus /> {words.add}</Button>
              </div>
              {own.length === 0 ? <p className="mt-1 text-xs text-muted-foreground">{words.engines}</p> : <ul className="mt-2 space-y-2">{own.map(line)}</ul>}
            </li>
          );
        })}
      </ol>
      {gone.length > 0 && (
        <div className="mt-3 rounded-lg border border-border p-3 text-sm">
          <strong>{words.sceneGone}</strong>
          <ul className="mt-2 space-y-2">{gone.map(line)}</ul>
        </div>
      )}
    </section>
  );
}
