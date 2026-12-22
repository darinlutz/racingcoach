// What the Visual Lesson Player hands its panels (docs/visual-coaching.md). The player runs one requestAnimationFrame
// loop on the lesson's master clock and pushes each RenderFrame to the panels' subscribers, which move their own SVG
// elements; React only re-renders when something that lasts changes (chapter, layout, overlays, caption).

import type { Frame } from '@/lib/visualCoaching/align';
import type { LessonState } from '@/lib/visualCoaching/timeline';

export type RenderFrame = {
  ms: number;
  state: LessonState;
  driver: Frame;
  reference: Frame;
};

export type FrameListener = (frame: RenderFrame) => void;
export type Subscribe = (listener: FrameListener) => () => void;

// What the driver has turned on or off in the player (Show)
export type Layers = {
  driver: boolean;
  reference: boolean;
  lines: boolean;
  cars: boolean;
  steering: boolean;
  speed: boolean;
  timeDelta: boolean;
  pedals: boolean;
  markers: boolean;
  annotations: boolean;
};

export const DEFAULT_LAYERS: Layers = {
  driver: true,
  reference: true,
  lines: true,
  cars: true,
  steering: true,
  speed: true,
  timeDelta: true,
  pedals: true,
  markers: true,
  annotations: true,
};

// The lesson's colors. Red solid for the driver, green dashed for the reference, amber for coaching emphasis; never
// color alone (line style, shape and labels too)
export const COLORS = { driver: '#ef4444', reference: '#22c55e', emphasis: '#f59e0b' } as const;
export const REFERENCE_DASH = '6 4';

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

// Which markers get a label: the first of each kind, in a row of its own (0, 1, 2...), so several corrections close
// together don't write over each other; the others are marks only
export function markerLabelRows(markers: { marker: string; source: string }[]): Map<number, number> {
  const rows = new Map<number, number>();
  const seen = new Set<string>();
  markers.forEach((m, i) => {
    if (seen.has(m.marker)) return;
    seen.add(m.marker);
    rows.set(i, rows.size);
  });
  return rows;
}
