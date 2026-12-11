// The weather and track conditions of a user's Target Lap (src/lib/targetLap.ts, "Users"."TargetLapWeather"), shown
// on Debrief Coach's Target Lap card. Pure (no imports but types), shared by the browser and the server.
//
// Where it comes from depends on how the Target Lap was set:
//   recordedLap      a lap the collector uploaded: that lap's conditions (its last sample's, LapConditions)
//   optimalLap       Debrief Coach's theoretical lap: the conditions its session ended in (its latest lap's, as the
//                    recorded laps list heads each session with)
//   expertReference  an Expert Reference (e.g. a VRS lap): its conditions (expertReferences/conditions.ts)
// A CSV dropped from the computer or an Expert Lap carries none, so the card says none were recorded. Stored units are
// metric; the card converts them for display.

import type { LapConditions } from './collectorLaps';
import type { ReferenceConditions } from './expertReferences/conditions';

export const TARGET_WEATHER_ORIGINS = ['recordedLap', 'optimalLap', 'expertReference'] as const;
export type TargetWeatherOrigin = (typeof TARGET_WEATHER_ORIGINS)[number];

export const TARGET_WEATHER_SKIES = ['clear', 'partlyCloudy', 'mostlyCloudy', 'overcast'] as const;
export const TARGET_WEATHER_SURFACES = ['dry', 'damp', 'wet', 'drying'] as const;

export type TargetLapWeather = {
  origin: TargetWeatherOrigin;
  airTempC: number | null;
  trackTempC: number | null;
  humidityPct: number | null;
  windSpeedMs: number | null;
  windDirectionDeg: number | null;
  precipitationPct: number | null;
  sky: (typeof TARGET_WEATHER_SKIES)[number] | null;
  surface: (typeof TARGET_WEATHER_SURFACES)[number] | null;
  // iRacing's words for the track's rubber (SessionTrackRubberState), or a share where the provider gives one
  trackUsage: string | null;
  trackUsagePct: number | null;
  // The simulated date (YYYY-MM-DD) and time of day (HH:MM) where the provider gives them
  simulatedDate: string | null;
  simulatedTimeOfDay: string | null;
  // When the lap (or, for a theoretical lap, its session's latest lap) was driven, ISO 8601
  drivenAt: string | null;
};

// The fields that are weather, in the order the card shows them; a weather with none of them is no weather
const READINGS = [
  'airTempC',
  'trackTempC',
  'humidityPct',
  'windSpeedMs',
  'precipitationPct',
  'sky',
  'surface',
  'trackUsage',
  'trackUsagePct',
  'simulatedDate',
  'simulatedTimeOfDay',
] as const satisfies readonly (keyof TargetLapWeather)[];

const RANGES: Partial<Record<keyof TargetLapWeather, [number, number]>> = {
  airTempC: [-40, 60],
  trackTempC: [-30, 80],
  humidityPct: [0, 100],
  windSpeedMs: [0, 80],
  windDirectionDeg: [0, 360],
  precipitationPct: [0, 100],
  trackUsagePct: [0, 100],
};

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const round1 = (v: number) => Math.round(v * 10) / 10;
const degrees = (radians: number) => Math.round(((((radians * 180) / Math.PI) % 360) + 360) % 360);

function empty(origin: TargetWeatherOrigin): TargetLapWeather {
  return {
    origin,
    airTempC: null,
    trackTempC: null,
    humidityPct: null,
    windSpeedMs: null,
    windDirectionDeg: null,
    precipitationPct: null,
    sky: null,
    surface: null,
    trackUsage: null,
    trackUsagePct: null,
    simulatedDate: null,
    simulatedTimeOfDay: null,
    drivenAt: null,
  };
}

export function hasWeather(weather: TargetLapWeather | null | undefined): weather is TargetLapWeather {
  return !!weather && READINGS.some((field) => weather[field] !== null);
}

