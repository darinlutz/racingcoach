// What the Visual Coaching routes send the browser (docs/visual-coaching.md): the lesson, its evidence and the two
// laps' segments, nothing more of the laps. Pure. JSON has no NaN, so a missing value travels as null and comes back
// as NaN; values are rounded only as far as nothing shown or measured changes (1 mm, 1 ms, 0.01°, 0.001 m/s).

import type { Comparability } from '../expertReferences/conditions.ts';
import type { Evidence } from './evidence.ts';
import type { LessonDefinition, LessonTemplate } from './lessonSchema.ts';
import { SEGMENT_CHANNELS, type SegmentChannel, type TelemetrySegment } from './segment.ts';

type Series = (number | null)[];
export type PackedSegment = Omit<TelemetrySegment, 'dist' | 'time' | 'speed' | 'brake' | 'throttle' | 'steering' | 'gear' | 'x' | 'y'> & {
  dist: Series; time: Series; speed: Series; brake: Series; throttle: Series; steering: Series; gear: Series; x: Series; y: Series;
};

const ARRAYS = { dist: 3, time: 4, speed: 3, brake: 4, throttle: 4, steering: 2, gear: 0, x: 3, y: 3 } as const;

const pack = (values: number[], digits: number): Series => {
  const scale = 10 ** digits;
  return values.map((v) => (Number.isFinite(v) ? Math.round(v * scale) / scale : null));
};
const unpack = (values: Series) => values.map((v) => (v === null ? NaN : v));

export function packSegment(seg: TelemetrySegment): PackedSegment {
  const out = { ...seg } as unknown as PackedSegment;
  for (const [key, digits] of Object.entries(ARRAYS)) (out as Record<string, unknown>)[key] = pack(seg[key as keyof typeof ARRAYS], digits);
  return out;
}

export function unpackSegment(packed: PackedSegment): TelemetrySegment {
  const out = { ...packed } as unknown as TelemetrySegment;
  for (const key of Object.keys(ARRAYS)) (out as Record<string, unknown>)[key] = unpack(packed[key as keyof typeof ARRAYS]);
  return out;
}

// The lesson's two laps, described for the player's header
export type LessonMeta = {
  driverLap: { id: number; lapSeconds: number; completedAt: string; lapNumber: number };
  reference: { id: string; driver: string; lapSeconds: number | null; provider: string; resampled: boolean };
  comparability: Comparability;
  conditionFacts: string[];
};

export type LessonPayload = {
  definition: LessonDefinition;
  evidence: Evidence[];
  segments: { driver: PackedSegment; reference: PackedSegment };
  meta: LessonMeta;
  // Problems validateLesson found; a lesson with any isn't played
  validation: string[];
  // A lesson the Visual Lesson Generator wrote (Phase 3): which, and why it was picked
  generated?: { id: number; rationale: string | null; createdAt: string };
  // How the server builds this lesson again (Phase 4's narration names the lesson, never sends its text)
  source?: LessonSource;
};

export type LessonSource =
  | { kind: 'template'; trackKey: string; car: string; areaIndex: number; lapId: number; template: LessonTemplate }
  | { kind: 'generated'; id: number };

// A lesson the Visual Lesson Generator wrote, or is writing, for the AI Lessons tab
export type GeneratedLessonSummary = {
  id: number;
  status: 'queued' | 'generating' | 'ready' | 'failed';
  error: 'interrupted' | 'invalid' | 'aiFailed' | 'notAvailable' | null;
  areaIndex: number;
  areaName: string;
  requestedTemplate: LessonTemplate | null;
  template: LessonTemplate | null;
  title: string | null;
  rationale: string | null;
  priority: LessonDefinition['priority'] | null;
  difficulty: LessonDefinition['difficulty'] | null;
  durationMs: number | null;
  createdAt: string;
  completedAt: string | null;
};

// A lesson card (Recommended Lessons and the Lesson Library): enough to show it, with a thumbnail of both lines
// through the area
export type LessonCard = {
  areaIndex: number;
  template: LessonTemplate;
  // The lesson recommended for its corner (the strongest finding of the templates' fixed thresholds)
  recommended: boolean;
  // How strongly the evidence shows the finding (0-1)
  strength: number;
  title: string;
  areaName: string;
  priority: LessonDefinition['priority'];
  difficulty: LessonDefinition['difficulty'];
  durationMs: number;
  finding: string;
  // Driver minus reference through the area (s); null when either lap doesn't cover it
  deltaSeconds: number | null;
  thumbnail: { driver: [number, number][]; reference: [number, number][] } | null;
};

export type RecommendedResponse = {
  track: { key: string; name: string } | null;
  cars: string[];
  car: string | null;
  // Recommended Lessons: one per corner
  cards: LessonCard[];
  // The Lesson Library: every lesson the laps make, by corner
  library: LessonCard[];
  meta: LessonMeta | null;
  // Why there are no cards: noTrack, noCars, noLaps, noReference
  reason: 'noTrack' | 'noCars' | 'noLaps' | 'noReference' | null;
};

export const channelsOf = (seg: TelemetrySegment): SegmentChannel[] => SEGMENT_CHANNELS.filter((c) => seg.available[c]);
