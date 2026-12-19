import { areaSpan, areaStats, lapSamplesFromText, lapTimeToSeconds, sameTrackName, type Track } from './lapData.ts';
import { speedFromMetersPerSecond, SPEED_UNIT, type Units } from './units.ts';

// The driver's Target Lap as the Race Engineer knows it (src/lib/raceEngineer.ts): whether one is set, whose lap it
// is, its time, and what it does in each focus area (time, peak brake, minimum and exit speed, gear at the slowest
// point), measured from its own CSV, so the engineer can answer "what does my Target Lap do in T4" before any lap of
// the session has uploaded. Never where on the track anything happens: the focus areas are named, never placed.
// Pure: the caller reads the Target Lap (targetLap.ts) and the Track Data track.

export type EngineerTargetLapArea = {
  name: string;
  seconds: number;
  maxBrakePct: number;
  minSpeed: number;
  exitSpeed: number;
  gear: number | null;
};

export type EngineerTargetLap =
  | { status: 'none' }
  // Its file name names another track, so it gives no targets here
  | { status: 'otherTrack'; track: string; car: string | null; driver: string | null; lapSeconds: number | null }
  | {
      status: 'set';
      fileName: string;
      driver: string | null;
      car: string | null;
      track: string | null;
      lapSeconds: number | null;
      // In the track's focus areas, in their order; empty when the track has none in Track Data
      areas: EngineerTargetLapArea[];
    };

export type LapNameParts = { driver: string; car: string; track: string; lapTime: string } | null;

// A file name's "01.50.486" in seconds; null when it isn't one
function lapTimeSeconds(text: string | null | undefined): number | null {
  if (!text) return null;
  const seconds = lapTimeToSeconds(text);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export function summarizeTargetLap(
  lap: { fileName: string; csv: string } | null,
  parts: LapNameParts,
  track: Track | null,
  liveTrackNames: string[],
  units: Units
): EngineerTargetLap {
  if (!lap) return { status: 'none' };
  const lapSeconds = lapTimeSeconds(parts?.lapTime);
  const names = liveTrackNames.filter(Boolean);
  if (parts && names.length > 0 && !names.some((name) => sameTrackName(parts.track, name))) {
    return { status: 'otherTrack', track: parts.track, car: parts.car, driver: parts.driver, lapSeconds };
  }
  const samples = track ? lapSamplesFromText(lap.csv) : null;
  const areas: EngineerTargetLapArea[] = [];
  if (samples && track) {
    for (const area of track.areas) {
      if (area.start === null || area.end === null) continue;
      const stats = areaStats(samples, lapSeconds ?? 1, area.start, area.end);
      if (!stats || !lapSeconds) continue;
      const span = areaSpan(samples.pcts, area.start, area.end);
      let gear: number | null = null;
      if (span) {
        let slowest = Infinity;
        for (let i = Math.max(0, Math.ceil(span.startIndex)); i <= Math.floor(span.endIndex) && i < samples.speeds.length; i++) {
          const g = samples.gears[i];
          if (samples.speeds[i] < slowest && Number.isFinite(g) && g > 0) {
            slowest = samples.speeds[i];
            gear = g;
          }
        }
      }
      areas.push({
        name: area.name,
        seconds: Math.round(stats.seconds * 1000) / 1000,
        maxBrakePct: Math.round(stats.maxBrake * 100),
        minSpeed: Math.round(speedFromMetersPerSecond(stats.minSpeed, units)),
        exitSpeed: Math.round(speedFromMetersPerSecond(stats.exitSpeed, units)),
        gear,
      });
    }
  }
  return {
    status: 'set',
    fileName: lap.fileName,
    driver: parts?.driver ?? null,
    car: parts?.car ?? null,
    track: parts?.track ?? null,
    lapSeconds,
    areas,
  };
}

const time = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return m > 0 ? `${m}:${s.toFixed(3).padStart(6, '0')}` : `${s.toFixed(3)} s`;
};

// The Target Lap as lines of facts for the engineer's prompt; bestLapSeconds is the driver's best of the session
export function targetLapFacts(target: EngineerTargetLap | null | undefined, units: Units, bestLapSeconds?: number | null): string[] {
  if (!target) return [];
  if (target.status === 'none') {
    return ['Target Lap: the driver has no Target Lap set (they set one in Debrief Coach on the website), so there are no Target Lap figures.'];
  }
  if (target.status === 'otherTrack') {
    return [
      `Target Lap: the driver's Target Lap is of ${target.track}${target.car ? ` in the ${target.car}` : ''}` +
        `${target.lapSeconds ? ` (${time(target.lapSeconds)})` : ''}, not this track, so it gives no targets here; ` +
        'they can set one of this track in Debrief Coach.',
    ];
  }
  const whose = [target.driver ? `driven by ${target.driver}` : null, target.car ? `in the ${target.car}` : null, target.track ? `at ${target.track}` : null]
    .filter(Boolean)
    .join(' ');
  const facts = [
    `Target Lap: the driver has a Target Lap set${target.lapSeconds ? `, a ${time(target.lapSeconds)}` : ''}${whose ? ` ${whose}` : ''}. ` +
      'It is the lap their focus area targets (brakepoint, brake pressure, throttle pickup) and the brake beeps come from.',
  ];
  if (target.lapSeconds && bestLapSeconds && bestLapSeconds > 0) {
    const diff = bestLapSeconds - target.lapSeconds;
    facts.push(
      `Your best lap this session is ${Math.abs(diff).toFixed(3)} s ${diff >= 0 ? 'slower' : 'faster'} than the Target Lap.`
    );
  }
  if (target.areas.length > 0) {
    const speed = SPEED_UNIT[units];
    facts.push(
      'The Target Lap in each focus area: ' +
        target.areas
          .map(
            (a) =>
              `${a.name} ${a.seconds.toFixed(2)} s` +
              ` (peak brake ${a.maxBrakePct}%, minimum ${a.minSpeed} ${speed}, exit ${a.exitSpeed} ${speed}` +
              `${a.gear ? `, gear ${a.gear} at its slowest` : ''})`
          )
          .join('; ') +
        '.'
    );
  }
  return facts;
}