// A collector lap's conditions (iRacing's units: humidity 0-1, wind direction in radians, precipitation 0-1, wetness
// iRacing's 0-7 levels)
export function weatherFromLapConditions(
  conditions: LapConditions | null | undefined,
  origin: 'recordedLap' | 'optimalLap',
  drivenAt?: string | null
): TargetLapWeather | null {
  if (!conditions) return null;
  const c = conditions;
  const out = empty(origin);
  if (finite(c.airTempC)) out.airTempC = round1(c.airTempC);
  if (finite(c.trackTempC)) out.trackTempC = round1(c.trackTempC);
  if (finite(c.relativeHumidity)) out.humidityPct = Math.round(c.relativeHumidity * 100);
  if (finite(c.windVelocity)) out.windSpeedMs = round1(c.windVelocity);
  if (finite(c.windVelocity) && finite(c.windDirection)) out.windDirectionDeg = degrees(c.windDirection);
  if (finite(c.precipitation)) out.precipitationPct = Math.round(c.precipitation * 100);
  const wetness = finite(c.trackWetness) ? Math.round(c.trackWetness) : null;
  if (wetness !== null && wetness >= 1 && wetness <= 7) out.surface = wetness === 1 ? 'dry' : wetness <= 3 ? 'damp' : 'wet';
  else if (c.declaredWet === true) out.surface = 'wet';
  if (typeof c.trackUsage === 'string' && c.trackUsage.trim()) out.trackUsage = c.trackUsage.trim().slice(0, 40);
  out.drivenAt = drivenAt ?? null;
  return parseTargetLapWeather(out);
}

// The conditions a theoretical lap's session ended in: those of its latest lap that has any
export function weatherFromSession(
  laps: { conditions?: LapConditions | null; completedAt?: string | null }[]
): TargetLapWeather | null {
  const withConditions = laps.filter((lap) => lap.conditions);
  if (withConditions.length === 0) return null;
  const latest = withConditions.reduce((a, b) => ((b.completedAt ?? '') > (a.completedAt ?? '') ? b : a));
  return weatherFromLapConditions(latest.conditions, 'optimalLap', latest.completedAt ?? null);
}

// An Expert Reference's conditions (already in these units)
export function weatherFromReferenceConditions(conditions: ReferenceConditions | null | undefined): TargetLapWeather | null {
  if (!conditions) return null;
  const value = (field: keyof ReferenceConditions) => conditions[field]?.value ?? null;
  const out = empty('expertReference');
  const surface = value('surface');
  Object.assign(out, {
    airTempC: value('airTempC'),
    trackTempC: value('trackTempC'),
    humidityPct: value('humidityPct'),
    windSpeedMs: value('windSpeedMs'),
    windDirectionDeg: value('windDirectionDeg'),
    precipitationPct: value('precipitationPct'),
    sky: value('sky'),
    surface: surface === 'unknown' ? null : surface,
    trackUsagePct: value('trackUsagePct'),
    simulatedDate: value('simulatedDate'),
    simulatedTimeOfDay: value('simulatedTimeOfDay'),
    drivenAt: value('recordedAt'),
  });
  return parseTargetLapWeather(out);
}

// Cleans a weather from a request or the database: known fields only, numbers in range, known words; null when it
// isn't one or holds no readings
export function parseTargetLapWeather(input: unknown): TargetLapWeather | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  if (!TARGET_WEATHER_ORIGINS.includes(raw.origin as TargetWeatherOrigin)) return null;
  const out = empty(raw.origin as TargetWeatherOrigin);
  for (const [field, [min, max]] of Object.entries(RANGES) as [keyof TargetLapWeather, [number, number]][]) {
    const v = raw[field];
    if (finite(v) && v >= min && v <= max) (out as Record<string, unknown>)[field] = round1(v);
  }
  if (TARGET_WEATHER_SKIES.includes(raw.sky as never)) out.sky = raw.sky as TargetLapWeather['sky'];
  if (TARGET_WEATHER_SURFACES.includes(raw.surface as never)) out.surface = raw.surface as TargetLapWeather['surface'];
  if (typeof raw.trackUsage === 'string' && raw.trackUsage.trim()) out.trackUsage = raw.trackUsage.trim().slice(0, 40);
  if (typeof raw.simulatedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.simulatedDate)) out.simulatedDate = raw.simulatedDate;
  if (typeof raw.simulatedTimeOfDay === 'string' && /^\d{1,2}:\d{2}$/.test(raw.simulatedTimeOfDay)) out.simulatedTimeOfDay = raw.simulatedTimeOfDay;
  if (typeof raw.drivenAt === 'string' && raw.drivenAt.length <= 40 && !Number.isNaN(Date.parse(raw.drivenAt))) {
    out.drivenAt = new Date(raw.drivenAt).toISOString();
  }
  return hasWeather(out) ? out : null;
}
