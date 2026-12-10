// Corner-by-corner features of an Expert Reference (docs/expert-references.md), measured from its own samples, for the
// Reference Analysis tab now and, later, the AI engineers (which get these numbers, never thousands of samples). Pure.
//
// A braking zone starts where the brake rises past BRAKE_ON and ends where it falls back under BRAKE_OFF; brushes of
// the brake shorter than MIN_ZONE_M are left out. Around each: speed at the brakepoint, peak pressure and where,
// release, trail braking (from the peak to the release), the slowest point after it (the apex, as far as telemetry
// alone can say), where the throttle comes back and reaches full, the gear at the slowest point, and the exit speed
// (at full throttle, or EXIT_WINDOW_M after the apex). Distances are the reference's own meters from the line.

import type { NormalizedReference } from './normalize.ts';

export const BRAKE_ON = 0.05;
export const BRAKE_OFF = 0.02;
export const THROTTLE_ON = 0.1;
export const THROTTLE_FULL = 0.98;
const MIN_ZONE_M = 8;
const EXIT_WINDOW_M = 150;
// Zones closer than this are one zone (a driver modulating the pedal)
const MERGE_GAP_M = 15;

export type BrakingZone = {
  index: number;
  brakeOnM: number;
  brakeOnSpeed: number | null;
  peakBrake: number;
  peakBrakeM: number;
  releaseM: number;
  brakingDistanceM: number;
  trailBrakingS: number | null;
  apexM: number | null;
  minSpeed: number | null;
  gearAtApex: number | null;
  throttleOnM: number | null;
  fullThrottleM: number | null;
  exitSpeed: number | null;
  peakSteering: number | null;
  timeS: number | null;
};

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

export function brakingZones(ref: NormalizedReference): BrakingZone[] {
  const d = ref.channels.LapDist?.values;
  const brake = ref.channels.Brake?.values;
  if (!d || !brake) return [];
  const speed = ref.channels.Speed?.values ?? null;
  const throttle = ref.channels.Throttle?.values ?? null;
  const gear = ref.channels.Gear?.values ?? null;
  const steer = ref.channels.SteeringWheelAngle?.values ?? null;
  const time = ref.channels.LapTime?.values ?? null;
  const n = d.length;

  // Raw on/off spans
  const spans: [number, number][] = [];
  let start = -1;
  for (let i = 0; i < n; i++) {
    const b = brake[i];
    if (start < 0 && finite(b) && b > BRAKE_ON) start = i;
    else if (start >= 0 && (!finite(b) || b < BRAKE_OFF)) {
      spans.push([start, i]);
      start = -1;
    }
  }
  if (start >= 0) spans.push([start, n - 1]);
  // Merge spans a few meters apart, then drop brushes
  const merged: [number, number][] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && finite(d[span[0]]) && finite(d[last[1]]) && d[span[0]]! - d[last[1]]! < MERGE_GAP_M) last[1] = span[1];
    else merged.push([...span]);
  }
  const zones = merged.filter(([a, b]) => finite(d[a]) && finite(d[b]) && d[b]! - d[a]! >= MIN_ZONE_M);

  return zones.map(([a, b], index) => {
    let peak = a;
    for (let i = a; i <= b; i++) if (finite(brake[i]) && brake[i]! > (brake[peak] ?? -1)) peak = i;
    // The slowest point from the brakepoint until the throttle is full again (or the next zone)
    const nextZone = zones[index + 1]?.[0] ?? n - 1;
    let apex: number | null = null;
    let throttleOn: number | null = null;
    let full: number | null = null;
    for (let i = a; i <= nextZone; i++) {
      if (speed && finite(speed[i]) && (apex === null || speed[i]! < speed[apex]!)) apex = i;
      if (i > b && throttle && finite(throttle[i])) {
        if (throttleOn === null && throttle[i]! >= THROTTLE_ON) throttleOn = i;
        if (throttleOn !== null && throttle[i]! >= THROTTLE_FULL) {
          full = i;
          break;
        }
      }
    }
    if (!speed) apex = null;
    let exit: number | null = full;
    if (exit === null && apex !== null) {
      exit = apex;
      while (exit < nextZone && finite(d[exit]) && d[exit]! - d[apex]! < EXIT_WINDOW_M) exit++;
    }
    let peakSteer: number | null = null;
    if (steer) {
      for (let i = a; i <= (exit ?? b); i++) if (finite(steer[i]) && (peakSteer === null || Math.abs(steer[i]!) > Math.abs(peakSteer))) peakSteer = steer[i]!;
    }
    const at = (values: (number | null)[] | null, i: number | null) => (values && i !== null && finite(values[i]) ? values[i]! : null);
    const trail = time && finite(time[b]) && finite(time[peak]) ? time[b]! - time[peak]! : null;
    const zoneTime = time && exit !== null && finite(time[exit]) && finite(time[a]) ? time[exit]! - time[a]! : null;
    return {
      index: index + 1,
      brakeOnM: d[a]!,
      brakeOnSpeed: at(speed, a),
      peakBrake: brake[peak]!,
      peakBrakeM: d[peak]!,
      releaseM: d[b]!,
      brakingDistanceM: d[b]! - d[a]!,
      trailBrakingS: trail,
      apexM: at(d, apex),
      minSpeed: at(speed, apex),
      gearAtApex: at(gear, apex),
      throttleOnM: at(d, throttleOn),
      fullThrottleM: at(d, full),
      exitSpeed: at(speed, exit),
      peakSteering: peakSteer,
      timeS: zoneTime,
    };
  });
}
