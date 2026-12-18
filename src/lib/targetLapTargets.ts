import { areaSpan, areaStats, lapTimeToSeconds, brakeFeet, lapSamplesFromText, sameTrackName, type Track } from './lapData';
import { lapFileNameParts, readTargetLap, targetLapTrackName } from './targetLap';
import { lapCsvTrackLengthFeet } from './trackLengths';

// The focus areas' targets (brakepoint, max brake pressure, throttle pickup) everywhere they're used: the overlay,
// the brake beeps, Debrief Coach, Multi-Lap Analysis and the In-Car AI Coach. They only ever come from the user's
// Target Lap (src/lib/targetLap.ts), never from Track Data, so without a Target Lap of the track there are none.

export type TargetLap = { fileName: string; csv: string };

// A Track with its areas' targets from the Target Lap: where it first brakes in each area (feet from the
// start/finish line), its max brake there (%), and where the throttle comes back after that braking (feet); null
// for one it doesn't have, and all null without a lap. Feet need the track's length: iRacing's (Track Data's
// lengthFeet) or the lap's own.
export function withTargetLap(track: Track, lap: TargetLap | null): Track {
  const parts = lap && lapFileNameParts(lap.fileName);
  const targetLapSeconds = parts ? lapTimeToSeconds(parts.lapTime) : undefined;
  const samples = lap ? lapSamplesFromText(lap.csv) : null;
  const lengthFeet = lap ? (track.lengthFeet ?? lapCsvTrackLengthFeet(lap.csv)) : null;
  const feet = (pct: number | null | undefined) => (pct != null && lengthFeet ? brakeFeet(pct, lengthFeet) : null);
  return {
    ...track,
    targetLapSeconds: targetLapSeconds || undefined,
    areas: track.areas.map((area) => {
      const stats = samples && area.start !== null && area.end !== null ? areaStats(samples, targetLapSeconds || 1, area.start, area.end) : null;
      return {
        ...area,
        targetSeconds: targetLapSeconds && stats?.seconds ? stats.seconds : undefined,
        brakepointTarget: feet(stats?.brakePct),
        maxBrakeTarget: stats ? Math.round(stats.maxBrake * 100) : null,
        throttlePickupTarget: feet(stats?.throttlePct),
      };
    }),
  };
}

// The Target Lap's largest steering wheel angle in each of a track's areas (degrees, either way; the overlay's Max
// Wheel° box and its Wheel° Diff), and where it was (feet from the start/finish line, the overlay's Wheel Point
// Diff; null without the track's length), in the areas' order; null for an area it doesn't cover or has no
// steering in, and all null without a lap
export function targetMaxSteering(
  track: Track,
  lap: TargetLap | null,
): ({ degrees: number; feet: number | null } | null)[] {
  const samples = lap ? lapSamplesFromText(lap.csv) : null;
  const lengthFeet = lap ? (track.lengthFeet ?? lapCsvTrackLengthFeet(lap.csv)) : null;
  return track.areas.map((area) => {
    if (!samples || area.start === null || area.end === null) return null;
    // An area that crosses the start/finish line ends on the next lap
    const span = areaSpan(samples.pcts, area.start, area.end);
    if (!span) return null;
    const { startIndex, endIndex, shift } = span;
    let max: number | null = null;
    let at = -1;
    for (let i = Math.max(0, Math.ceil(startIndex)); i <= Math.floor(endIndex) && i < samples.steerings.length; i++) {
      const steering = Math.abs(samples.steerings[i]);
      if (Number.isFinite(steering) && (max === null || steering > max)) {
        max = steering;
        at = i;
      }
    }
    if (max === null) return null;
    const pct = samples.pcts[at] - shift;
    return {
      degrees: Math.round(((max * 180) / Math.PI) * 10) / 10,
      feet: lengthFeet && Number.isFinite(pct) ? brakeFeet(pct, lengthFeet) : null,
    };
  });
}

// Whether a Target Lap is of a track: its file name names the track, or doesn't follow the Garage 61 / RacingCoach
// naming (then it can't be told, and it's taken as this track when `unnamedMatches`)
export function targetLapIsOf(lap: TargetLap, trackNames: string[], unnamedMatches: boolean): boolean {
  const lapTrack = targetLapTrackName(lap.fileName);
  return lapTrack === null ? unnamedMatches : trackNames.some((name) => sameTrackName(lapTrack, name));
}

// The user's tracks (lapData shape) with targets from their Target Lap on the track it's of, and none on the others
export async function tracksWithTargetLap(userId: number, tracks: Track[]): Promise<Track[]> {
  const lap = await readTargetLap(userId);
  return tracks.map((track) => withTargetLap(track, lap && targetLapIsOf(lap, [track.fileName], false) ? lap : null));
}
