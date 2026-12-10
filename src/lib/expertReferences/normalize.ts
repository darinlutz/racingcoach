// A provider's dataset as RacingCoach telemetry (docs/expert-references.md): each registered channel under its
// canonical name and normalized unit, the raw values never changed (they stay in decoded.json), plus what can be
// worked out and says where it came from: positions, lap positions, the lap time. Pure: imports only pure modules.
//
// Resolution is kept honest: the provider's samples are what's stored (resolution.origin 'providerResampled' when
// the provider resampled them by distance, as VRS does), and nothing here adds samples. Only the Target Lap CSV
// (lapCsv.ts) is resampled, by RacingCoach, to 60 Hz by time, and it says so.

import { channelByProviderName, convertValue, type ChannelKind, type ValidationStatus } from './channels.ts';
import type { ProviderDataset } from './vrsProvider.ts';
import { fitWorldAlignment, worldToLatLon } from '../worldAlignment.ts';

export const NORMALIZED_SCHEMA_VERSION = 1;

export type NormalizedChannel = {
  canonical: string;
  providerChannel: string;
  unit: string;
  kind: ChannelKind;
  validation: ValidationStatus;
  values: (number | null)[];
};

export type PositionSource = 'provider' | 'fittedToOutline' | 'none';
export type PositionReason = 'noCoordinates' | 'noTrack' | 'noOutline' | 'partialLap' | 'fitLength' | 'fitShape' | 'fitCoverage' | null;

export type NormalizedReference = {
  schemaVersion: number;
  provider: string;
  sampleBasis: 'distance' | 'time' | 'unknown';
  sampleCount: number;
  resolution: {
    origin: 'providerResampled' | 'recorded' | 'unknown';
    averageSpacingM: number | null;
    minSpacingM: number | null;
    maxSpacingM: number | null;
    // Distances are whole meters (the provider rounded them)
    distanceQuantized: boolean;
    averageSampleIntervalS: number | null;
  };
  coverage: { startM: number | null; endM: number | null; lapDistanceM: number | null; trackLengthM: number | null; fullLap: boolean | null };
  geoReference: { lat: number; lon: number } | null;
  channels: Record<string, NormalizedChannel>;
  // Unwrapped lap position 0-1 of each sample (null where the distance is missing)
  lapPcts: (number | null)[];
  lapPctSource: 'trackLength' | 'lapDistance' | 'none';
  positions: {
    source: PositionSource;
    reason: PositionReason;
    lats: (number | null)[] | null;
    lons: (number | null)[] | null;
    fit: { rmsMeters: number; p90Meters: number; angleDeg: number; startDistanceFromGeoRefM: number | null } | null;
  };
  lapTime: { seconds: number | null; source: 'timeChannelExtrapolated' | 'timeChannelLastSample' | 'none' };
  // Channels present but not in the registry: raw only, by the provider's name
  unknownChannels: string[];
};

export type NormalizeOptions = {
  trackLengthM?: number | null;
  // Track Data's outline (500 [lat, lon] points) and key, to fit local x/y onto the earth when the file has no Lat/Lon
  outline?: [number, number][] | null;
  trackKey?: string | null;
};

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

function spacingStats(values: (number | null)[]) {
  const steps: number[] = [];
  for (let i = 1; i < values.length; i++) {
    const [a, b] = [values[i - 1], values[i]];
    if (finite(a) && finite(b)) steps.push(b - a);
  }
  if (!steps.length) return null;
  let [min, max, sum] = [Infinity, -Infinity, 0];
  for (const s of steps) {
    min = Math.min(min, s);
    max = Math.max(max, s);
    sum += s;
  }
  return { min, max, average: sum / steps.length };
}

const firstFinite = (values: (number | null)[]) => values.find(finite) ?? null;
function lastFinite(values: (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i--) if (finite(values[i])) return values[i];
  return null;
}

// How far a lap's ends may be from the line and still count as a full lap: three samples, at least 10 m
const lapEndSlack = (spacing: number | null) => Math.max(10, 3 * (spacing ?? 0));

