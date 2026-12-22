'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft, ChevronRight, Captions, CaptionsOff, Maximize, Minimize, Pause, Play, Repeat, RotateCcw, SkipBack, SkipForward, X,
} from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { LANGUAGE_LOCALES } from '@/lib/i18n/languages';
import { frameAtDistance, frameAtTime } from '@/lib/visualCoaching/align';
import type { Evidence } from '@/lib/visualCoaching/evidence';
import type { LessonAction } from '@/lib/visualCoaching/lessonSchema';
import { unpackSegment, type LessonPayload } from '@/lib/visualCoaching/payload';
import { fill, formatEvidence, formatters, placeDifference } from '@/lib/visualCoaching/format';
import {
  PLAYBACK_RATES, PlaybackClock, lessonStateAt, nextChapterStart, previousChapterStart, type LessonState,
} from '@/lib/visualCoaching/timeline';
import CornerMap from './CornerMap';
import SteeringWheels from './SteeringWheels';
import TelemetryCharts from './TelemetryCharts';
import { COLORS, DEFAULT_LAYERS, type FrameListener, type Layers, type RenderFrame } from './playerTypes';

const clockText = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// What React re-renders for: the parts of the lesson's state that last more than a frame
type Shown = { chapterIndex: number; layout: LessonState['layout']; overlays: LessonAction[]; caption: string | null; mode: 'distance' | 'time'; holding: boolean; playing: boolean };
const overlayKey = (o: LessonAction[]) => o.map((a) => `${a.type}:${a.startMs}`).join('|');

