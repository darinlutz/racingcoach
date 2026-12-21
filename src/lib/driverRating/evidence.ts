import { readCars, type Car } from '@/lib/carData';
import { readRatingLapCsvs, type RatingLapRow } from '@/lib/collectorLaps';
import { measureDebriefSession } from '@/lib/debriefSession';
import { isWetCondition, trackCondition } from '@/lib/engineering/weatherContext';
import { listExpertLaps, readExpertLap, type ExpertLapInfo } from '@/lib/expertLaps';
import { lapSamplesFromText, lapTimeToSeconds, sameTrackName, type Track } from '@/lib/lapData';
import { findTrackByKey, namesSameTrack, readTracks, toLapTrack, type TrackData } from '@/lib/tracks';
import type { AreaInput, LapInput, ReferenceInput, SessionInput } from './session';
import { spreadSample, type FoundSession } from './sessionFinder';

// Builds a session's SessionInput (session.ts) from the driver's uploaded laps: their details from "CollectorLaps",
// each lap's focus area measurements from its CSV through measureDebriefSession, the very code Debrief Coach and the
// coaches use, and the expert reference, an Expert Lap of the same simulator, car and track measured through the same
// focus areas. Only the measurements leave this module; the CSVs are read, measured and dropped.

// How many laps of one session have their CSVs measured: the rest still count by their lap times, incidents and flags
export const MAX_MEASURED_LAPS = 40;

export type RatingCatalog = { tracks: TrackData[]; cars: Car[]; expertLaps: ExpertLapInfo[] };

export async function readRatingCatalog(): Promise<RatingCatalog> {
  const [tracks, cars, expertLaps] = await Promise.all([readTracks(), readCars().catch(() => []), listExpertLaps().catch(() => [])]);
  return { tracks, cars, expertLaps };
}

const lower = (s: string) => s.trim().toLowerCase();

// The lap's conditions as wet or dry; null when they weren't recorded or say nothing about the surface
export function lapWet(conditions: RatingLapRow['conditions']): boolean | null {
  if (!conditions) return null;
  const condition = trackCondition(conditions.trackWetness, conditions.precipitation, conditions.declaredWet);
  return condition === 'unknown' ? null : isWetCondition(condition);
}

// Car Data's car type for the car, by name (case ignored); null when Car Data doesn't have it
export function carClassOf(car: string, cars: readonly Car[]): string | null {
  return cars.find((c) => lower(c.name) === lower(car))?.racingDiscipline ?? null;
}

// The Expert Lap of this simulator, car and track (by Track Data's name or the collector's)
export function findExpertLap(session: Pick<FoundSession, 'simulator' | 'car' | 'track'>, track: TrackData | undefined, expertLaps: readonly ExpertLapInfo[]) {
  return (
    expertLaps.find(
      (e) => e.simulator === session.simulator && lower(e.car) === lower(session.car) && namesSameTrack(e.track, session.track, track)
    ) ??
    // A car named a little differently by the lap file than by the collector isn't guessed at: exact names only
    null
  );
}

type MeasuredReference = { lapSeconds: number; areas: Map<string, { seconds: number; minSpeedMph: number; exitSpeedMph: number }> };

// Expert Laps measured through a track's focus areas, kept 30 minutes by lap, upload and track
const referenceCache = new Map<string, { at: number; value: MeasuredReference | null }>();
const REFERENCE_TTL_MS = 30 * 60_000;

async function measuredReference(expert: ExpertLapInfo, track: Track | null): Promise<MeasuredReference | null> {
  const key = `${expert.id}|${expert.uploadedAt}|${track?.name ?? ''}|${track?.areas.map((a) => `${a.start}-${a.end}`).join(',') ?? ''}`;
  const cached = referenceCache.get(key);
  if (cached && Date.now() - cached.at < REFERENCE_TTL_MS) return cached.value;
  let value: MeasuredReference | null = null;
  const lapSeconds = lapTimeToSeconds(expert.lapTime);
  if (lapSeconds > 0) {
    const areas = new Map<string, { seconds: number; minSpeedMph: number; exitSpeedMph: number }>();
    if (track && track.areas.length > 0) {
      const lap = await readExpertLap(expert.id);
      if (lap) {
        const measured = measureDebriefSession(track, expert.car, [{ id: 'reference', lapSeconds, samples: lapSamplesFromText(lap.csv) }]);
        for (const area of measured.areas) {
          const run = area.runs[0];
          if (run) areas.set(area.name, { seconds: run.seconds, minSpeedMph: run.minSpeedMph, exitSpeedMph: run.exitSpeedMph });
        }
      }
    }
    value = { lapSeconds, areas };
  }
  referenceCache.set(key, { at: Date.now(), value });
  return value;
}