export function normalizeDataset(dataset: ProviderDataset, provider: string, options: NormalizeOptions = {}): NormalizedReference {
  const meta = dataset.metadata;
  const refLat = typeof meta.geoDataRefLat === 'number' ? meta.geoDataRefLat : null;
  const refLon = typeof meta.geoDataRefLon === 'number' ? meta.geoDataRefLon : null;
  const ref = { lat: refLat, lon: refLon };

  const channels: Record<string, NormalizedChannel> = {};
  const unknownChannels: string[] = [];
  for (const [name, values] of Object.entries(dataset.channels)) {
    const def = channelByProviderName(provider, name);
    if (!def) {
      unknownChannels.push(name);
      continue;
    }
    if (def.duplicateOf && dataset.channels[def.duplicateOf]) continue; // offsetYds beside offset: raw only
    let converted = values.map((v) => convertValue(def.conversion, v, ref));
    // Pedal float noise below zero (-1.7e-9) is zero; anything further out is left for validation to report
    if (def.canonical === 'Brake' || def.canonical === 'Throttle') {
      converted = converted.map((v) => (v !== null && v < 0 && v > -1e-6 ? 0 : v));
    }
    channels[def.canonical] = {
      canonical: def.canonical,
      providerChannel: def.providerChannel,
      unit: def.normalizedUnit,
      kind: def.kind,
      validation: def.validation,
      values: converted,
    };
  }
  // A file with only offsetYds (no offset) still has a lap distance
  if (!channels.LapDist && channels.LapDistFeet) channels.LapDist = { ...channels.LapDistFeet, canonical: 'LapDist' };
  delete channels.LapDistFeet;

  const distance = channels.LapDist?.values ?? null;
  const time = channels.LapTime?.values ?? null;
  const spacing = distance ? spacingStats(distance) : null;
  const interval = time ? spacingStats(time) : null;
  const distanceQuantized = !!distance && distance.every((d) => d === null || Number.isInteger(d));
  // The provider resampled by distance when the distance steps are (nearly) even and the time steps aren't
  const evenDistance = !!spacing && spacing.average > 0 && spacing.max - spacing.min <= Math.max(1, spacing.average * 0.6);
  const unevenTime = !!interval && interval.average > 0 && interval.max / Math.max(interval.min, 1e-9) > 1.5;
  const sampleBasis = evenDistance && (unevenTime || !time) ? 'distance' : interval && !unevenTime ? 'time' : 'unknown';

  const startM = distance ? firstFinite(distance) : null;
  const endM = distance ? lastFinite(distance) : null;
  const lapDistanceM = startM !== null && endM !== null ? endM - startM : null;
  const trackLengthM = finite(options.trackLengthM) && options.trackLengthM > 0 ? options.trackLengthM : null;
  const slack = lapEndSlack(spacing?.average ?? null);
  const fullLap =
    startM === null || endM === null ? null : trackLengthM !== null ? startM <= slack && endM >= trackLengthM - slack : startM <= slack ? null : false;

  // Lap positions: the distance over iRacing's length of the layout when known, else over the lap's own distance
  // (only for a lap from the line), else none
  let lapPctSource: NormalizedReference['lapPctSource'] = 'none';
  let lapPcts: (number | null)[] = (distance ?? []).map(() => null);
  const lengthForPct = trackLengthM ?? (fullLap !== false && startM !== null && startM <= slack && endM ? endM : null);
  if (distance && lengthForPct) {
    lapPctSource = trackLengthM ? 'trackLength' : 'lapDistance';
    lapPcts = distance.map((d) => (finite(d) ? d / lengthForPct : null));
  }

  // The lap time: the last sample's time, carried on to the line at the last speed when the lap ends within a few
  // samples of it (VRS's last sample is about a meter short)
  let lapTime: NormalizedReference['lapTime'] = { seconds: null, source: 'none' };
  const lastTime = time ? lastFinite(time) : null;
  if (lastTime !== null && fullLap) {
    const lastSpeed = channels.Speed ? lastFinite(channels.Speed.values) : null;
    const remaining = trackLengthM !== null && endM !== null ? trackLengthM - endM : 0;
    lapTime =
      remaining > 0 && lastSpeed && lastSpeed > 1
        ? { seconds: lastTime + remaining / lastSpeed, source: 'timeChannelExtrapolated' }
        : { seconds: lastTime, source: 'timeChannelLastSample' };
  }

  // Positions
  let positions: NormalizedReference['positions'] = { source: 'none', reason: 'noCoordinates', lats: null, lons: null, fit: null };
  if (channels.Lat && channels.Lon && refLat !== null && refLon !== null) {
    positions = { source: 'provider', reason: null, lats: channels.Lat.values, lons: channels.Lon.values, fit: null };
  } else if (channels.LocalX && channels.LocalY) {
    const xs = channels.LocalX.values;
    const ys = channels.LocalY.values;
    if (!options.trackKey) positions.reason = 'noTrack';
    else if (!options.outline?.length) positions.reason = 'noOutline';
    else if (!fullLap || lapPctSource === 'none') positions.reason = 'partialLap';
    else {
      // worldAlignment fits (-x, z) (ACC's mirrored world); VRS's x/y aren't mirrored, so it's given -x and y
      const nanOf = (v: number | null) => (v === null ? NaN : v);
      const fit = fitWorldAlignment(
        { pcts: lapPcts.map(nanOf), xs: xs.map((x) => -nanOf(x)), zs: ys.map(nanOf) },
        options.outline,
        options.trackKey
      );
      if (fit.ok) {
        const a = fit.alignment;
        const placed = xs.map((x, i) => (finite(x) && finite(ys[i]) ? worldToLatLon(a, -x, ys[i]!) : null));
        const start = placed.find((p) => p) ?? null;
        positions = {
          source: 'fittedToOutline',
          reason: null,
          lats: placed.map((p) => (p ? p[0] : null)),
          lons: placed.map((p) => (p ? p[1] : null)),
          fit: {
            rmsMeters: a.rmsMeters,
            p90Meters: a.p90Meters,
            angleDeg: Math.round(((a.angle * 180) / Math.PI) * 10) / 10,
            startDistanceFromGeoRefM: start && refLat !== null && refLon !== null ? metersBetween(start, [refLat, refLon]) : null,
          },
        };
      } else {
        positions.reason = fit.reason === 'length' ? 'fitLength' : fit.reason === 'lapCoverage' ? 'fitCoverage' : 'fitShape';
      }
    }
  }

  return {
    schemaVersion: NORMALIZED_SCHEMA_VERSION,
    provider,
    sampleBasis,
    sampleCount: dataset.sampleCount,
    resolution: {
      origin: sampleBasis === 'distance' ? 'providerResampled' : sampleBasis === 'time' ? 'recorded' : 'unknown',
      averageSpacingM: spacing ? round(spacing.average, 4) : null,
      minSpacingM: spacing ? round(spacing.min, 4) : null,
      maxSpacingM: spacing ? round(spacing.max, 4) : null,
      distanceQuantized,
      averageSampleIntervalS: interval ? round(interval.average, 5) : null,
    },
    coverage: { startM, endM, lapDistanceM, trackLengthM, fullLap },
    geoReference: refLat !== null && refLon !== null ? { lat: refLat, lon: refLon } : null,
    channels,
    lapPcts,
    lapPctSource,
    positions,
    lapTime,
    unknownChannels,
  };
}

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits;