// The Visual Lesson Player (docs/visual-coaching.md): a lesson definition played on one master clock (PlaybackClock),
// every panel moved from the same RenderFrame each animation frame, so the cars, wheels, charts and captions can't
// drift apart whatever the speed, seeking or stepping
export default function VisualLessonPlayer({ payload, onClose }: { payload: LessonPayload; onClose: () => void }) {
  const { t, language } = useLanguage();
  const text = t.visualCoaching;
  const units = useUnits();
  const f = useMemo(() => formatters(units, LANGUAGE_LOCALES[language]), [units, language]);
  const { definition: def, evidence } = payload;
  const driver = useMemo(() => unpackSegment(payload.segments.driver), [payload]);
  const reference = useMemo(() => unpackSegment(payload.segments.reference), [payload]);

  const clock = useMemo(() => new PlaybackClock(def.durationMs), [def.durationMs]);
  const listeners = useRef(new Set<FrameListener>());
  const subscribe = useCallback((listener: FrameListener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const [shown, setShown] = useState<Shown>(() => {
    const s = lessonStateAt(def, 0);
    return { chapterIndex: s.chapterIndex, layout: s.layout, overlays: s.overlays, caption: s.caption?.text ?? null, mode: s.cursor.mode, holding: s.holding, playing: false };
  });
  const [rate, setRate] = useState(1);
  const [loopChapter, setLoopChapter] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [layers, setLayers] = useState<Layers>(DEFAULT_LAYERS);
  const [fullscreen, setFullscreen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const scrubber = useRef<HTMLInputElement>(null);
  const timeLabel = useRef<HTMLSpanElement>(null);
  const shownRef = useRef(shown);

  // One frame: the lesson's state at the clock's time, each car's place for it, pushed to every panel
  const render = useCallback(() => {
    const ms = clock.time();
    const state = lessonStateAt(def, ms);
    const { mode, value } = state.cursor;
    const frame: RenderFrame = {
      ms,
      state,
      driver: mode === 'distance' ? frameAtDistance(driver, value) : frameAtTime(driver, value),
      reference: mode === 'distance' ? frameAtDistance(reference, value) : frameAtTime(reference, value),
    };
    for (const listener of listeners.current) listener(frame);
    if (scrubber.current && document.activeElement !== scrubber.current) scrubber.current.value = String(Math.round(ms));
    if (timeLabel.current) timeLabel.current.textContent = `${clockText(ms)} / ${clockText(def.durationMs)}`;
    const prev = shownRef.current;
    const next: Shown = {
      chapterIndex: state.chapterIndex,
      layout: state.layout,
      overlays: state.overlays,
      caption: state.caption?.text ?? null,
      mode: state.cursor.mode,
      holding: state.holding,
      playing: clock.playing,
    };
    if (
      prev.chapterIndex !== next.chapterIndex || prev.layout !== next.layout || prev.caption !== next.caption || prev.mode !== next.mode ||
      prev.holding !== next.holding || prev.playing !== next.playing || overlayKey(prev.overlays) !== overlayKey(next.overlays)
    ) {
      shownRef.current = next;
      setShown(next);
    }
  }, [clock, def, driver, reference]);

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      render();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [render]);

  // Loop chapter follows the chapter being played
  useEffect(() => {
    const c = def.chapters[shown.chapterIndex];
    clock.setLoop(loopChapter && c ? { startMs: c.startMs, endMs: c.endMs } : null);
  }, [loopChapter, shown.chapterIndex, def.chapters, clock]);

  const seek = useCallback((ms: number) => clock.seek(ms), [clock]);
  const controls = useMemo(
    () => ({
      toggle: () => clock.toggle(),
      restart: () => {
        clock.seek(0);
        clock.play();
      },
      previous: () => clock.seek(previousChapterStart(def.chapters, clock.time())),
      next: () => clock.seek(nextChapterStart(def.chapters, clock.time(), def.durationMs)),
      step: (frames: number) => clock.step(frames),
    }),
    [clock, def]
  );

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.current?.requestFullscreen?.();
  }, []);
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === root.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // Keyboard shortcuts while the player is open, except while typing in a box
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'SELECT' || (el.tagName === 'INPUT' && (el as HTMLInputElement).type !== 'range') || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const keys: Record<string, () => void> = {
        ' ': controls.toggle,
        k: controls.toggle,
        ArrowLeft: () => controls.step(-1),
        ArrowRight: () => controls.step(1),
        '[': controls.previous,
        ']': controls.next,
        f: toggleFullscreen,
        c: () => setCaptions((v) => !v),
        r: controls.restart,
        Escape: () => (document.fullscreenElement ? undefined : onClose()),
      };
      const action = keys[e.key] ?? keys[e.key.toLowerCase()];
      if (!action) return;
      e.preventDefault();
      action();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [controls, toggleFullscreen, onClose]);

  // Nothing starts by itself (browsers' autoplay rules, and reduced motion); the clock stops when the player goes
  useEffect(() => () => clock.pause(), [clock]);

  useEffect(() => {
    clock.setRate(rate);
  }, [rate, clock]);

  const measurements = shown.overlays
    .filter((o): o is Extract<LessonAction, { type: 'showMeasurement' }> => o.type === 'showMeasurement')
    .map((o) => evidence.find((e) => e.id === o.evidenceId))
    .filter((e): e is Evidence => !!e);
  const chapter = def.chapters[shown.chapterIndex];
  const layout = shown.layout;

  // Which panels each layout shows, and how wide (12 columns on large screens)
  const panel = {
    map: layout === 'overview' ? 'lg:col-span-12 h-[52vh]' : layout === 'split' ? 'lg:col-span-7 h-[44vh]' : 'lg:col-span-4 h-[36vh]',
    wheels: layout === 'overview' || layout === 'practice' ? 'hidden' : layout === 'wheels' ? 'lg:col-span-8' : layout === 'split' ? 'lg:col-span-5' : 'hidden',
    charts: layout === 'telemetry' ? 'lg:col-span-8' : layout === 'overview' || layout === 'practice' ? 'hidden' : 'lg:col-span-12',
    practice: layout === 'practice' ? 'lg:col-span-8' : 'hidden',
  };

  const layerToggle = (key: keyof Layers, label: string) => (
    <label key={key} className="flex cursor-pointer items-center gap-1.5 text-xs">
      <input type="checkbox" checked={layers[key]} onChange={(e) => setLayers((l) => ({ ...l, [key]: e.target.checked }))} className="accent-red-500" />
      {label}
    </label>
  );

  const metricName = text.metrics;
  // A place or a line is only ever said against the reference's: so far before or after it, inside or outside it
  const relativeText = (e: Evidence): string => {
    if (e.unit === 'offset') {
      const v = e.driverValue;
      if (v == null) return '–';
      const shownValue = f.lateral(v);
      if (shownValue === f.lateral(0)) return text.player.onLine;
      return fill(v > 0 ? text.player.inside : text.player.outside, { distance: shownValue });
    }
    const diff = placeDifference(e);
    if (diff == null) return '–';
    const shownValue = f.placeChange(diff);
    if (shownValue === f.placeChange(0)) return text.player.samePlace;
    return fill(diff < 0 ? text.player.earlier : text.player.later, { distance: shownValue });
  };
  const metaRef = payload.meta.reference;
  const button = 'inline-flex h-9 w-9 items-center justify-center rounded-md text-foreground hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40';

  return (
    <div ref={root} className={`flex flex-col gap-3 rounded-xl border border-border bg-card text-foreground ${fullscreen ? 'h-screen overflow-auto p-4' : 'p-3 sm:p-4'}`} data-testid="visual-lesson-player">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-wide text-primary">{chapter?.title}</div>
          <h2 className="text-xl font-bold sm:text-2xl">{def.title}</h2>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>{def.track.name} · {def.area.name}</span>
            <span>{def.car}</span>
            <span>
              {text.dashboard.lap}: {f.seconds(payload.meta.driverLap.lapSeconds)} · {text.dashboard.reference}: {metaRef.driver}
              {metaRef.lapSeconds != null ? ` (${f.seconds(metaRef.lapSeconds)})` : ''}
            </span>
            <span title={payload.meta.conditionFacts.join('\n') || undefined}>
              {text.dashboard.conditions}: {text.comparability[payload.meta.comparability]}
            </span>
          </div>
          {payload.generated && (
            <div className="mt-2 flex max-w-3xl flex-wrap items-baseline gap-2 text-xs" data-testid="generated-lesson">
              <span className="rounded-full bg-violet-500/15 px-2 py-0.5 font-semibold text-violet-500">{text.generator.badge}</span>
              {payload.generated.rationale && (
                <span className="text-muted-foreground">
                  <span className="font-semibold text-foreground">{text.generator.why}</span> {payload.generated.rationale}
                </span>
              )}
            </div>
          )}
        </div>
        <button type="button" className={button} onClick={onClose} aria-label={text.player.close} title={text.player.close}>
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Comparison mode, always said */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={`rounded-full px-2.5 py-1 font-semibold ${shown.mode === 'distance' ? 'bg-sky-500/15 text-sky-500' : 'bg-violet-500/15 text-violet-500'}`} data-testid="comparison-mode">
          {shown.mode === 'distance' ? text.player.modeDistance : text.player.modeTime}
        </span>
        {shown.holding && shown.playing && <span className="rounded-full bg-amber-500/15 px-2.5 py-1 font-semibold text-amber-500">{text.player.holding}</span>}
      </div>

      {/* Stage */}
      <div className="relative grid grid-cols-1 gap-3 lg:grid-cols-12">
        <section className={`${panel.map} overflow-hidden rounded-lg border border-border bg-background/60 transition-all duration-500 motion-reduce:transition-none`}>
          <CornerMap driver={driver} reference={reference} overlays={shown.overlays} layers={layers} subscribe={subscribe} areaFromM={def.area.fromM} areaToM={def.area.toM} />
        </section>
        <section className={`${panel.wheels} rounded-lg border border-border bg-background/60 transition-all duration-500 motion-reduce:transition-none`}>
          <SteeringWheels driver={driver} reference={reference} evidence={evidence} overlays={shown.overlays} layers={layers} subscribe={subscribe} />
        </section>
        <section className={`${panel.charts} rounded-lg border border-border bg-background/60`}>
          <TelemetryCharts driver={driver} reference={reference} charts={def.charts} areaFromM={def.area.fromM} areaToM={def.area.toM} overlays={shown.overlays} layers={layers} subscribe={subscribe} />
        </section>
        <section className={`${panel.practice} flex flex-col justify-center gap-3 rounded-lg border border-amber-500/50 bg-amber-500/5 p-6`}>
          <div className="text-xs font-semibold uppercase tracking-wide text-amber-500">{text.player.practice}</div>
          <h3 className="text-2xl font-bold">{def.practiceExercise.title}</h3>
          <p className="text-base leading-relaxed">{def.practiceExercise.instructions}</p>
          <p className="text-sm text-muted-foreground">
            {text.player.successMetric}: {metricName[def.practiceExercise.successMetric]}
          </p>
        </section>

        {measurements.length > 0 && (
          <div className="lg:col-span-12 grid gap-2 sm:grid-cols-3" data-testid="measurements">
            {measurements.map((e) => {
              const d = e.driverValue;
              const r = e.referenceValue;
              const title = e.metric === 'phaseTime' && e.phase ? fill(text.player.phaseMetric, { phase: text.lesson.timeLoss.phaseTitles[e.phase] }) : metricName[e.metric];
              return (
                <div key={e.id} className="rounded-lg border border-border bg-background/60 p-3">
                  <div className="text-xs text-muted-foreground">{title}</div>
                  {e.unit === 'position' || e.unit === 'offset' ? (
                    <div className="mt-1 font-mono tabular-nums" style={{ color: COLORS.driver }}>{relativeText(e)}</div>
                  ) : (
                    <div className="mt-1 flex items-baseline justify-between gap-2 font-mono tabular-nums">
                      <span style={{ color: COLORS.driver }}>{d != null ? formatEvidence(e, d, f) : '–'}</span>
                      <span className="text-xs text-muted-foreground">vs</span>
                      <span style={{ color: COLORS.reference }}>{r != null ? formatEvidence(e, r, f) : '–'}</span>
                    </div>
                  )}
                  <div className="mt-1 text-[10px] text-muted-foreground">{e.basis === 'measured' ? text.player.measured : text.player.derived}</div>
                </div>
              );
            })}
          </div>
        )}

        {captions && shown.caption && (
          <div className="pointer-events-none lg:col-span-12" aria-live="polite">
            <p className="mx-auto max-w-3xl rounded-lg bg-black/80 px-4 py-2 text-center text-base leading-snug text-white sm:text-lg" data-testid="caption">
              {shown.caption}
            </p>
          </div>
        )}
      </div>

      {/* Timeline */}
      <div className="flex flex-col gap-1">
        <div className="relative">
          <input
            ref={scrubber}
            type="range"
            min={0}
            max={def.durationMs}
            step={1}
            defaultValue={0}
            aria-label={text.player.timeline}
            onInput={(e) => seek(Number((e.target as HTMLInputElement).value))}
            className="w-full cursor-pointer accent-red-500"
            data-testid="lesson-scrubber"
          />
          {/* Chapter boundaries */}
          {def.chapters.slice(1).map((c) => (
            <div key={c.id} aria-hidden className="pointer-events-none absolute top-0 h-1.5 w-0.5 bg-muted-foreground/60" style={{ left: `${(c.startMs / def.durationMs) * 100}%` }} />
          ))}
        </div>
        <div className="flex flex-wrap gap-1">
          {def.chapters.map((c, i) => (
            <button
              key={c.id}
              type="button"
              onClick={() => seek(c.startMs)}
              className={`rounded px-2 py-0.5 text-[11px] ${i === shown.chapterIndex ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground hover:text-foreground'}`}
            >
              {i + 1}. {c.title}
            </button>
          ))}
        </div>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" className={button} onClick={controls.toggle} aria-label={shown.playing ? text.player.pause : text.player.play} title={shown.playing ? text.player.pause : text.player.play} data-testid="play-pause">
          {shown.playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
        </button>
        <button type="button" className={button} onClick={controls.restart} aria-label={text.player.restart} title={text.player.restart}><RotateCcw className="h-4 w-4" /></button>
        <button type="button" className={button} onClick={controls.previous} aria-label={text.player.previousChapter} title={text.player.previousChapter}><SkipBack className="h-4 w-4" /></button>
        <button type="button" className={button} onClick={controls.next} aria-label={text.player.nextChapter} title={text.player.nextChapter}><SkipForward className="h-4 w-4" /></button>
        <button type="button" className={button} onClick={() => controls.step(-1)} aria-label={text.player.stepBack} title={text.player.stepBack}><ChevronLeft className="h-4 w-4" /></button>
        <button type="button" className={button} onClick={() => controls.step(1)} aria-label={text.player.stepForward} title={text.player.stepForward}><ChevronRight className="h-4 w-4" /></button>
        <span ref={timeLabel} className="mx-2 font-mono text-xs tabular-nums text-muted-foreground">0:00 / {clockText(def.durationMs)}</span>
        <label className="ml-auto flex items-center gap-1 text-xs">
          {text.player.speed}
          <select value={rate} onChange={(e) => setRate(Number(e.target.value))} className="rounded border border-border bg-background px-1 py-1 text-xs" data-testid="playback-rate">
            {PLAYBACK_RATES.map((r) => (
              <option key={r} value={r}>{r}×</option>
            ))}
          </select>
        </label>
        <button type="button" className={`${button} ${loopChapter ? 'bg-secondary text-primary' : ''}`} onClick={() => setLoopChapter((v) => !v)} aria-pressed={loopChapter} aria-label={text.player.loop} title={text.player.loop}><Repeat className="h-4 w-4" /></button>
        <button type="button" className={button} onClick={() => setCaptions((v) => !v)} aria-pressed={captions} aria-label={text.player.captions} title={text.player.captions}>
          {captions ? <Captions className="h-4 w-4" /> : <CaptionsOff className="h-4 w-4" />}
        </button>
        <button type="button" className={button} onClick={toggleFullscreen} aria-label={fullscreen ? text.player.exitFullscreen : text.player.fullscreen} title={fullscreen ? text.player.exitFullscreen : text.player.fullscreen}>
          {fullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
        </button>
      </div>

      {/* Show */}
      <details className="rounded-lg border border-border px-3 py-2">
        <summary className="cursor-pointer text-xs font-semibold">{text.player.show}</summary>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {layerToggle('driver', text.player.layers.driver)}
          {layerToggle('reference', text.player.layers.reference)}
          {layerToggle('lines', text.player.layers.lines)}
          {layerToggle('cars', text.player.layers.cars)}
          {layerToggle('steering', text.player.layers.steering)}
          {layerToggle('speed', text.player.layers.speed)}
          {layerToggle('timeDelta', text.player.layers.timeDelta)}
          {layerToggle('pedals', text.player.layers.pedals)}
          {layerToggle('markers', text.player.layers.markers)}
          {layerToggle('annotations', text.player.layers.annotations)}
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground" title={text.player.boundariesMissing}>
            <input type="checkbox" disabled checked={false} readOnly />
            {text.player.layers.boundaries}
          </label>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">{text.player.boundariesMissing}</p>
      </details>
      <p className="text-[11px] text-muted-foreground">{text.player.narrationLater} {text.player.shortcuts}</p>
    </div>
  );
}
