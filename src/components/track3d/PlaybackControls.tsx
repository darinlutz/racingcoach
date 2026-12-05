'use client';

import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw, SkipBack, SkipForward } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { DISTANCE_UNIT, distanceFromMeters } from '@/lib/units';
import { PLAYBACK_SPEEDS, SYNC_MODES, type ClockArea, type SyncMode } from '@/lib/track3d/playback';
import type { PlaybackState } from './usePlayback';

// 3D Track Analysis's playback controller (docs/track-3d-analysis.md, phase 4): one set of controls for both cars.
// The readouts are the reference lap's: where the clock is in time, lap distance and progress, and the gap between the
// cars (time in Track distance sync, lap distance in Elapsed time).
export default function PlaybackControls({
  state,
  duration,
  corners,
  lapLengthM,
  refPct,
  gap,
  actions,
}: {
  state: PlaybackState;
  duration: number;
  corners: ClockArea[];
  lapLengthM: number;
  // The reference car's lap position (0-1)
  refPct: number;
  gap: number | null;
  actions: {
    toggle(): void;
    restart(): void;
    step(direction: 1 | -1): void;
    seek(to: number): void;
    previousCorner(): void;
    nextCorner(): void;
    setSpeed(speed: number): void;
    setSync(sync: SyncMode): void;
    setLoop(loop: boolean): void;
    setLoopCorner(name: string | null): void;
  };
}) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const units = useUnits();
  const t = dictionary.track3d.playback;
  const num = (v: number, digits: number) => v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const clockText = (s: number) => {
    const m = Math.floor(s / 60);
    const rest = s - m * 60;
    return `${m}:${rest < 10 ? '0' : ''}${num(rest, 2)}`;
  };
  const pct = Number.isFinite(refPct) ? Math.min(1, Math.max(0, ((refPct % 1) + 1) % 1)) : 0;
  const distance = lapLengthM > 0 ? `${num(distanceFromMeters(pct * lapLengthM, units), 0)} ${DISTANCE_UNIT[units]}` : '—';
  // Signed as shown: a gap that rounds to zero has no sign
  const signed = (v: number, digits: number) => {
    const r = Number(v.toFixed(digits));
    return `${r > 0 ? '+' : r < 0 ? '−' : ''}${num(Math.abs(r), digits)}`;
  };
  const gapText =
    gap === null
      ? null
      : state.sync === 'distance'
        ? fmt(t.gapTime, { gap: signed(gap, 2) })
        : fmt(t.gapDistance, { gap: signed(distanceFromMeters(gap, units), 0), unit: DISTANCE_UNIT[units] });

  const icon = 'flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:text-foreground disabled:opacity-40';
  const chip = (active: boolean) =>
    `rounded-md px-2 py-1 text-xs font-semibold transition-colors ${active ? 'bg-primary text-white' : 'border border-border bg-card text-muted-foreground hover:text-foreground'}`;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-1" role="group" aria-label={t.label}>
          <button type="button" onClick={actions.restart} className={icon} title={t.restart} aria-label={t.restart}>
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={actions.previousCorner} disabled={corners.length === 0} className={icon} title={t.previousCorner} aria-label={t.previousCorner}>
            <SkipBack className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={() => actions.step(-1)} className={icon} title={t.stepBack} aria-label={t.stepBack}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={actions.toggle}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-white hover:opacity-90"
            title={state.playing ? t.pause : t.play}
            aria-label={state.playing ? t.pause : t.play}
            data-track="track3d-play"
          >
            {state.playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </button>
          <button type="button" onClick={() => actions.step(1)} className={icon} title={t.stepForward} aria-label={t.stepForward}>
            <ChevronRight className="h-4 w-4" />
          </button>
          <button type="button" onClick={actions.nextCorner} disabled={corners.length === 0} className={icon} title={t.nextCorner} aria-label={t.nextCorner}>
            <SkipForward className="h-3.5 w-3.5" />
          </button>
        </div>
        <label className="flex items-center gap-1.5 text-xs">
          <span className="tele-label">{t.speed}</span>
          <select
            value={state.speed}
            onChange={(e) => actions.setSpeed(Number(e.target.value))}
            className="rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground"
          >
            {PLAYBACK_SPEEDS.map((s) => (
              <option key={s} value={s}>
                {num(s, s < 1 ? 2 : 0)}×
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-center gap-1" role="group" aria-label={t.sync}>
          <span className="tele-label mr-1">{t.sync}</span>
          {SYNC_MODES.map((m) => (
            <button key={m} type="button" aria-pressed={state.sync === m} onClick={() => actions.setSync(m)} className={chip(state.sync === m)} title={t.syncNotes[m]}>
              {t.syncModes[m]}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={state.loop} onChange={(e) => actions.setLoop(e.target.checked)} className="accent-primary" />
          {t.loop}
        </label>
        <label className="flex items-center gap-1.5 text-xs">
          <span className="tele-label">{t.loopCorner}</span>
          <select
            value={state.loopCorner ?? ''}
            onChange={(e) => actions.setLoopCorner(e.target.value || null)}
            className="rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground"
          >
            <option value="">{t.loopWholeLap}</option>
            {corners.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={0}
          max={Math.max(duration, 0.001)}
          step={0.01}
          value={state.clock}
          onChange={(e) => actions.seek(Number(e.target.value))}
          aria-label={t.scrubber}
          className="min-w-0 flex-1 accent-primary"
        />
        <dl className="flex shrink-0 items-baseline gap-3 text-[11px] text-muted-foreground">
          <div className="flex gap-1">
            <dt>{t.elapsed}</dt>
            <dd className="tele-num text-foreground">{clockText(state.clock)}</dd>
          </div>
          <div className="flex gap-1">
            <dt>{t.distance}</dt>
            <dd className="tele-num text-foreground">{distance}</dd>
          </div>
          <div className="flex gap-1">
            <dt>{t.progress}</dt>
            <dd className="tele-num text-foreground">{num(pct * 100, 1)}%</dd>
          </div>
          {gapText && (
            <div title={state.sync === 'distance' ? t.gapTimeNote : t.gapDistanceNote}>
              <dd className="tele-num font-semibold text-foreground">{gapText}</dd>
            </div>
          )}
        </dl>
      </div>
      <p className="text-[11px] text-muted-foreground">{t.syncNotes[state.sync]}</p>
    </div>
  );
}