function metersBetween([lat1, lon1]: [number, number], [lat2, lon2]: [number, number]): number {
  const rad = Math.PI / 180;
  const north = (lat1 - lat2) * rad * 6371008.8;
  const east = (lon1 - lon2) * rad * 6371008.8 * Math.cos(lat2 * rad);
  return Math.round(Math.hypot(north, east) * 10) / 10;
}

// --------------------------------------------------------------------------------------------------------------
// Summaries and series for the pages

export type ReferenceSummary = {
  sampleCount: number;
  lapDistanceM: number | null;
  averageSpacingM: number | null;
  maxSpeed: number | null;
  minSpeed: number | null;
  maxBrake: number | null;
  lastTimeS: number | null;
  availableChannels: string[];
  missingChannels: string[];
};

export function summarize(ref: NormalizedReference, expected: string[]): ReferenceSummary {
  const extreme = (name: string, pick: 'max' | 'min') => {
    const values = ref.channels[name]?.values.filter(finite);
    if (!values?.length) return null;
    return values.reduce((a, b) => (pick === 'max' ? Math.max(a, b) : Math.min(a, b)));
  };
  const available = Object.keys(ref.channels).sort();
  return {
    sampleCount: ref.sampleCount,
    lapDistanceM: ref.coverage.lapDistanceM,
    averageSpacingM: ref.resolution.averageSpacingM,
    maxSpeed: extreme('Speed', 'max'),
    minSpeed: extreme('Speed', 'min'),
    maxBrake: extreme('Brake', 'max'),
    lastTimeS: ref.channels.LapTime ? lastFinite(ref.channels.LapTime.values) : null,
    availableChannels: available,
    missingChannels: expected.filter((c) => !ref.channels[c]),
  };
}

