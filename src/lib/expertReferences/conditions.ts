// Weather, track and session conditions of an Expert Reference (docs/expert-references.md), each field nullable with
// where it came from. Pure, shared by the import form, the routes and (later) Lap Compare's conditions panel.
//
// Never fill a field from real-world historical weather: a simulated session's weather can be anything. A field the
// provider didn't give and the user didn't enter stays null with source 'unknown'.

export const CONDITION_SOURCES = [
  'recordedSimulator', // the simulator's own reading during the lap
  'sessionLevel', // the session's settings
  'lapSpecific', // given for this lap
  'telemetryPlanDefault', // the provider's plan or catalogue default: not necessarily this lap's
  'manual', // entered by the user
  'externalRealWorld', // real-world weather: never a substitute for the simulator's, kept only when labelled
  'unknown',
] as const;
export type ConditionSource = (typeof CONDITION_SOURCES)[number];

type NumberField = { kind: 'number'; unit: string; min: number; max: number };
type ChoiceField = { kind: 'choice'; options: readonly string[] };
type TextField = { kind: 'text'; maxLength: number };
type FieldSpec = (NumberField | ChoiceField | TextField) & { group: 'atmosphere' | 'track' | 'session' };

export const SURFACE_STATES = ['dry', 'damp', 'wet', 'drying', 'unknown'] as const;
export const SKIES = ['clear', 'partlyCloudy', 'mostlyCloudy', 'overcast'] as const;
export const SESSION_TYPES = ['practice', 'qualifying', 'race', 'timeTrial', 'testing'] as const;
export const SETUP_TYPES = ['fixed', 'open'] as const;
export const RUBBER_STATES = ['clean', 'low', 'moderate', 'high', 'max', 'carriedOver'] as const;

// Stored units are metric; pages convert for display
export const CONDITION_FIELDS = {
  airTempC: { group: 'atmosphere', kind: 'number', unit: '°C', min: -40, max: 60 },
  humidityPct: { group: 'atmosphere', kind: 'number', unit: '%', min: 0, max: 100 },
  pressureHpa: { group: 'atmosphere', kind: 'number', unit: 'hPa', min: 500, max: 1100 },
  airDensityKgM3: { group: 'atmosphere', kind: 'number', unit: 'kg/m³', min: 0.5, max: 1.6 },
  windSpeedMs: { group: 'atmosphere', kind: 'number', unit: 'm/s', min: 0, max: 60 },
  windDirectionDeg: { group: 'atmosphere', kind: 'number', unit: '°', min: 0, max: 360 },
  windGustMs: { group: 'atmosphere', kind: 'number', unit: 'm/s', min: 0, max: 80 },
  cloudCoverPct: { group: 'atmosphere', kind: 'number', unit: '%', min: 0, max: 100 },
  sky: { group: 'atmosphere', kind: 'choice', options: SKIES },
  precipitationPct: { group: 'atmosphere', kind: 'number', unit: '%', min: 0, max: 100 },
  weatherDescription: { group: 'atmosphere', kind: 'text', maxLength: 200 },
  trackTempC: { group: 'track', kind: 'number', unit: '°C', min: -30, max: 80 },
  trackWetnessPct: { group: 'track', kind: 'number', unit: '%', min: 0, max: 100 },
  standingWater: { group: 'track', kind: 'choice', options: ['none', 'some', 'significant'] },
  trackGripPct: { group: 'track', kind: 'number', unit: '%', min: 0, max: 100 },
  rubberState: { group: 'track', kind: 'choice', options: RUBBER_STATES },
  trackUsagePct: { group: 'track', kind: 'number', unit: '%', min: 0, max: 100 },
  surface: { group: 'track', kind: 'choice', options: SURFACE_STATES },
  trackEvolution: { group: 'track', kind: 'choice', options: ['stable', 'drying', 'gettingWetter', 'rubberingIn'] },
  simulatedDate: { group: 'session', kind: 'text', maxLength: 32 },
  simulatedTimeOfDay: { group: 'session', kind: 'text', maxLength: 16 },
  recordedAt: { group: 'session', kind: 'text', maxLength: 40 },
  sessionType: { group: 'session', kind: 'choice', options: SESSION_TYPES },
  setupType: { group: 'session', kind: 'choice', options: SETUP_TYPES },
  fuelLiters: { group: 'session', kind: 'number', unit: 'L', min: 0, max: 500 },
  tireCompound: { group: 'session', kind: 'text', maxLength: 40 },
  simulatorBuild: { group: 'session', kind: 'text', maxLength: 60 },
} as const satisfies Record<string, FieldSpec>;

