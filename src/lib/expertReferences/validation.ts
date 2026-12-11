// Checks on an Expert Reference before it's saved and whenever it's revalidated (docs/expert-references.md). Each check
// is data (an id, a level and its numbers), so the page words it in the user's language
// (expertReferences.checks in the dictionaries). Pure.
//
// fail: the reference can't be used (saved as invalid, or refused when a required channel is missing)
// warn: usable, with something the user should know (partial lap, coarse resolution, a unit that didn't check out)
// pass / info: what was checked, and what was found

import { EXPECTED_CANONICAL, REQUIRED_CANONICAL, VRS_CHANNELS } from './channels.ts';
import type { NormalizedReference } from './normalize.ts';
import type { ParsedProviderFile, ProviderDataset } from './vrsProvider.ts';

export type CheckLevel = 'pass' | 'info' | 'warn' | 'fail';
export type Check = { id: CheckId; level: CheckLevel; values?: Record<string, string | number> };
export type ValidationStatus = 'valid' | 'warnings' | 'invalid';
export type ValidationResult = { status: ValidationStatus; checks: Check[]; validatedAt: string; validatorVersion: string };

export const VALIDATOR_VERSION = '1.0.0';

export const CHECK_IDS = [
  'requiredChannels',
  'expectedChannels',
  'unknownChannels',
  'unverifiedChannels',
  'duplicateDatasets',
  'sampleCount',
  'resolution',
  'resampling',
  'distanceMonotonic',
  'distanceDuplicates',
  'timeMonotonic',
  'timeDuplicates',
  'coverage',
  'trackLength',
  'speedUnits',
  'distanceFeet',
  'pedalRange',
  'steeringRange',
  'gearValues',
  'yawRateHeading',
  'positions',
  'missingValues',
] as const;
export type CheckId = (typeof CHECK_IDS)[number];

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
const r = (v: number, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;

// The resolution a reference should have to coach from: coarser than this is a warning
export const COARSE_RESOLUTION_M = 10;

export function validateReference(
  ref: NormalizedReference,
  dataset: ProviderDataset,
  file: Pick<ParsedProviderFile, 'datasetsFound' | 'datasets'>,
  now: Date = new Date()
): ValidationResult {
  const checks: Check[] = [];
  const add = (id: CheckId, level: CheckLevel, values?: Record<string, string | number>) => checks.push({ id, level, values });
  const ch = (name: string) => ref.channels[name]?.values ?? null;

  // Channels
  const missingRequired = REQUIRED_CANONICAL.filter((c) => !ref.channels[c]);
  add('requiredChannels', missingRequired.length ? 'fail' : 'pass', missingRequired.length ? { channels: missingRequired.join(', ') } : undefined);
  const missingExpected = EXPECTED_CANONICAL.filter((c) => !ref.channels[c] && !missingRequired.includes(c));
  if (missingExpected.length) add('expectedChannels', 'warn', { channels: missingExpected.join(', ') });
  if (ref.unknownChannels.length) add('unknownChannels', 'info', { channels: ref.unknownChannels.join(', ') });
  const unverified = Object.values(ref.channels).filter((c) => c.validation === 'unverified').map((c) => c.canonical);
  if (unverified.length) add('unverifiedChannels', 'info', { channels: unverified.join(', ') });
  const duplicates = file.datasetsFound - file.datasets.length;
  if (duplicates > 0) add('duplicateDatasets', 'info', { found: file.datasetsFound, distinct: file.datasets.length });

  // Samples and resolution
  add('sampleCount', ref.sampleCount < 50 ? 'fail' : 'info', { samples: ref.sampleCount });
  const spacing = ref.resolution.averageSpacingM;
  if (spacing !== null) add('resolution', spacing > COARSE_RESOLUTION_M ? 'warn' : 'info', { spacing: r(spacing, 2), min: r(ref.resolution.minSpacingM ?? 0, 2), max: r(ref.resolution.maxSpacingM ?? 0, 2) });
  add('resampling', 'info', { basis: ref.sampleBasis, origin: ref.resolution.origin, quantized: ref.resolution.distanceQuantized ? 1 : 0 });

  // Missing values inside channels
  const withGaps = Object.values(ref.channels).filter((c) => c.values.some((v) => v === null)).map((c) => c.canonical);
  if (withGaps.length) add('missingValues', 'warn', { channels: withGaps.join(', ') });

  // Monotonic distance and time
  const order = (values: (number | null)[]) => {
    let [backwards, repeats] = [0, 0];
    let prev: number | null = null;
    for (const v of values) {
      if (!finite(v)) continue;
      if (prev !== null) {
        if (v < prev) backwards++;
        else if (v === prev) repeats++;
      }
      prev = v;
    }
    return { backwards, repeats };
  };
  const distance = ch('LapDist');
  if (distance) {
    const { backwards, repeats } = order(distance);
    add('distanceMonotonic', backwards ? 'fail' : 'pass', backwards ? { count: backwards } : undefined);
    if (repeats) add('distanceDuplicates', 'warn', { count: repeats });
  }
  const time = ch('LapTime');
  if (time) {
    const { backwards, repeats } = order(time);
    add('timeMonotonic', backwards ? 'fail' : 'pass', backwards ? { count: backwards } : undefined);
    if (repeats) add('timeDuplicates', 'warn', { count: repeats });
  }

  // Coverage of the lap
  const { startM, endM, trackLengthM, fullLap, lapDistanceM } = ref.coverage;
  if (startM !== null && endM !== null) {
    add('coverage', fullLap ? 'pass' : 'warn', {
      start: r(startM),
      end: r(endM),
      length: trackLengthM !== null ? r(trackLengthM) : '',
      full: fullLap === null ? 'unknown' : fullLap ? 'yes' : 'no',
    });
  }
  if (trackLengthM !== null && lapDistanceM !== null && fullLap) {
    const diff = Math.abs(lapDistanceM - trackLengthM) / trackLengthM;
    add('trackLength', diff > 0.015 ? 'warn' : 'pass', { lap: r(lapDistanceM), track: r(trackLengthM), percent: r(diff * 100, 2) });
  }

  // Units
  const speed = ch('Speed');
  if (speed && time && distance) {
    let travelled = 0;
    for (let i = 1; i < speed.length; i++) {
      const [s0, s1, t0, t1] = [speed[i - 1], speed[i], time[i - 1], time[i]];
      if (finite(s0) && finite(s1) && finite(t0) && finite(t1)) travelled += ((s0 + s1) / 2) * (t1 - t0);
    }
    const span = (endM ?? 0) - (startM ?? 0);
    if (span > 0) {
      const ratio = travelled / span;
      add('speedUnits', Math.abs(ratio - 1) <= 0.02 ? 'pass' : 'warn', { integrated: r(travelled), distance: r(span), ratio: r(ratio, 4) });
    }
  }
  const feet = dataset.channels.offsetYds;
  const meters = dataset.channels.offset;
  if (feet && meters) {
    let [worst, checked] = [0, 0];
    for (let i = 0; i < feet.length; i++) {
      const [f, m] = [feet[i], meters[i]];
      if (finite(f) && finite(m) && m > 10) {
        worst = Math.max(worst, Math.abs(f / m - 3.28084));
        checked++;
      }
    }
    if (checked) add('distanceFeet', worst < 0.01 ? 'pass' : 'warn', { ratio: 3.28084, deviation: r(worst, 5) });
  }
  const outOfRange = (values: (number | null)[] | null, lo: number, hi: number) => (values ? values.filter((v) => finite(v) && (v < lo || v > hi)).length : 0);
  const pedalsOut = outOfRange(ch('Brake'), -0.001, 1.001) + outOfRange(ch('Throttle'), -0.001, 1.001);
  if (ch('Brake') || ch('Throttle')) add('pedalRange', pedalsOut ? 'warn' : 'pass', pedalsOut ? { count: pedalsOut } : undefined);
  const steering = ch('SteeringWheelAngle');
  if (steering) {
    const peak = steering.reduce<number>((m, v) => (finite(v) ? Math.max(m, Math.abs(v)) : m), 0);
    add('steeringRange', peak > 10 ? 'warn' : 'pass', { peak: r(peak, 3), degrees: r((peak * 180) / Math.PI) });
  }
  const gear = ch('Gear');
  if (gear) {
    const odd = gear.filter((v) => finite(v) && (!Number.isInteger(v) || v < -1 || v > 10)).length;
    add('gearValues', odd ? 'warn' : 'pass', odd ? { count: odd } : undefined);
  }
  const yaw = ch('YawRate');
  const xs = ch('LocalX');
  const ys = ch('LocalY');
  if (yaw && time && xs && ys && fullLap) {
    let [turn, integral] = [0, 0];
    let prev: number | null = null;
    for (let i = 1; i < xs.length; i++) {
      const [x0, x1, y0, y1] = [xs[i - 1], xs[i], ys[i - 1], ys[i]];
      if (![x0, x1, y0, y1].every(finite)) continue;
      if (x1 === x0 && y1 === y0) continue;
      const heading = Math.atan2(y1! - y0!, x1! - x0!);
      if (prev !== null) {
        let d = heading - prev;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        turn += d;
      }
      prev = heading;
      const [t0, t1, w] = [time[i - 1], time[i], yaw[i]];
      if (finite(t0) && finite(t1) && finite(w)) integral += w * (t1 - t0);
    }
    add('yawRateHeading', Math.abs(turn - integral) <= 0.35 ? 'pass' : 'warn', { heading: r(turn, 3), integral: r(integral, 3) });
  }

  // Positions
  const p = ref.positions;
  add('positions', p.source === 'none' ? 'info' : p.fit && p.fit.rmsMeters > 5 ? 'warn' : 'pass', {
    source: p.source,
    reason: p.reason ?? '',
    rms: p.fit ? p.fit.rmsMeters : '',
    p90: p.fit ? p.fit.p90Meters : '',
    startOffset: p.fit?.startDistanceFromGeoRefM ?? '',
  });

  const status: ValidationStatus = checks.some((c) => c.level === 'fail') ? 'invalid' : checks.some((c) => c.level === 'warn') ? 'warnings' : 'valid';
  return { status, checks, validatedAt: now.toISOString(), validatorVersion: VALIDATOR_VERSION };
}

// Channels whose values coaching may use: validated or observed ones only
export const coachingChannels = (ref: NormalizedReference) =>
  Object.values(ref.channels).filter((c) => c.validation !== 'unverified').map((c) => c.canonical);

// For the registry table: the expected channels VRS can carry (CSV export and docs)
export const VRS_CHANNEL_NAMES = VRS_CHANNELS.map((c) => c.providerChannel);