// At most `points` samples of each chart channel for drawing, keeping each bucket's lowest and highest value so a
// spike isn't lost; distances stay the samples' own. Drawing only: analysis always uses every sample.
export type ChartSeries = { distanceM: number[]; channels: Record<string, (number | null)[]> };

export function chartSeries(ref: NormalizedReference, names: string[], points = 1600): ChartSeries {
  const distance = ref.channels.LapDist?.values ?? [];
  const n = distance.length;
  const keep = new Set<number>();
  if (n <= points) for (let i = 0; i < n; i++) keep.add(i);
  else {
    const bucket = Math.ceil(n / (points / 2));
    for (let start = 0; start < n; start += bucket) {
      const end = Math.min(n, start + bucket);
      keep.add(start);
      for (const name of names) {
        const values = ref.channels[name]?.values;
        if (!values) continue;
        let [lo, hi] = [start, start];
        for (let i = start; i < end; i++) {
          const v = values[i];
          if (!finite(v)) continue;
          if (!finite(values[lo]) || v < values[lo]!) lo = i;
          if (!finite(values[hi]) || v > values[hi]!) hi = i;
        }
        keep.add(lo);
        keep.add(hi);
      }
    }
    keep.add(n - 1);
  }
  const indexes = [...keep].sort((a, b) => a - b).filter((i) => finite(distance[i]));
  return {
    distanceM: indexes.map((i) => distance[i] as number),
    channels: Object.fromEntries(
      names.filter((name) => ref.channels[name]).map((name) => [name, indexes.map((i) => ref.channels[name].values[i])])
    ),
  };
}

// The driving line for drawing: [lat, lon] when known, else the local x/y (orientation unknown), at most `points`
export type LineSeries = { kind: 'latlon' | 'local'; points: [number, number][] } | null;

export function lineSeries(ref: NormalizedReference, points = 600): LineSeries {
  const pick = (a: (number | null)[], b: (number | null)[], kind: 'latlon' | 'local'): LineSeries => {
    const step = Math.max(1, Math.ceil(a.length / points));
    const out: [number, number][] = [];
    for (let i = 0; i < a.length; i += step) if (finite(a[i]) && finite(b[i])) out.push([a[i] as number, b[i] as number]);
    return out.length > 1 ? { kind, points: out } : null;
  };
  if (ref.positions.lats && ref.positions.lons) {
    const ll = pick(ref.positions.lats, ref.positions.lons, 'latlon');
    if (ll) return ll;
  }
  if (ref.channels.LocalX && ref.channels.LocalY) return pick(ref.channels.LocalX.values, ref.channels.LocalY.values, 'local');
  return null;
}