export type ConditionField = keyof typeof CONDITION_FIELDS;
export const CONDITION_FIELD_NAMES = Object.keys(CONDITION_FIELDS) as ConditionField[];

export type ConditionValue = { value: number | string | null; source: ConditionSource; note?: string };
export type ReferenceConditions = Partial<Record<ConditionField, ConditionValue>>;

export type ConditionProblem = { field: string; problem: 'unknownField' | 'outOfRange' | 'notANumber' | 'notAnOption' | 'tooLong' | 'badSource' };

// Cleans conditions from a request: known fields only, values in range, a known source; null values stay (they say
// the field is unknown). Answers the cleaned conditions and what was refused.
export function parseConditions(input: unknown): { conditions: ReferenceConditions; problems: ConditionProblem[] } {
  const conditions: ReferenceConditions = {};
  const problems: ConditionProblem[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { conditions, problems };
  for (const [field, raw] of Object.entries(input as Record<string, unknown>)) {
    const spec = (CONDITION_FIELDS as Record<string, FieldSpec>)[field];
    if (!spec) {
      problems.push({ field, problem: 'unknownField' });
      continue;
    }
    const entry = (raw && typeof raw === 'object' ? raw : { value: raw, source: 'manual' }) as Record<string, unknown>;
    const source = entry.source ?? 'manual';
    if (!CONDITION_SOURCES.includes(source as ConditionSource)) {
      problems.push({ field, problem: 'badSource' });
      continue;
    }
    const note = typeof entry.note === 'string' ? entry.note.slice(0, 200) : undefined;
    let value = entry.value;
    if (value === '' || value === undefined) value = null;
    if (value !== null) {
      if (spec.kind === 'number') {
        const n = typeof value === 'number' ? value : Number(value);
        if (!Number.isFinite(n)) {
          problems.push({ field, problem: 'notANumber' });
          continue;
        }
        if (n < spec.min || n > spec.max) {
          problems.push({ field, problem: 'outOfRange' });
          continue;
        }
        value = n;
      } else if (spec.kind === 'choice') {
        if (!spec.options.includes(String(value))) {
          problems.push({ field, problem: 'notAnOption' });
          continue;
        }
        value = String(value);
      } else {
        value = String(value).trim();
        if ((value as string).length > spec.maxLength) {
          problems.push({ field, problem: 'tooLong' });
          continue;
        }
        if (!value) value = null;
      }
    }
    conditions[field as ConditionField] = { value: value as number | string | null, source: value === null ? 'unknown' : (source as ConditionSource), ...(note ? { note } : {}) };
  }
  return { conditions, problems };
}

export const conditionValue = (c: ReferenceConditions | null | undefined, field: ConditionField) => c?.[field]?.value ?? null;

// Wet or dry, from the surface or the wetness: null when neither is known
export function isWet(c: ReferenceConditions | null | undefined): boolean | null {
  const surface = conditionValue(c, 'surface');
  if (surface === 'wet' || surface === 'damp' || surface === 'drying') return true;
  if (surface === 'dry') return false;
  const wetness = conditionValue(c, 'trackWetnessPct');
  return typeof wetness === 'number' ? wetness > 5 : null;
}

// --------------------------------------------------------------------------------------------------------------
// Comparability of two laps' conditions (the reference's and the driver's). Measured differences only: no lap-time
// correction, as no formula for one has been validated. The class is a summary of the differences, the reasons say
// which ones decided it.

export type Comparability = 'highlyComparable' | 'moderatelyComparable' | 'significantlyDifferent' | 'insufficientData';
export type ConditionDifference = { field: ConditionField; reference: number | string; other: number | string; difference: number | null; weight: 'minor' | 'moderate' | 'major' };

// How big a difference is in each numeric field before it counts as moderate, then major
const THRESHOLDS: Partial<Record<ConditionField, [number, number]>> = {
  trackTempC: [6, 15],
  airTempC: [5, 12],
  windSpeedMs: [3, 8],
  trackWetnessPct: [10, 30],
  trackGripPct: [5, 12],
  fuelLiters: [15, 40],
  trackUsagePct: [20, 50],
};

export function compareConditions(reference: ReferenceConditions | null | undefined, other: ReferenceConditions | null | undefined): {
  comparability: Comparability;
  differences: ConditionDifference[];
  compared: number;
} {
  const differences: ConditionDifference[] = [];
  let compared = 0;
  for (const field of CONDITION_FIELD_NAMES) {
    const a = conditionValue(reference, field);
    const b = conditionValue(other, field);
    if (a === null || b === null) continue;
    if (field === 'windDirectionDeg' && typeof a === 'number' && typeof b === 'number') {
      compared++;
      const diff = Math.abs(((a - b + 540) % 360) - 180);
      if (diff >= 45) differences.push({ field, reference: a, other: b, difference: diff, weight: diff >= 120 ? 'moderate' : 'minor' });
      continue;
    }
    const threshold = THRESHOLDS[field];
    if (threshold && typeof a === 'number' && typeof b === 'number') {
      compared++;
      const diff = b - a;
      const size = Math.abs(diff);
      if (size >= threshold[0] / 2) differences.push({ field, reference: a, other: b, difference: diff, weight: size >= threshold[1] ? 'major' : size >= threshold[0] ? 'moderate' : 'minor' });
    } else if (['surface', 'tireCompound', 'setupType', 'simulatorBuild', 'sessionType', 'standingWater'].includes(field)) {
      compared++;
      if (String(a).toLowerCase() !== String(b).toLowerCase()) {
        const weight = field === 'surface' || field === 'tireCompound' || field === 'standingWater' ? 'major' : field === 'setupType' ? 'moderate' : 'minor';
        differences.push({ field, reference: a, other: b, difference: null, weight });
      }
    }
  }
  // Without the track temperature or the surface on both sides there's too little to say
  const core = ['trackTempC', 'surface'].some((f) => conditionValue(reference, f as ConditionField) !== null && conditionValue(other, f as ConditionField) !== null);
  const comparability: Comparability = !core
    ? 'insufficientData'
    : differences.some((d) => d.weight === 'major')
      ? 'significantlyDifferent'
      : differences.some((d) => d.weight === 'moderate')
        ? 'moderatelyComparable'
        : 'highlyComparable';
  return { comparability, differences, compared };
}

// --------------------------------------------------------------------------------------------------------------
// A recorded lap's conditions (the collector's, collectorLaps.ts' LapConditions, in iRacing's units) in the same
// fields, so Lap Compare can compare a driver's lap with an Expert Reference. Every value is the simulator's own
// reading at the end of the lap ('recordedSimulator'); a value iRacing didn't give stays out. iRacing's track wetness
// is a 0-7 scale, not a percentage, so it only decides the surface (1 dry, 2-3 damp, 4-7 wet) and trackWetnessPct is
// never invented from it.

export type RecordedLapConditions = {
  trackTempC?: number | null;
  airTempC?: number | null;
  relativeHumidity?: number | null; // 0-1
  windVelocity?: number | null; // m/s
  windDirection?: number | null; // radians
  trackUsage?: string | null;
  precipitation?: number | null; // 0-1
  trackWetness?: number | null; // iRacing's 0-7
  declaredWet?: boolean | null;
  tireCompoundType?: string | null;
};

const TRACK_USAGE_RUBBER: Record<string, (typeof RUBBER_STATES)[number]> = {
  clean: 'clean',
  'slight usage': 'low',
  'low usage': 'low',
  'moderately low usage': 'moderate',
  'moderate usage': 'moderate',
  'moderately high usage': 'high',
  'high usage': 'high',
  'extensive usage': 'high',
  'maximum usage': 'max',
  'carry over': 'carriedOver',
};

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const round1 = (v: number) => Math.round(v * 10) / 10;

export function conditionsFromRecordedLap(lap: RecordedLapConditions | null | undefined): ReferenceConditions {
  const out: ReferenceConditions = {};
  if (!lap) return out;
  const set = (field: ConditionField, value: number | string) => {
    const spec: FieldSpec = CONDITION_FIELDS[field];
    if (spec.kind === 'number' && (typeof value !== 'number' || value < spec.min || value > spec.max)) return;
    out[field] = { value, source: 'recordedSimulator' };
  };
  if (finite(lap.airTempC)) set('airTempC', round1(lap.airTempC));
  if (finite(lap.trackTempC)) set('trackTempC', round1(lap.trackTempC));
  if (finite(lap.relativeHumidity)) set('humidityPct', Math.round(lap.relativeHumidity * 100));
  if (finite(lap.windVelocity)) set('windSpeedMs', round1(lap.windVelocity));
  if (finite(lap.windDirection)) set('windDirectionDeg', Math.round(((((lap.windDirection * 180) / Math.PI) % 360) + 360) % 360));
  if (finite(lap.precipitation)) set('precipitationPct', Math.round(lap.precipitation * 100));
  const wetness = finite(lap.trackWetness) ? Math.round(lap.trackWetness) : null;
  if (wetness !== null && wetness >= 1 && wetness <= 7) set('surface', wetness === 1 ? 'dry' : wetness <= 3 ? 'damp' : 'wet');
  else if (lap.declaredWet === true) set('surface', 'wet');
  const rubber = lap.trackUsage ? TRACK_USAGE_RUBBER[lap.trackUsage.trim().toLowerCase()] : undefined;
  if (rubber) set('rubberState', rubber);
  if (typeof lap.tireCompoundType === 'string' && lap.tireCompoundType.trim()) set('tireCompound', lap.tireCompoundType.trim().slice(0, 40));
  return out;
}

const FACT_NAMES: Partial<Record<ConditionField, string>> = {
  airTempC: 'Air temperature',
  trackTempC: 'Track temperature',
  windSpeedMs: 'Wind speed',
  windDirectionDeg: 'Wind direction',
  trackWetnessPct: 'Track wetness',
  trackGripPct: 'Track grip',
  trackUsagePct: 'Track usage',
  fuelLiters: 'Fuel load',
  surface: 'Track surface',
  standingWater: 'Standing water',
  setupType: 'Setup type (fixed or open)',
  sessionType: 'Session type',
  tireCompound: 'Tire compound',
  simulatorBuild: 'Simulator build',
};

// The differences as plain facts for an AI prompt, in the reader's units (°F and mph, or °C and km/h). Numbers and
// fixed choices only: a free-text field (tire compound, simulator build) is said to differ, never quoted, so nothing
// typed into a reference reaches a prompt. English, like the prompts; the model answers in the driver's language.
export function conditionDifferenceFacts(differences: ConditionDifference[], units: 'standard' | 'metric'): string[] {
  const facts: string[] = [];
  for (const d of differences) {
    const name = FACT_NAMES[d.field];
    if (!name) continue;
    const show = (v: number | string): string | null => {
      if (typeof v === 'number') {
        if (d.field === 'airTempC' || d.field === 'trackTempC') return units === 'standard' ? `${Math.round((v * 9) / 5 + 32)} °F` : `${round1(v)} °C`;
        if (d.field === 'windSpeedMs') return units === 'standard' ? `${round1(v * 2.236936)} mph` : `${round1(v * 3.6)} km/h`;
        if (d.field === 'fuelLiters') return units === 'standard' ? `${round1(v * 0.264172)} gal` : `${round1(v)} L`;
        return `${Math.round(v)}${d.field === 'windDirectionDeg' ? '°' : '%'}`;
      }
      const spec: FieldSpec = CONDITION_FIELDS[d.field];
      return spec.kind === 'choice' && spec.options.includes(v) ? v : null;
    };
    const [a, b] = [show(d.reference), show(d.other)];
    facts.push(
      a !== null && b !== null
        ? `${name}: expert reference ${a}, this lap ${b} (${d.weight} difference).`
        : `${name}: differs between the expert reference and this lap (${d.weight} difference).`
    );
  }
  return facts;
}
