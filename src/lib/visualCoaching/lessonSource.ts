// Where a Visual Coaching lesson's telemetry comes from (docs/visual-coaching.md, Phase 1): the signed-in driver's own
// collector laps and an Expert Reference of exactly the same simulator, car and track layout, picked by the
// Expert Reference Library's own ranking (pickLiveReference). Server only. Nothing is stored: a lesson is built
// from the laps when asked for, and the laps are read through the same checks as everywhere else
// (collectorLaps.ts' visibility and retention, the reference's visibility), never by an ID from the request alone.

import { listCollectorLaps, readCollectorLapCsv, type CollectorLapSummary } from '../collectorLaps';
import { compareConditions, conditionDifferenceFacts, conditionsFromRecordedLap } from '../expertReferences/conditions.ts';
import { pickLiveReference } from '../expertReferences/engineerReference';
import { getCoachingReference, listCoachingReferences, readCoachingReferenceCsv, type ReferenceView } from '../expertReferences/store';
import { LANGUAGE_LOCALES, type Language } from '../i18n/languages';
import type { VisualCoachingText } from '../i18n/dictionaries/visualCoachingText';
import { lapSamplesFromText, type LapSamples } from '../lapData';
import { findTrackByKey, readTracks, type TrackData } from '../tracks';
import { METERS_PER_FOOT, type Units } from '../units';
import { lessonEvidence, type Evidence } from './evidence.ts';
import { formatters } from './format.ts';
import { evidenceFingerprint, type GeneratorCandidate } from './generatorRules.ts';
import { lessonChannels, validateLesson, type LessonDefinition, type LessonTemplate, type ValidationContext } from './lessonSchema.ts';
import { assessTemplates, templateById } from './templates.ts';
import { enabledTemplates } from './entitlementRules.ts';
import { readVisualCoachingSettings } from './entitlements';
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

