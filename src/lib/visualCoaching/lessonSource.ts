// Where a Visual Coaching lesson's telemetry comes from (docs/visual-coaching.md, Phase 1): the signed-in driver's own
// collector laps and an Expert Reference of exactly the same simulator, car and track layout, picked by the
// Expert Reference Library's own ranking (pickLiveReference). Server only. Nothing is stored: a lesson is built
// from the laps when asked for, and the laps are read through the same checks as everywhere else
// (collectorLaps.ts' visibility and retention, the reference's visibility), never by an ID from the request alone.

import { listCollectorLaps, readCollectorLapCsv, type CollectorLapSummary } from '../collectorLaps';
import { compareConditions, conditionDifferenceFacts, conditionsFromRecordedLap } from '../expertReferences/conditions.ts';
import { pickLiveReference } from '../expertReferences/engineerReference';
import { readReferenceFile, type ReferenceView } from '../expertReferences/store';
import { LANGUAGE_LOCALES, type Language } from '../i18n/languages';
import type { VisualCoachingText } from '../i18n/dictionaries/visualCoachingText';
import { lapSamplesFromText, type LapSamples } from '../lapData';
import { findTrackByKey, readTracks, type TrackData } from '../tracks';
import { METERS_PER_FOOT, type Units } from '../units';
import { steeringEvidence } from './evidence.ts';
import { lessonChannels, validateLesson } from './lessonSchema.ts';
import { buildSteeringLesson } from './pocLesson.ts';
import { packSegment, type LessonCard, type LessonMeta, type LessonPayload, type RecommendedResponse } from './payload.ts';
import { originOf, segmentFromLap, type TelemetrySegment } from './segment.ts';

export type Viewer = { id: number; role: string };

// Phase 1's proof of concept is Paul Ricard (the owner's choice, 2026-12-21): the most laps with track positions and a
// VRS reference of the same car and layout
export const DEFAULT_TRACK_KEY = 'paulricard gp';

// Track before and after each focus area, for the approach and the exit (m)
const LEAD_IN_M = 150;
const LEAD_OUT_M = 60;
// How many of the fastest clean laps are tried for one with track positions
const LAP_CANDIDATES = 8;
const CACHE_MAX = 6;

const cache = new Map<string, { samples: LapSamples; lapSeconds: number }>();
function remember(key: string, value: { samples: LapSamples; lapSeconds: number }) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
}

const clean = (lap: CollectorLapSummary) => !lap.pitRoad && !lap.offTrack && !lap.pitOut && lap.incidents === 0 && lap.lapTimeSeconds > 0;

// The share of samples with a position, for a lap the line can be drawn from
const positionShare = (samples: LapSamples) => samples.lats.filter(Number.isFinite).length / Math.max(1, samples.lats.length);

async function ownLaps(viewer: Viewer, trackKey: string): Promise<CollectorLapSummary[]> {
  const laps = await listCollectorLaps(viewer, [viewer.id]);
  // Only the driver's own, whatever their role lets them see
  return laps.filter((l) => l.userId === viewer.id && l.simulator === 'iracing' && l.trackKey?.toLowerCase() === trackKey && clean(l));
}

