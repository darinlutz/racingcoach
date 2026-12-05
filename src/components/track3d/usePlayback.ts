'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  advance,
  carsAt,
  clockDuration,
  cornerAt,
  cornerClocks,
  nextCorner,
  previousCorner,
  STEP_SECONDS,
  type ClockArea,
  type PlaybackLap,
  type SyncMode,
} from '@/lib/track3d/playback';

// 3D Track Analysis's one playback controller (docs/track-3d-analysis.md, phase 4): the clock, play and pause, the
// speed, the sync mode, looping (the whole lap or one corner) and the corner steps, for both cars at once. The clock is
// seconds on the reference lap's timeline in both sync modes, so switching mode keeps the reference car where it is.
// Kept for the page's life; the playback speed and sync mode are saved with the preferred settings.

export type PlaybackState = {
  clock: number;
  playing: boolean;
  speed: number;
  sync: SyncMode;
  loop: boolean;
  // The corner looped, by name (null: the whole lap)
  loopCorner: string | null;
};

export function usePlayback({
  reference,
  other,
  areas,
  initial,
}: {
  reference: PlaybackLap | null;
  other: PlaybackLap | null;
  areas: { name: string; start: number; end: number }[];
  initial: { speed: number; sync: SyncMode };
}) {
  const [state, setState] = useState<PlaybackState>({ clock: 0, playing: false, speed: initial.speed, sync: initial.sync, loop: false, loopCorner: null });
  const duration = reference ? clockDuration(state.sync, reference, other) : 0;
  const corners = useMemo<ClockArea[]>(() => (reference ? cornerClocks(reference, areas) : []), [reference, areas]);
  const looped = state.loopCorner ? corners.find((c) => c.name === state.loopCorner) ?? null : null;
  const range = useMemo(() => (looped ? { from: looped.start, to: looped.end } : { from: 0, to: duration }), [looped, duration]);
  const rangeRef = useRef(range);
  useEffect(() => {
    rangeRef.current = range;
  });

  // While playing, the clock moves on with real time at the speed
  useEffect(() => {
    if (!state.playing || !reference) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      let stop = false;
      setState((s) => {
        const next = advance(s.clock, dt, s.speed, rangeRef.current, s.loop || s.loopCorner !== null);
        stop = next.ended;
        return { ...s, clock: next.clock, playing: !next.ended };
      });
      if (!stop) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [state.playing, reference]);

  const clamp = useCallback((clock: number) => Math.min(Math.max(clock, 0), duration), [duration]);
  // The clock kept inside the lap when the duration changes (another sync mode, other laps)
  const clock = clamp(state.clock);

  const actions = useMemo(
    () => ({
      toggle: () =>
        setState((s) => {
          // Play from the start of the range once it has run to its end
          const atEnd = s.clock >= rangeRef.current.to - 1e-6;
          return { ...s, playing: !s.playing, clock: !s.playing && atEnd ? rangeRef.current.from : s.clock };
        }),
      pause: () => setState((s) => ({ ...s, playing: false })),
      restart: () => setState((s) => ({ ...s, clock: rangeRef.current.from })),
      step: (direction: 1 | -1) => setState((s) => ({ ...s, playing: false, clock: clamp(s.clock + direction * STEP_SECONDS) })),
      seek: (to: number) => setState((s) => ({ ...s, clock: clamp(to) })),
      previousCorner: () =>
        setState((s) => {
          const c = previousCorner(corners, s.clock);
          return c ? { ...s, clock: c.start } : { ...s, clock: 0 };
        }),
      nextCorner: () =>
        setState((s) => {
          const c = nextCorner(corners, s.clock);
          return c ? { ...s, clock: c.start } : s;
        }),
      setSpeed: (speed: number) => setState((s) => ({ ...s, speed })),
      setSync: (sync: SyncMode) => setState((s) => ({ ...s, sync })),
      setLoop: (loop: boolean) => setState((s) => ({ ...s, loop })),
      setLoopCorner: (name: string | null) =>
        setState((s) => {
          const c = name ? corners.find((x) => x.name === name) : null;
          // Looping a corner starts from its entry
          return { ...s, loopCorner: c ? c.name : null, clock: c ? c.start : s.clock };
        }),
    }),
    [clamp, corners]
  );

  const poses = useMemo(() => (reference ? carsAt(state.sync, clock, reference, other) : { reference: null, other: null }), [state.sync, clock, reference, other]);
  const corner = useMemo(() => cornerAt(corners, clock), [corners, clock]);
  return { state: { ...state, clock }, duration, corners, corner, poses, actions };
}
