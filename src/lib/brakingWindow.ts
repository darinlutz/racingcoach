// Lap-position stretches where the brakes are on, for Lap Compare's Braking Window overlay. Grid units match
// TelemetryCursor: Brake in %, steering in degrees (right positive). Union of the two laps: shade if either is on
// the brakes; trail if that same lap is also steering.

export const BRAKING_WINDOW_PEDAL_PCT = 5;
export const BRAKING_WINDOW_STEER_DEG = 5;

export type BrakingWindowKind = 'brake' | 'trail';
export type BrakingWindowSpan = { from: number; to: number; kind: BrakingWindowKind };

function on(values: number[] | null | undefined, i: number, threshold: number): boolean {
  const value = values?.[i];
  return value != null && Number.isFinite(value) && Math.abs(value) > threshold;
}

function merge(pcts: number[], flags: boolean[], kind: BrakingWindowKind): BrakingWindowSpan[] {
  const spans: BrakingWindowSpan[] = [];
  let start: number | null = null;
  for (let i = 0; i <= flags.length; i++) {
    if (i < flags.length && flags[i]) {
      if (start === null) start = i;
    } else if (start !== null) {
      spans.push({ from: pcts[start], to: pcts[Math.max(start, i - 1)], kind });
      start = null;
    }
  }
  return spans;
}

export function brakingWindowSpans(
  pcts: number[],
  brakes: [number[] | null, number[] | null],
  steerings: [number[] | null, number[] | null]
): BrakingWindowSpan[] {
  if (pcts.length === 0) return [];
  const brake: boolean[] = [];
  const trail: boolean[] = [];
  for (let i = 0; i < pcts.length; i++) {
    const tBrake = on(brakes[0], i, BRAKING_WINDOW_PEDAL_PCT);
    const cBrake = on(brakes[1], i, BRAKING_WINDOW_PEDAL_PCT);
    const tTrail = tBrake && on(steerings[0], i, BRAKING_WINDOW_STEER_DEG);
    const cTrail = cBrake && on(steerings[1], i, BRAKING_WINDOW_STEER_DEG);
    trail[i] = tTrail || cTrail;
    brake[i] = (tBrake || cBrake) && !trail[i];
  }
  return [...merge(pcts, brake, 'brake'), ...merge(pcts, trail, 'trail')];
}