async function readLap(viewer: Viewer, lap: CollectorLapSummary) {
  const key = `lap:${lap.id}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const csv = await readCollectorLapCsv(viewer, lap.id);
  if (!csv) return null;
  const value = { samples: lapSamplesFromText(csv), lapSeconds: lap.lapTimeSeconds };
  remember(key, value);
  return value;
}

// The driver's lap: the one asked for (theirs, clean), else their fastest clean lap of the car with track positions
async function pickDriverLap(viewer: Viewer, laps: CollectorLapSummary[], car: string, lapId: number | null) {
  const ofCar = laps.filter((l) => l.car === car).sort((a, b) => a.lapTimeSeconds - b.lapTimeSeconds);
  const candidates = lapId !== null ? ofCar.filter((l) => l.id === lapId) : ofCar.slice(0, LAP_CANDIDATES);
  for (const lap of candidates) {
    const read = await readLap(viewer, lap);
    if (read && positionShare(read.samples) > 0.9) return { lap, ...read };
  }
  return null;
}

async function pickReference(viewer: Viewer, lap: CollectorLapSummary, trackKey: string) {
  const picked = await pickLiveReference(viewer, {
    simulator: 'iracing',
    car: lap.car,
    carPath: lap.carKey,
    trackKey,
    conditions: conditionsFromRecordedLap(lap.conditions),
  });
  if (!picked) return null;
  const { ref } = picked;
  const key = `ref:${ref.id}:${ref.contentHash}`;
  let read = cache.get(key);
  if (!read) {
    // Read through the visibility check every time it isn't cached
    const { content } = await readReferenceFile(viewer, ref.id, 'csv');
    const samples = lapSamplesFromText(content);
    read = { samples, lapSeconds: ref.lapTimeMs ? ref.lapTimeMs / 1000 : samples.pcts.length / 60 };
    remember(key, read);
  }
  return { ref, ...read };
}

function metaOf(lap: CollectorLapSummary, lapSeconds: number, ref: ReferenceView, refSeconds: number, units: Units): LessonMeta {
  const conditions = compareConditions(ref.conditions, conditionsFromRecordedLap(lap.conditions));
  return {
    driverLap: { id: lap.id, lapSeconds, completedAt: lap.completedAt, lapNumber: lap.lapNumber },
    reference: { id: ref.id, driver: ref.expertDriverName, lapSeconds: refSeconds, provider: ref.providerId, resampled: true },
    comparability: conditions.comparability,
    conditionFacts: conditionDifferenceFacts(conditions.differences, units === 'metric' ? 'metric' : 'standard'),
  };
}

type Pair = Awaited<ReturnType<typeof loadPair>>;

// The track, the driver's cars there that have a reference, and the pair of laps for one of them
async function loadPair(viewer: Viewer, trackKeyIn: string, carIn: string | null, lapId: number | null) {
  const trackKey = trackKeyIn.trim().toLowerCase();
  const track = findTrackByKey(await readTracks(), trackKey);
  if (!track || !track.lengthFeet || track.areas.length === 0) return { reason: 'noTrack' as const, track: track ?? null };
  const laps = await ownLaps(viewer, trackKey);
  const cars = [...new Set(laps.map((l) => l.car))].sort((a, b) => laps.filter((l) => l.car === b).length - laps.filter((l) => l.car === a).length);
  if (cars.length === 0) return { reason: 'noLaps' as const, track, cars };
  const car = carIn && cars.includes(carIn) ? carIn : cars[0];
  const driver = await pickDriverLap(viewer, laps, car, lapId);
  if (!driver) return { reason: 'noLaps' as const, track, cars, car };
  const reference = await pickReference(viewer, driver.lap, trackKey);
  if (!reference) return { reason: 'noReference' as const, track, cars, car };
  return { reason: null, track, cars, car, driver, reference };
}

function areaSegments(track: TrackData, index: number, driver: { samples: LapSamples; lapSeconds: number }, reference: { samples: LapSamples; lapSeconds: number }) {
  const area = track.areas[index];
  const lengthM = track.lengthFeet! * METERS_PER_FOOT;
  const leadIn = LEAD_IN_M / lengthM;
  const leadOut = LEAD_OUT_M / lengthM;
  const [startPct, endPct] = [area.startPoint - leadIn, area.endPoint + leadOut];
  const origin = originOf(driver.samples, startPct, endPct);
  const d = segmentFromLap(driver.samples, driver.lapSeconds, { source: 'driver', startPct, endPct, lengthM, origin });
  const r = segmentFromLap(reference.samples, reference.lapSeconds, { source: 'reference', startPct, endPct, lengthM, origin });
  if (!d || !r) return null;
  const span = (area.endPoint < area.startPoint ? area.endPoint + 1 : area.endPoint) - area.startPoint;
  return { driver: d, reference: r, area: { name: area.name, fromM: LEAD_IN_M, toM: LEAD_IN_M + span * lengthM } };
}

function lessonFor(pair: Extract<Pair, { reason: null }>, index: number, text: VisualCoachingText, units: Units, language: Language) {
  const segs = areaSegments(pair.track, index, pair.driver, pair.reference);
  if (!segs) return null;
  const evidence = steeringEvidence(segs.driver, segs.reference, segs.area.fromM, segs.area.toM);
  const definition = buildSteeringLesson({
    driver: segs.driver,
    reference: segs.reference,
    evidence,
    track: { key: pair.track.key, name: pair.track.name },
    car: pair.car,
    area: segs.area,
    driverLapId: pair.driver.lap.id,
    referenceId: pair.reference.ref.id,
    text: text.lesson,
    units,
    locale: LANGUAGE_LOCALES[language],
  });
  const validation = validateLesson(definition, {
    evidenceIds: new Set(evidence.map((e) => e.id)),
    channels: { driver: lessonChannels(segs.driver), reference: lessonChannels(segs.reference) },
    maxSeconds: Math.max(segs.driver.seconds, segs.reference.seconds),
  });
  return { segs, evidence, definition, validation };
}

// A line through the area for the card's picture: at most 48 points
function thumbnailLine(seg: TelemetrySegment, fromM: number, toM: number): [number, number][] {
  const points: [number, number][] = [];
  seg.dist.forEach((d, i) => {
    if (d >= fromM && d <= toM && Number.isFinite(seg.x[i])) points.push([Math.round(seg.x[i] * 10) / 10, Math.round(seg.y[i] * 10) / 10]);
  });
  const step = Math.max(1, Math.ceil(points.length / 48));
  return points.filter((_, i) => i % step === 0 || i === points.length - 1);
}

export async function recommendedLessons(
  viewer: Viewer,
  { trackKey, car }: { trackKey: string; car: string | null },
  text: VisualCoachingText,
  units: Units,
  language: Language
): Promise<RecommendedResponse> {
  const pair = await loadPair(viewer, trackKey, car, null);
  const trackOut = pair.track ? { key: pair.track.key, name: pair.track.name } : null;
  if (pair.reason !== null) {
    return { track: trackOut, cars: 'cars' in pair ? pair.cars ?? [] : [], car: 'car' in pair ? pair.car ?? null : null, cards: [], meta: null, reason: pair.reason };
  }
  const cards: LessonCard[] = [];
  pair.track.areas.forEach((_, index) => {
    const built = lessonFor(pair, index, text, units, language);
    if (!built || built.validation.length) return;
    const areaTime = built.evidence.find((e) => e.id === 'ev-area-time');
    const delta = areaTime?.driverValue != null && areaTime.referenceValue != null ? areaTime.driverValue - areaTime.referenceValue : null;
    const { segs, definition } = built;
    const pad = 20;
    const driverLine = thumbnailLine(segs.driver, segs.area.fromM - pad, segs.area.toM + pad);
    const referenceLine = thumbnailLine(segs.reference, segs.area.fromM - pad, segs.area.toM + pad);
    cards.push({
      areaIndex: index,
      title: definition.title,
      areaName: segs.area.name,
      priority: definition.priority,
      difficulty: definition.difficulty,
      durationMs: definition.durationMs,
      finding: definition.finding,
      deltaSeconds: delta,
      thumbnail: driverLine.length > 1 && referenceLine.length > 1 ? { driver: driverLine, reference: referenceLine } : null,
    });
  });
  // The biggest measured loss first
  cards.sort((a, b) => (b.deltaSeconds ?? -Infinity) - (a.deltaSeconds ?? -Infinity));
  return {
    track: trackOut,
    cars: pair.cars,
    car: pair.car,
    cards,
    meta: metaOf(pair.driver.lap, pair.driver.lapSeconds, pair.reference.ref, pair.reference.lapSeconds, units),
    reason: null,
  };
}

export class LessonNotAvailableError extends Error {
  constructor(public reason: 'noTrack' | 'noLaps' | 'noReference' | 'noArea') {
    super(reason);
  }
}

export async function buildLesson(
  viewer: Viewer,
  { trackKey, car, areaIndex, lapId }: { trackKey: string; car: string | null; areaIndex: number; lapId: number | null },
  text: VisualCoachingText,
  units: Units,
  language: Language
): Promise<LessonPayload> {
  const pair = await loadPair(viewer, trackKey, car, lapId);
  if (pair.reason !== null) throw new LessonNotAvailableError(pair.reason);
  if (!Number.isInteger(areaIndex) || areaIndex < 0 || areaIndex >= pair.track.areas.length) throw new LessonNotAvailableError('noArea');
  const built = lessonFor(pair, areaIndex, text, units, language);
  if (!built) throw new LessonNotAvailableError('noArea');
  return {
    definition: built.definition,
    evidence: built.evidence,
    segments: { driver: packSegment(built.segs.driver), reference: packSegment(built.segs.reference) },
    meta: metaOf(pair.driver.lap, pair.driver.lapSeconds, pair.reference.ref, pair.reference.lapSeconds, units),
    validation: built.validation,
  };
}