// The reference a lesson is compared with: the one the Expert Reference Library ranks first for the lap, or (a saved
// lesson) the one it was written against, read through the same visibility check
async function pickReference(viewer: Viewer, lap: CollectorLapSummary, trackKey: string, referenceId: string | null = null) {
  let ref: ReferenceView;
  if (referenceId) {
    try {
      ref = await getCoachingReference(viewer, referenceId);
    } catch {
      return null;
    }
  } else {
    const picked = await pickLiveReference(viewer, {
      simulator: 'iracing',
      car: lap.car,
      carPath: lap.carKey,
      trackKey,
      conditions: conditionsFromRecordedLap(lap.conditions),
    }, listCoachingReferences);
    if (!picked) return null;
    ref = picked.ref;
  }
  const key = `ref:${ref.id}:${ref.contentHash}`;
  let read = cache.get(key);
  if (!read) {
    // Read through the visibility check every time it isn't cached
    const content = await readCoachingReferenceCsv(viewer, ref.id);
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
async function loadPair(viewer: Viewer, trackKeyIn: string, carIn: string | null, lapId: number | null, referenceId: string | null = null) {
  const trackKey = trackKeyIn.trim().toLowerCase();
  const track = findTrackByKey(await readTracks(), trackKey);
  if (!track || !track.lengthFeet || track.areas.length === 0) return { reason: 'noTrack' as const, track: track ?? null };
  const laps = await ownLaps(viewer, trackKey);
  const cars = [...new Set(laps.map((l) => l.car))].sort((a, b) => laps.filter((l) => l.car === b).length - laps.filter((l) => l.car === a).length);
  if (cars.length === 0) return { reason: 'noLaps' as const, track, cars };
  const car = carIn && cars.includes(carIn) ? carIn : cars[0];
  const driver = await pickDriverLap(viewer, laps, car, lapId);
  if (!driver) return { reason: 'noLaps' as const, track, cars, car };
  const reference = await pickReference(viewer, driver.lap, trackKey, referenceId);
  if (!reference) return { reason: 'noReference' as const, track, cars, car };
  // The templates the Admin page has on (Phase 7); a failure reading the settings keeps them all on
  const templates = await readVisualCoachingSettings()
    .then(enabledTemplates)
    .catch(() => null);
  return { reason: null, track, cars, car, driver, reference, templates };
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

type Ready = Extract<Pair, { reason: null }>;
type Segments = NonNullable<ReturnType<typeof areaSegments>>;

// A corner's segments and evidence, and the templates its laps can make a lesson of, the recommended one first
function cornerOf(pair: Ready, index: number) {
  const segs = areaSegments(pair.track, index, pair.driver, pair.reference);
  if (!segs) return null;
  const evidence = lessonEvidence(segs.driver, segs.reference, segs.area.fromM, segs.area.toM);
  const assessments = assessTemplates(evidence).filter((a) => !pair.templates || pair.templates.includes(a.template));
  return { segs, evidence, assessments };
}

function validationContext(segs: Segments, evidence: Evidence[]): ValidationContext {
  return {
    evidenceIds: new Set(evidence.map((e) => e.id)),
    channels: { driver: lessonChannels(segs.driver), reference: lessonChannels(segs.reference) },
    maxSeconds: Math.max(segs.driver.seconds, segs.reference.seconds),
  };
}

function lessonFor(pair: Ready, segs: Segments, evidence: Evidence[], template: LessonTemplate, text: VisualCoachingText, units: Units, language: Language) {
  const definition = templateById(template).build({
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
  return { definition, validation: validateLesson(definition, validationContext(segs, evidence)) };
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
    return { track: trackOut, cars: 'cars' in pair ? pair.cars ?? [] : [], car: 'car' in pair ? pair.car ?? null : null, cards: [], library: [], meta: null, reason: pair.reason };
  }
  const cards: LessonCard[] = [];
  const library: LessonCard[] = [];
  pair.track.areas.forEach((_, index) => {
    const corner = cornerOf(pair, index);
    if (!corner) return;
    const { segs, evidence } = corner;
    const areaTime = evidence.find((e) => e.id === 'ev-area-time');
    const delta = areaTime?.driverValue != null && areaTime.referenceValue != null ? areaTime.driverValue - areaTime.referenceValue : null;
    const pad = 20;
    const driverLine = thumbnailLine(segs.driver, segs.area.fromM - pad, segs.area.toM + pad);
    const referenceLine = thumbnailLine(segs.reference, segs.area.fromM - pad, segs.area.toM + pad);
    const thumbnail = driverLine.length > 1 && referenceLine.length > 1 ? { driver: driverLine, reference: referenceLine } : null;
    let recommended = false;
    for (const a of corner.assessments) {
      const { definition, validation } = lessonFor(pair, segs, evidence, a.template, text, units, language);
      // A lesson that fails validation is never offered
      if (validation.length) {
        console.error(`Visual Coaching: ${a.template} at ${pair.track.key} area ${index} failed validation:`, validation.slice(0, 5));
        continue;
      }
      const card: LessonCard = {
        areaIndex: index,
        template: a.template,
        recommended: !recommended,
        strength: a.strength,
        title: definition.title,
        areaName: segs.area.name,
        priority: definition.priority,
        difficulty: definition.difficulty,
        durationMs: definition.durationMs,
        finding: definition.finding,
        deltaSeconds: delta,
        thumbnail,
      };
      if (!recommended) cards.push(card);
      recommended = true;
      library.push(card);
    }
  });
  // The biggest measured loss first; the library by corner, the recommended lesson first in each
  const byLoss = (a: LessonCard, b: LessonCard) => (b.deltaSeconds ?? -Infinity) - (a.deltaSeconds ?? -Infinity);
  cards.sort(byLoss);
  return {
    track: trackOut,
    cars: pair.cars,
    car: pair.car,
    cards,
    library,
    meta: metaOf(pair.driver.lap, pair.driver.lapSeconds, pair.reference.ref, pair.reference.lapSeconds, units),
    reason: null,
  };
}

export class LessonNotAvailableError extends Error {
  constructor(public reason: 'noTrack' | 'noLaps' | 'noReference' | 'noArea' | 'noTemplate') {
    super(reason);
  }
}

export async function buildLesson(
  viewer: Viewer,
  { trackKey, car, areaIndex, lapId, template }: { trackKey: string; car: string | null; areaIndex: number; lapId: number | null; template: LessonTemplate | null },
  text: VisualCoachingText,
  units: Units,
  language: Language
): Promise<LessonPayload> {
  const pair = await loadPair(viewer, trackKey, car, lapId);
  if (pair.reason !== null) throw new LessonNotAvailableError(pair.reason);
  if (!Number.isInteger(areaIndex) || areaIndex < 0 || areaIndex >= pair.track.areas.length) throw new LessonNotAvailableError('noArea');
  const corner = cornerOf(pair, areaIndex);
  if (!corner) throw new LessonNotAvailableError('noArea');
  // The template asked for, if the laps can make it; the recommended one otherwise
  const chosen = template ? corner.assessments.find((a) => a.template === template) : corner.assessments[0];
  if (!chosen) throw new LessonNotAvailableError('noTemplate');
  const built = lessonFor(pair, corner.segs, corner.evidence, chosen.template, text, units, language);
  return {
    definition: built.definition,
    evidence: corner.evidence,
    segments: { driver: packSegment(corner.segs.driver), reference: packSegment(corner.segs.reference) },
    meta: metaOf(pair.driver.lap, pair.driver.lapSeconds, pair.reference.ref, pair.reference.lapSeconds, units),
    validation: built.validation,
    source: { kind: 'template', trackKey: pair.track.key, car: pair.car, areaIndex, lapId: pair.driver.lap.id, template: chosen.template },
  };
}

// A corner's candidate lessons for the Visual Lesson Generator (docs/visual-coaching.md, Phase 3): every lesson its
// templates build and validate, the recommended one first, with what the generator and its saved lesson need
export async function cornerCandidates(
  viewer: Viewer,
  { trackKey, car, areaIndex }: { trackKey: string; car: string | null; areaIndex: number },
  text: VisualCoachingText,
  units: Units,
  language: Language
) {
  const pair = await loadPair(viewer, trackKey, car, null);
  if (pair.reason !== null) throw new LessonNotAvailableError(pair.reason);
  if (!Number.isInteger(areaIndex) || areaIndex < 0 || areaIndex >= pair.track.areas.length) throw new LessonNotAvailableError('noArea');
  const corner = cornerOf(pair, areaIndex);
  if (!corner) throw new LessonNotAvailableError('noArea');
  const candidates: GeneratorCandidate[] = [];
  for (const a of corner.assessments) {
    const { definition, validation } = lessonFor(pair, corner.segs, corner.evidence, a.template, text, units, language);
    if (validation.length === 0) candidates.push({ template: a.template, finding: a.finding, strength: a.strength, definition });
  }
  if (candidates.length === 0) throw new LessonNotAvailableError('noTemplate');
  return {
    track: { key: pair.track.key, name: pair.track.name },
    car: pair.car,
    area: corner.segs.area,
    driverLapId: pair.driver.lap.id,
    referenceId: pair.reference.ref.id,
    evidence: corner.evidence,
    fingerprint: evidenceFingerprint(corner.evidence),
    formatters: formatters(units, LANGUAGE_LOCALES[language]),
    candidates,
    validation: validationContext(corner.segs, corner.evidence),
  };
}

export class StaleLessonError extends Error {
  constructor() {
    super('stale');
  }
}

// A saved lesson's payload: the same lap, reference and corner it was written from, measured again, played only when
// the evidence is exactly what it was then (the fingerprint), and validated again before it's sent
export async function storedLessonPayload(
  viewer: Viewer,
  stored: { trackKey: string; car: string; areaIndex: number; driverLapId: number; referenceId: string; fingerprint: string; definition: LessonDefinition },
  units: Units
): Promise<LessonPayload> {
  const pair = await loadPair(viewer, stored.trackKey, stored.car, stored.driverLapId, stored.referenceId);
  if (pair.reason !== null) throw new LessonNotAvailableError(pair.reason);
  if (pair.driver.lap.id !== stored.driverLapId || pair.reference.ref.id !== stored.referenceId) throw new StaleLessonError();
  const corner = stored.areaIndex < pair.track.areas.length ? cornerOf(pair, stored.areaIndex) : null;
  if (!corner) throw new LessonNotAvailableError('noArea');
  if (evidenceFingerprint(corner.evidence) !== stored.fingerprint) throw new StaleLessonError();
  return {
    definition: stored.definition,
    evidence: corner.evidence,
    segments: { driver: packSegment(corner.segs.driver), reference: packSegment(corner.segs.reference) },
    meta: metaOf(pair.driver.lap, pair.driver.lapSeconds, pair.reference.ref, pair.reference.lapSeconds, units),
    validation: validateLesson(stored.definition, validationContext(corner.segs, corner.evidence)),
  };
}

// Practice (docs/visual-coaching.md, Phase 6): one measured value of a corner, the evidence item a practice follows,
// on each of the driver's own clean laps of the car with track positions in a time window (newest first), against
// the same reference every time. Each lap is measured exactly as a lesson measures it. Laps that can't be measured
// (no positions, the corner not covered, the value missing) are skipped, never filled in.
export type PracticeLapValue = {
  lapId: number;
  completedAt: string;
  driverValue: number;
  referenceValue: number;
  conditions: ReturnType<typeof conditionsFromRecordedLap>;
  setupName: string | null;
};

export async function measurePracticeLaps(
  viewer: Viewer,
  {
    trackKey, car, areaIndex, referenceId, evidenceId, after = null, before = null, limit,
  }: { trackKey: string; car: string; areaIndex: number; referenceId: string; evidenceId: string; after?: string | null; before?: string | null; limit: number }
): Promise<{ values: PracticeLapValue[]; cleanLaps: number } | null> {
  const key = trackKey.trim().toLowerCase();
  const track = findTrackByKey(await readTracks(), key);
  if (!track || !track.lengthFeet || areaIndex < 0 || areaIndex >= track.areas.length) return null;
  const inWindow = (await ownLaps(viewer, key))
    .filter((l) => l.car === car && (after === null || l.completedAt > after) && (before === null || l.completedAt <= before))
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  if (inWindow.length === 0) return { values: [], cleanLaps: 0 };
  let reference: Awaited<ReturnType<typeof pickReference>> = null;
  const values: PracticeLapValue[] = [];
  // Read at most twice the laps wanted, so a run of laps without positions can't read the whole history
  for (const lap of inWindow.slice(0, limit * 2)) {
    if (values.length >= limit) break;
    const read = await readLap(viewer, lap);
    if (!read || positionShare(read.samples) <= 0.9) continue;
    reference ??= await pickReference(viewer, lap, key, referenceId);
    if (!reference) return null;
    const segs = areaSegments(track, areaIndex, read, reference);
    if (!segs) continue;
    const item = lessonEvidence(segs.driver, segs.reference, segs.area.fromM, segs.area.toM).find((e) => e.id === evidenceId);
    if (!item || item.driverValue === null || item.referenceValue === null || !Number.isFinite(item.driverValue) || !Number.isFinite(item.referenceValue)) continue;
    values.push({
      lapId: lap.id,
      completedAt: lap.completedAt,
      driverValue: item.driverValue,
      referenceValue: item.referenceValue,
      conditions: conditionsFromRecordedLap(lap.conditions),
      setupName: lap.setupName,
    });
  }
  return { values, cleanLaps: inWindow.length };
}
