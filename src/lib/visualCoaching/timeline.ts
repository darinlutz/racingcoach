// What a lesson shows at any moment, and the clock that plays it (docs/visual-coaching.md). Pure and deterministic:
// the same lesson at the same time always gives the same frame, however it got there (played, sought, stepped or at
// another speed), which is what keeps the cars, wheels, charts and captions together and will let a lesson be
// rendered to video frame by frame later.

import type { ComparisonMode } from './align.ts';
import type { Chapter, Layout, LessonAction, LessonDefinition, NarrationSegment } from './lessonSchema.ts';

export type LessonCursor = { mode: ComparisonMode; value: number };

export type LessonState = {
  chapterIndex: number;
  layout: Layout;
  cursor: LessonCursor;
  // True while no animation is moving the cars (a held frame)
  holding: boolean;
  visible: { driver: boolean; reference: boolean };
  // The overlay actions in force (highlights, markers, measurements, annotations, zoom, emphasis)
  overlays: LessonAction[];
  caption: NarrationSegment | null;
};

const OVERLAY_TYPES: ReadonlySet<LessonAction['type']> = new Set([
  'highlightTelemetry', 'showMarker', 'showMeasurement', 'showAnnotation', 'zoomCorner', 'emphasizeChannel',
]);

const active = (a: { startMs: number; endMs: number }, ms: number) => ms >= a.startMs && ms < a.endMs;

export function chapterIndexAt(chapters: Chapter[], ms: number): number {
  for (let i = chapters.length - 1; i >= 0; i--) if (ms >= chapters[i].startMs) return i;
  return 0;
}

// The lesson at ms (clamped to it). Settings that last (layout, visibility, the cars' place) are the latest action
// started at or before ms; overlays only while they're on.
export function lessonStateAt(def: LessonDefinition, rawMs: number): LessonState {
  const ms = Math.min(Math.max(rawMs, 0), def.durationMs);
  // The end of the lesson shows its last instant
  const at = ms >= def.durationMs ? def.durationMs - 1e-6 : ms;
  let layout: Layout = 'overview';
  let layoutStart = -1;
  const visible = { driver: true, reference: true };
  const visibleStart = { driver: -1, reference: -1 };
  let cursor: LessonCursor = { mode: def.telemetry.comparisonMode, value: 0 };
  let cursorStart = -1;
  let holding = true;
  const overlays: LessonAction[] = [];
  for (const a of def.actions) {
    if (a.startMs > at) continue;
    if (a.type === 'setLayout' && a.startMs >= layoutStart) [layout, layoutStart] = [a.layout, a.startMs];
    else if (a.type === 'setVisibility' && a.startMs >= visibleStart[a.target]) {
      visible[a.target] = a.visible;
      visibleStart[a.target] = a.startMs;
    } else if (a.type === 'animateVehicles' && a.startMs >= cursorStart) {
      cursorStart = a.startMs;
      const span = a.endMs - a.startMs;
      const f = span > 0 ? Math.min(1, (at - a.startMs) / span) : 1;
      cursor = { mode: a.mode, value: a.from + (a.to - a.from) * f };
      holding = f >= 1;
    } else if (OVERLAY_TYPES.has(a.type) && active(a, at)) overlays.push(a);
  }
  // Before any animation, the cars wait where the first one starts
  if (cursorStart < 0) {
    const first = def.actions.find((a): a is Extract<LessonAction, { type: 'animateVehicles' }> => a.type === 'animateVehicles');
    if (first) cursor = { mode: first.mode, value: first.from };
  }
  // A held frame says so even inside an animation's time
  if (def.actions.some((a) => a.type === 'holdFrame' && active(a, at))) holding = true;
  return {
    chapterIndex: chapterIndexAt(def.chapters, at),
    layout,
    cursor,
    holding,
    visible,
    overlays,
    caption: def.narration.find((n) => active(n, at)) ?? null,
  };
}

// Where Previous chapter goes: the start of this chapter, or of the one before when within a second of its start
export function previousChapterStart(chapters: Chapter[], ms: number): number {
  const i = chapterIndexAt(chapters, ms);
  if (ms - chapters[i].startMs > 1000 || i === 0) return chapters[i].startMs;
  return chapters[i - 1].startMs;
}

export function nextChapterStart(chapters: Chapter[], ms: number, durationMs: number): number {
  const i = chapterIndexAt(chapters, ms);
  return i + 1 < chapters.length ? chapters[i + 1].startMs : durationMs;
}

export const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export const FRAME_MS = 1000 / 60;

// The lesson's master clock: everything the player shows, and the narration's audio (narrationSync.ts), follows its time. now()
// is injected so tests can drive it.
export class PlaybackClock {
  private baseMs = 0;
  private startedAt = 0;
  private running = false;
  rate = 1;
  // A stretch to play over and over (Loop chapter), or null
  loop: { startMs: number; endMs: number } | null = null;

  constructor(
    readonly durationMs: number,
    private readonly now: () => number = () => performance.now()
  ) {}

  get playing() {
    return this.running;
  }

  setLoop(loop: { startMs: number; endMs: number } | null) {
    this.loop = loop;
  }

  // The lesson time now; past the end it stops there (or goes round the loop)
  time(): number {
    if (!this.running) return this.baseMs;
    let t = this.baseMs + (this.now() - this.startedAt) * this.rate;
    if (this.loop && t >= this.loop.endMs) {
      const span = Math.max(1, this.loop.endMs - this.loop.startMs);
      t = this.loop.startMs + ((t - this.loop.startMs) % span);
      this.baseMs = t;
      this.startedAt = this.now();
    }
    if (t >= this.durationMs) {
      this.baseMs = this.durationMs;
      this.running = false;
      return this.durationMs;
    }
    return t;
  }

  play() {
    if (this.running) return;
    if (this.baseMs >= this.durationMs) this.baseMs = this.loop?.startMs ?? 0;
    this.startedAt = this.now();
    this.running = true;
  }

  pause() {
    if (!this.running) return;
    this.baseMs = this.time();
    this.running = false;
  }

  toggle() {
    if (this.running) this.pause();
    else this.play();
  }

  seek(ms: number) {
    this.baseMs = Math.min(Math.max(ms, 0), this.durationMs);
    this.startedAt = this.now();
  }

  setRate(rate: number) {
    // Re-based first so the time doesn't jump
    this.baseMs = this.time();
    this.startedAt = this.now();
    this.rate = rate;
  }

  // One frame (1/60 s of lesson time) forward or back, paused
  step(frames: number) {
    this.pause();
    this.seek(this.baseMs + frames * FRAME_MS);
  }
}