export function toLapInput(lap: RatingLapRow): LapInput {
  return {
    id: String(lap.id),
    lapNumber: lap.lapNumber,
    lapSeconds: lap.lapTimeSeconds,
    incidents: Number.isFinite(lap.incidents) ? lap.incidents : null,
    offTrack: lap.offTrack,
    pitRoad: lap.pitRoad,
    pitOut: lap.pitOut,
    flags: lap.flags,
    missingSamplesPct: lap.samples > 0 ? (100 * lap.missingSamples) / lap.samples : 100,
    wet: lapWet(lap.conditions),
    trackTempC: lap.conditions?.trackTempC ?? null,
  };
}

export async function buildSessionInput(userId: number, session: FoundSession<RatingLapRow>, catalog: RatingCatalog): Promise<SessionInput> {
  const trackData = findTrackByKey(catalog.tracks, session.trackKey) ?? catalog.tracks.find((t) => sameTrackName(t.name, session.track));
  const track = trackData ? toLapTrack(trackData) : null;
  const laps = session.laps.map(toLapInput);

  // The focus areas, from up to MAX_MEASURED_LAPS of the laps that can count for technique (not pit road laps)
  let areas: AreaInput[] = [];
  const expert = findExpertLap(session, trackData, catalog.expertLaps);
  const reference = expert ? await measuredReference(expert, track) : null;
  if (track && track.areas.length > 0) {
    const candidates = spreadSample(
      session.laps.filter((l) => !l.pitRoad && !l.pitOut && l.lapTimeSeconds > 0),
      MAX_MEASURED_LAPS
    );
    const csvs = await readRatingLapCsvs(userId, candidates.map((l) => l.id));
    const measured = candidates.flatMap((lap) => {
      const csv = csvs.get(lap.id);
      return csv ? [{ id: String(lap.id), lapSeconds: lap.lapTimeSeconds, samples: lapSamplesFromText(csv) }] : [];
    });
    if (measured.length > 0) {
      const debrief = measureDebriefSession(track, session.car, measured);
      areas = debrief.areas.map((area) => ({
        name: area.name,
        reference: reference?.areas.get(area.name) ?? null,
        runs: area.runs.map((run) => ({
          lap: run.lap,
          seconds: run.seconds,
          brakeFeet: run.brakeFeet,
          maxBrakePct: run.maxBrakePct,
          minSpeedMph: run.minSpeedMph,
          exitSpeedMph: run.exitSpeedMph,
          brakeAtTurnInPct: run.braking?.brakeAtTurnInPct ?? null,
          coastSeconds: run.braking?.coastSeconds ?? null,
          throttleCorrections: run.throttle?.reapplications ?? null,
          pickupFeet: run.throttle?.pickupFeet ?? null,
          pickupToFullSeconds: run.throttle?.pickupToFullSeconds ?? null,
          steeringMaxDeg: run.steering?.maxDeg ?? null,
          steeringReversals: run.steering?.reversals ?? null,
          peakSideslipDeg: run.balance?.peakSideslipDeg ?? null,
          lineOffsetM: run.line?.maxOffsetM ?? null,
          isLineReference: area.lineReference === run.lap,
        })),
      }));
    }
  }

  const referenceInput: ReferenceInput | null =
    expert && reference
      ? {
          id: `expertLap:${expert.id}`,
          source: 'expertLap',
          label: `Expert Lap ${expert.lapTime}`,
          lapSeconds: reference.lapSeconds,
          // Expert Laps don't record their conditions: session.ts treats them as unknown (lower confidence) and only
          // compares a dry session with them
          wet: null,
          trackTempC: null,
        }
      : null;

  const setupFixed = session.laps.some((l) => l.setupFixed === true) ? true : session.laps.some((l) => l.setupFixed === false) ? false : null;
  return {
    key: session.key,
    simulator: session.simulator,
    car: session.car,
    carClass: carClassOf(session.car, catalog.cars),
    track: trackData?.name ?? session.track,
    trackKey: session.trackKey,
    trackLengthFeet: trackData?.lengthFeet ?? null,
    startedAt: session.startedAt.toISOString(),
    endedAt: session.endedAt.toISOString(),
    setupFixed,
    laps,
    areas,
    reference: referenceInput,
  };
}
