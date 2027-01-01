import { z } from 'zod';
import { cleanText } from './edits.ts';
import type { RaceContext } from './types.ts';
import { VIDEO_TARGETS } from './videoRules.ts';

// What the collector may send (server only: zod). The collector's RaceMeta (RaceMeta.cs) must match raceMetaSchema.
// Names and other text come from iRacing's session info, so from strangers: cleaned, capped and never trusted.

const text = (max: number) => z.string().max(max * 4).transform((s) => cleanText(s, max));
const maybeText = (max: number) => text(max).nullish().transform((s) => s || null);
const maybeInt = (min: number, max: number) => z.number().int().min(min).max(max).nullish().transform((n) => n ?? null);
const maybeNumber = (min: number, max: number) => z.number().min(min).max(max).nullish().transform((n) => n ?? null);
const maybeBool = z.boolean().nullish().transform((b) => b ?? null);
const carIdx = z.number().int().min(0).max(255);

const LARGEST = 2_147_483_647;
export const MAX_CARS = 128;

export const raceMetaSchema = z.object({
  raceKey: z.string().regex(/^(sub-\d{1,12}-s\d{1,3}|local-[0-9a-f-]{8,40})$/),
  // The one simulator with the whole field in its telemetry, session times and a replay to control
  simulator: z.literal('iracing').default('iracing'),
  // Recorded as it was raced, or later from its replay, which has less in it
  source: z.enum(['live', 'replay']).default('live'),
  subSessionId: z.number().int().min(0).max(1e12).default(0),
  sessionId: maybeInt(0, 1e12),
  sessionNum: z.number().int().min(0).max(100),
  sessionUniqueId: maybeInt(-LARGEST, LARGEST),
  sessionType: maybeText(40),
  sessionName: maybeText(60),
  startedAt: z.iso.datetime({ offset: true }),
  track: text(120).refine((s) => s.length > 0),
  trackConfig: maybeText(120),
  trackKey: maybeText(120),
  trackId: maybeInt(0, LARGEST),
  trackLengthM: maybeNumber(100, 100_000),
  seriesId: maybeInt(0, LARGEST),
  official: maybeBool,
  teamRace: maybeBool,
  car: maybeText(120),
  carPath: maybeText(120),
  carClass: maybeText(120),
  driverName: maybeText(100),
  customerId: maybeInt(-LARGEST, LARGEST),
  carNumber: maybeText(10),
  playerCarIdx: z.number().int().min(-1).max(255).default(-1),
  scheduledLaps: maybeInt(0, 100_000),
  scheduledSeconds: maybeNumber(0, 1_000_000),
  // The fastest lap of qualifying, whoever's (from collector 1.153.0)
  fastestQualifyingSeconds: maybeNumber(0, 100_000),
  incidentLimit: maybeInt(0, 100_000),
  numClasses: maybeInt(0, 50),
  standingStart: maybeBool,
  weather: z
    .object({
      airC: maybeNumber(-60, 80), trackC: maybeNumber(-60, 120), humidity: maybeNumber(0, 100), windMps: maybeNumber(0, 150), skies: maybeInt(0, 10),
      precipitation: maybeNumber(0, 100), trackWetness: maybeInt(0, 10), declaredWet: maybeBool,
    })
    .nullish()
    .transform((w) => w ?? null),
  drivers: z
    .array(
      z.object({
        carIdx, name: text(100), carNumber: maybeText(10), customerId: maybeInt(-LARGEST, LARGEST), teamName: maybeText(100), car: maybeText(120), carPath: maybeText(120),
        classId: maybeInt(-LARGEST, LARGEST), className: maybeText(120),
        classColor: z.string().max(20).nullish().transform((c) => (c && /^#[0-9a-f]{6}$/i.test(c) ? c : null)),
        iRating: maybeInt(0, 100_000), license: maybeText(20), isPlayer: z.boolean(),
      })
    )
    .max(MAX_CARS)
    .default([]),
  grid: z.array(z.object({ carIdx, position: maybeInt(1, 1000), classPosition: maybeInt(1, 1000) })).max(MAX_CARS).default([]),
  results: z
    .array(
      z.object({
        carIdx, position: maybeInt(1, 1000), classPosition: maybeInt(1, 1000), lapsComplete: maybeInt(0, 100_000), lapsLed: maybeInt(0, 100_000), incidents: maybeInt(0, 100_000),
        bestLapSeconds: maybeNumber(0, 100_000), gapSeconds: maybeNumber(-1_000_000, 1_000_000), reasonOut: maybeText(60),
      })
    )
    .max(MAX_CARS)
    .default([]),
  resultsOfficial: z.boolean().default(false),
});
export type RaceMeta = z.output<typeof raceMetaSchema>;

export const finalizeSchema = z.object({ chunks: z.number().int().min(1).max(100_000), sawFinish: z.boolean() });

// What the collector found when it lined an open replay up with the race (ReplaySync in ReplayMatching.cs)
export const replayFailedSchema = z.object({ status: z.literal('failed') });
export const replayMatchSchema = z.object({ status: z.enum(['matched', 'manual']), offsetSeconds: z.number().min(-1_000_000).max(1_000_000), errorSeconds: z.number().min(0).max(60).nullish().transform((n) => n ?? null) });

export function contextFrom(meta: RaceMeta, areas: RaceContext['areas']): RaceContext {
  return {
    drivers: meta.drivers, playerCarIdx: meta.playerCarIdx >= 0 ? meta.playerCarIdx : null, grid: meta.grid, results: meta.results,
    resultsOfficial: meta.resultsOfficial, standingStart: meta.standingStart, trackLengthM: meta.trackLengthM, areas,
  };
}

// A video the collector is making or has made, as it stands (ProductionReport in ProductionReporter.cs)
export const renderSchema = z.object({
  jobId: z.uuid(),
  raceId: z.uuid(),
  storyboardId: z.uuid().nullish().transform((id) => id ?? null),
  state: z.enum(['filming', 'unfilmed', 'done', 'failed']),
  // One of the collector's codes, never a sentence
  problem: z.string().regex(/^[a-zA-Z]{1,30}$/).nullish().transform((p) => p ?? null),
  scenes: z.number().int().min(1).max(200),
  filmed: z.number().int().min(0).max(200),
  seconds: maybeNumber(0, 6 * 3600),
  width: maybeInt(16, 8192),
  height: maybeInt(16, 8192),
  bytes: maybeInt(0, 1e12),
  filmMs: maybeInt(0, 2_000_000_000),
  editMs: maybeInt(0, 2_000_000_000),
  graphics: z.boolean().default(false),
  spoken: z.number().int().min(0).max(1000).default(0),
  branded: z.boolean().nullish().transform((b) => b ?? null),
  target: z.enum(VIDEO_TARGETS).catch('none'),
  version: z.string().regex(/^[\d.]{1,20}$/).nullish().transform((v) => v ?? null),
});
export type RenderReport = z.output<typeof renderSchema>;

// The scenes the collector filmed, which it wants graphics for
export const graphicsRequestSchema = z.object({
  // The storyboard they're from, which collectors from 1.150.0 say
  storyboard: z.string().max(100).nullish().transform((s) => s ?? null),
  scenes: z
    .array(z.object({ id: z.string().min(1).max(100), type: z.string().max(60), start: z.number().min(0).max(1_300_000), end: z.number().min(0).max(1_300_000), car: carIdx.nullish().transform((c) => c ?? null) }))
    .min(1)
    .max(200)
    .refine((scenes) => scenes.every((s) => s.end > s.start && s.end - s.start <= 3700) && scenes.reduce((n, s) => n + s.end - s.start, 0) <= 4 * 3600),
});
