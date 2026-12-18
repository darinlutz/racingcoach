// Builds the Debrief Coach's session data: every lap measured in every focus area. The browser builds it from
// dropped or recorded lap files (buildDebriefSession); the In-Car AI Coach builds it on the server from the
// collector's uploaded CSVs (measureDebriefSession).

import { balanceDetail, brakingDetail, gearDetail, lineDetail, steeringDetail, throttleDetail } from '@/lib/areaInputs';
import type { DebriefSession } from '@/lib/debriefCoach';
import { calibrationForCar } from '@/lib/rotationModelConfig';
import {
  areaStats,
  areaTrace,
  brakeFeet,
  lapTimeToSeconds,
  MPH_PER_METER_PER_SECOND,
  readLapSamples,
  type LapFile,
  type LapSamples,
  type Track,
} from '@/lib/lapData';
import { lapSegmentTimes } from '@/lib/optimalLap';
import { lapShifting } from '@/lib/shifting';

// Each lap's name, shown in the app and used by the agent, e.g. "Lap 3": iRacing's lap numbers (as the recorded
// laps list shows them) when every lap has one and no two share it, else the laps' order, from Lap 1
export function lapNames(laps: LapFile[]) {
  const numbers = laps.map((lap) => lap.lapNumber);
  const useNumbers = numbers.every((n) => n !== undefined) && new Set(numbers).size === numbers.length;
  return laps.map((lap, i) => `Lap ${useNumbers ? lap.lapNumber : i + 1}`);
}

export type MeasuredLap = { id: string; lapSeconds: number; samples: LapSamples };

// Also times every lap through every part of the track (segments), for the coach's theoretical lap (optimalLap.ts)
export async function buildDebriefSession(track: Track, laps: LapFile[]): Promise<DebriefSession> {
  const samples = await Promise.all(laps.map((lap) => readLapSamples(lap.file)));
  const names = lapNames(laps);
  const measured = laps.map((lap, i) => ({ id: names[i], lapSeconds: lapTimeToSeconds(lap.lapTime), samples: samples[i] }));
  return { ...measureDebriefSession(track, laps[0].carName, measured), segments: lapSegmentTimes(track, measured) };
}

export function measureDebriefSession(track: Track, car: string, laps: MeasuredLap[]): DebriefSession {
  const areas = track.areas.flatMap((area) => {
    const { start, end } = area;
    if (start === null || end === null) return [];

    const measured = laps.flatMap((lap) => {
      const stats = areaStats(lap.samples, lap.lapSeconds, start, end);
      const trace = areaTrace(lap.samples, lap.lapSeconds, start, end);
      return stats && trace ? [{ lap, stats, trace }] : [];
    });

    // The driving line is compared with the fastest lap through the area that has track positions
    const reference = measured
      .filter((m) => m.trace.positions)
      .reduce<(typeof measured)[number] | null>((best, m) => (!best || m.stats.seconds < best.stats.seconds ? m : best), null);

    const runs = measured.map(({ lap, stats, trace }) => ({
      lap: lap.id,
      seconds: stats.seconds,
      brakeFeet: stats.brakePct === null || !track.lengthFeet ? null : brakeFeet(stats.brakePct, track.lengthFeet),
      maxBrakePct: stats.maxBrake * 100,
      minSpeedMph: stats.minSpeed * MPH_PER_METER_PER_SECOND,
      exitSpeedMph: stats.exitSpeed * MPH_PER_METER_PER_SECOND,
      braking: brakingDetail(trace, track.lengthFeet),
      throttle: throttleDetail(trace, track.lengthFeet),
      steering: steeringDetail(trace) ?? undefined,
      balance: balanceDetail(trace),
      gears: gearDetail(trace),
      line: reference ? lineDetail(trace, reference.trace) : null,
    }));

    return [
      {
        name: area.name,
        targetSeconds: area.targetSeconds,
        range: `${(start * 100).toFixed(0)}%-${(end * 100).toFixed(0)}%`,
        brakepointTarget: area.brakepointTarget,
        maxBrakeTarget: area.maxBrakeTarget,
        lineReference: reference ? reference.lap.id : null,
        runs,
      },
    ];
  });

  return {
    track: track.fileName,
    targetLapSeconds: track.targetLapSeconds,
    car,
    rotationCalibrated: Boolean(calibrationForCar(car)),
    laps: laps.map((lap) => ({ id: lap.id, lapTime: lap.lapSeconds, shifting: lapShifting(lap.samples, lap.lapSeconds, track.lengthFeet) })),
    areas,
  };
}
