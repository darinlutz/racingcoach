// VRS's session conditions for an expert lap (docs/expert-references.md, Weather and session conditions): the
// Driving Analyzer's DataStoreService.getLaps answer, which the VRS Importer extension asks for beside the lap's
// telemetry. Pure: no imports but types, no I/O, so Node's test runner and the import page read it directly.
//
// getLaps answers an ArrayList of com.VirtualRacingSchool.WebApp.shared.Lap objects in GWT RPC's object form: the
// payload is read from its end backwards; an object is its type's index in the string table, then its fields in
// the order GWT writes them (sorted by field name); a negative number is an object read before; 0 is null. The
// field layouts below were worked out from a real Watkins Glen session (2026-12-10) and checked against the values
// VRS's session page shows for it (83 °F, 63 %, PARTLY_CLOUDY, fog 0 %, 7.0 mph from W, 2026-06-20 3:15 pm):
//   Lap: air temperature (°C, this lap), the CarSetup key, three floats, a float (fuel), a float, the lap's ID (a
//        long), a float, two ints, a float, the lap time (s), the sector times (float[]), the Session key, an object,
//        the fuel at the lap's start (L), TiresData, the track temperature (°C, this lap), WeatherInfo
//   WeatherInfo: air temperature (°C), CloudCover, fog (0-1), a Boolean, two objects, humidity (0-1), the
//        simulated start date and time, track temperature (°C), an object, wind direction (radians), wind speed (m/s)
//   TiresData: four TireData; TireData: two pressures (kPa), the tread temperatures (°C) and wear (float[3] each)
// Anything else in the answer is refused rather than guessed at: the import then simply has no conditions filled in.

import type { ConditionField, ConditionValue, ReferenceConditions } from './conditions';

type Raw = number | string;
type GwtObject = { type: string; value: unknown };

export type VrsWeather = {
  airTempC: number | null;
  // CloudCover's ordinal, and its name when known
  cloudCover: number | null;
  sky: 'partlyCloudy' | null;
  fogPct: number | null;
  humidityPct: number | null;
  // The simulated session's start, as VRS shows it (its clock, no time zone), e.g. 2026-06-20 and 15:15
  simulatedDate: string | null;
  simulatedTimeOfDay: string | null;
  trackTempC: number | null;
  windDirectionDeg: number | null;
  windSpeedMs: number | null;
};

export type VrsTire = { pressuresKpa: [number | null, number | null]; tempsC: number[]; wear: number[] };

export type VrsLap = {
  id: string;
  lapTimeS: number | null;
  sectorTimesS: number[];
  airTempC: number | null;
  trackTempC: number | null;
  fuelStartL: number | null;
  weather: VrsWeather | null;
  tires: VrsTire[] | null;
  // The CarSetup key's name: the setup file's SHA-1, as getCarSetups lists it (vrsSetups below)
  setupKey: string | null;
};

export class VrsLapsError extends Error {
  constructor(public code: 'notOk' | 'malformed' | 'unknownType' | 'notLaps' | 'tooLarge') {
    super(code);
  }
}

export const VRS_LAPS_LIMITS = { maxChars: 2 * 1024 * 1024, maxLaps: 2000, maxArray: 10_000 };

const LAP = 'com.VirtualRacingSchool.WebApp.shared.Lap';
const WEATHER = 'com.VirtualRacingSchool.WebApp.shared.WeatherInfo';
const CLOUD_COVER = 'com.VirtualRacingSchool.WebApp.shared.WeatherInfo$CloudCover';
const TIRES = 'com.VirtualRacingSchool.WebApp.shared.Lap$TiresData';
const TIRE = 'com.VirtualRacingSchool.WebApp.shared.Lap$TireData';
const CAR_SETUP = 'com.VirtualRacingSchool.WebApp.shared.CarSetups.CarSetup';
const OBJECTIFY_KEY = 'com.googlecode.objectify.Key';
const DATASTORE_KEY = 'com.google.appengine.api.datastore.Key';
// Only ordinal 1 has been seen (PARTLY_CLOUDY); the others are left unknown until a capture shows them
const CLOUD_COVER_SKY: Record<number, 'partlyCloudy'> = { 1: 'partlyCloudy' };

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789$_';
// A GWT long (base 64, most significant digit first), within a double's exact range
export function gwtLong(text: string): number | null {
  if (!/^[A-Za-z0-9$_]{1,9}$/.test(text)) return null;
  let v = 0;
  for (const c of text) v = v * 64 + BASE64.indexOf(c);
  return v;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

class Reader {
  private i: number;
  private seen: GwtObject[] = [];
  constructor(
    private data: Raw[],
    private strings: string[]
  ) {
    this.i = data.length;
  }
  get remaining() {
    return this.i;
  }
  private next(): Raw {
    if (this.i <= 0) throw new VrsLapsError('malformed');
    return this.data[--this.i];
  }
  int(): number {
    const v = this.next();
    if (!Number.isInteger(v)) throw new VrsLapsError('malformed');
    return v as number;
  }
  float(): number {
    const v = this.next();
    if (!finite(v)) throw new VrsLapsError('malformed');
    return v;
  }
  long(): string {
    const v = this.next();
    if (typeof v !== 'string' || gwtLong(v) === null) throw new VrsLapsError('malformed');
    return v;
  }
  string(): string | null {
    const index = this.int();
    if (index === 0) return null;
    if (index < 1 || index > this.strings.length) throw new VrsLapsError('malformed');
    return this.strings[index - 1];
  }
  object(expected?: string): GwtObject | null {
    const token = this.int();
    if (token === 0) return null;
    let found: GwtObject;
    if (token < 0) {
      if (-token > this.seen.length) throw new VrsLapsError('malformed');
      found = this.seen[-token - 1];
    } else {
      if (token > this.strings.length) throw new VrsLapsError('malformed');
      const type = this.strings[token - 1].replace(/\/\d+$/, '');
      found = { type, value: null };
      this.seen.push(found);
      found.value = this.fields(type);
    }
    if (expected && found.type !== expected) throw new VrsLapsError('unknownType');
    return found;
  }
  private floats(): number[] {
    const n = this.int();
    if (n < 0 || n > VRS_LAPS_LIMITS.maxArray) throw new VrsLapsError('malformed');
    return Array.from({ length: n }, () => this.float());
  }
  private fields(type: string): unknown {
    switch (type) {
      case 'java.util.ArrayList': {
        const n = this.int();
        if (n < 0 || n > VRS_LAPS_LIMITS.maxLaps) throw new VrsLapsError('malformed');
        return Array.from({ length: n }, () => this.object());
      }
      case '[F':
        return this.floats();
      case 'java.lang.Float':
      case 'java.lang.Double':
        return this.float();
      case 'java.lang.Integer':
        return this.int();
      case 'java.lang.Boolean':
        return this.int() !== 0;
      case 'java.lang.Long':
      case 'java.util.Date':
        return gwtLong(this.long());
      case 'java.lang.String':
        return this.string();
      case OBJECTIFY_KEY:
        return this.object(DATASTORE_KEY)?.value ?? null;
      case DATASTORE_KEY: {
        const parent = this.object(DATASTORE_KEY);
        return { parent: parent?.value ?? null, kind: this.string(), id: this.long(), name: this.string() };
      }
      case CLOUD_COVER:
        return this.int();
      case TIRE:
        return { pressuresKpa: [this.float(), this.float()], tempsC: this.object('[F')?.value ?? [], wear: this.object('[F')?.value ?? [] };
      case TIRES:
        return [this.object(TIRE), this.object(TIRE), this.object(TIRE), this.object(TIRE)].map((t) => t?.value ?? null);
      case WEATHER:
        return {
          airTempC: this.object(),
          cloudCover: this.object(),
          fog: this.object(),
          flag: this.object(),
          unknownA: this.object(),
          unknownB: this.object(),
          humidity: this.object(),
          start: this.object(),
          trackTempC: this.object(),
          unknownC: this.object(),
          windDir: this.object(),
          windSpeed: this.object(),
        };
      case LAP: {
        const airTempC = this.float();
        const setup = this.object(OBJECTIFY_KEY)?.value as { name?: string | null } | null; // the CarSetup's key
        for (let k = 0; k < 5; k++) this.float();
        const id = this.long();
        this.float();
        this.int();
        this.int();
        this.float();
        const lapTimeS = this.float();
        const sectors = this.object('[F');
        this.object(OBJECTIFY_KEY); // the Session's key
        this.object();
        const fuelStartL = this.float();
        const tires = this.object(TIRES);
        const trackTempC = this.float();
        const weather = this.object(WEATHER);
        return { id, airTempC, setupKey: setup?.name ?? null, lapTimeS, sectors: sectors?.value ?? [], fuelStartL, tires: tires?.value ?? null, trackTempC, weather: weather?.value ?? null };
      }
      case CAR_SETUP: {
        this.int(); // 1 in the one capture seen; its meaning is unknown, so it isn't used
        const sha1 = this.string();
        const fileName = this.string();
        this.object(OBJECTIFY_KEY); // the Session's key
        const values = this.string();
        const saved = this.object('java.util.Date');
        return { sha1, fileName, values, savedAt: saved?.value ?? null };
      }
      default:
        throw new VrsLapsError('unknownType');
    }
  }
}

// The payload array of `//OK[...]`, without the string table, flags and version, and the string table. getLaps's
// answer is plain JSON (no `+` or `.concat` joins at this size); anything else is refused.
function payloadOf(text: string): { data: Raw[]; strings: string[] } {
  if (typeof text !== 'string' || !text.startsWith('//OK')) throw new VrsLapsError('notOk');
  if (text.length > VRS_LAPS_LIMITS.maxChars) throw new VrsLapsError('tooLarge');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(4));
  } catch {
    throw new VrsLapsError('malformed');
  }
  if (!Array.isArray(parsed) || parsed.length < 3) throw new VrsLapsError('malformed');
  const strings = parsed[parsed.length - 3];
  if (!Array.isArray(strings) || !strings.every((s) => typeof s === 'string')) throw new VrsLapsError('malformed');
  const data = parsed.slice(0, -3);
  if (!data.every((v) => finite(v) || typeof v === 'string')) throw new VrsLapsError('malformed');
  return { data: data as Raw[], strings: strings as string[] };
}

const num = (o: unknown): number | null => {
  const v = (o as GwtObject | null)?.value;
  return finite(v) ? v : null;
};
const round = (v: number | null, places: number) => (v === null ? null : Math.round(v * 10 ** places) / 10 ** places);
const pad = (n: number) => String(n).padStart(2, '0');

function weatherOf(raw: Record<string, unknown> | null): VrsWeather | null {
  if (!raw) return null;
  const cloudCover = num(raw.cloudCover);
  const start = num(raw.start);
  const when = start !== null ? new Date(start) : null;
  const valid = when && !Number.isNaN(when.getTime());
  const dir = num(raw.windDir);
  const fraction = (v: number | null) => (v !== null && v >= 0 && v <= 1 ? round(v * 100, 1) : null);
  return {
    airTempC: round(num(raw.airTempC), 2),
    cloudCover,
    sky: cloudCover !== null ? (CLOUD_COVER_SKY[cloudCover] ?? null) : null,
    fogPct: fraction(num(raw.fog)),
    humidityPct: fraction(num(raw.humidity)),
    // VRS shows the stored time as it is (3:15 pm for 15:15 UTC), the simulated session's own clock
    simulatedDate: valid ? `${when.getUTCFullYear()}-${pad(when.getUTCMonth() + 1)}-${pad(when.getUTCDate())}` : null,
    simulatedTimeOfDay: valid ? `${pad(when.getUTCHours())}:${pad(when.getUTCMinutes())}` : null,
    trackTempC: round(num(raw.trackTempC), 2),
    windDirectionDeg: dir !== null ? round((((dir * 180) / Math.PI) % 360 + 360) % 360, 0) : null,
    windSpeedMs: round(num(raw.windSpeed), 2),
  };
}

// Every lap of a getLaps answer
export function decodeVrsLaps(text: string): VrsLap[] {
  const { data, strings } = payloadOf(text);
  const reader = new Reader(data, strings);
  const list = reader.object('java.util.ArrayList');
  // The whole answer must be read: a layout that's off by a field never lines up to the end
  if (!list || reader.remaining !== 0) throw new VrsLapsError('notLaps');
  return (list.value as (GwtObject | null)[]).map((entry) => {
    if (!entry || entry.type !== LAP) throw new VrsLapsError('notLaps');
    const lap = entry.value as { id: string; setupKey: string | null; airTempC: number; lapTimeS: number; sectors: number[]; fuelStartL: number; tires: (VrsTire | null)[] | null; trackTempC: number; weather: Record<string, unknown> | null };
    const tires = lap.tires && lap.tires.every((t): t is VrsTire => !!t) ? lap.tires : null;
    return {
      id: lap.id,
      lapTimeS: lap.lapTimeS > 0 ? round(lap.lapTimeS, 3) : null,
      sectorTimesS: lap.sectors,
      // A lap without VRS's weather (an out lap) has no readings of its own either
      airTempC: lap.weather ? round(lap.airTempC, 2) : null,
      trackTempC: lap.weather ? round(lap.trackTempC, 2) : null,
      fuelStartL: lap.weather && lap.fuelStartL > 0 ? round(lap.fuelStartL, 2) : null,
      weather: weatherOf(lap.weather),
      tires,
      setupKey: typeof lap.setupKey === 'string' && SHA1.test(lap.setupKey) ? lap.setupKey : null,
    };
  });
}

// VRS's sessions are recorded at 50 % track usage (the session page's Track state), which getLaps doesn't carry: the
// site owner's rule is to always set it for a VRS lap, as the provider's default rather than a reading
export const VRS_TRACK_USAGE_PCT = 50;
export function vrsDefaultConditions(): ReferenceConditions {
  return { trackUsagePct: { value: VRS_TRACK_USAGE_PCT, source: 'telemetryPlanDefault' } };
}

// The conditions of one lap for the import form, each with where it came from: the lap's own readings are
// lapSpecific (VRS gives them for that lap); WeatherInfo, the same on every lap of the session, is sessionLevel;
// track usage is VRS's default. Fields VRS doesn't give (wetness, tires) stay out, for the Admin to fill in.
export function vrsLapConditions(lap: VrsLap): ReferenceConditions {
  const out: ReferenceConditions = vrsDefaultConditions();
  const put = (field: ConditionField, value: number | string | null, source: ConditionValue['source']) => {
    if (value !== null) out[field] = { value, source };
  };
  const w = lap.weather;
  put('airTempC', lap.airTempC ?? w?.airTempC ?? null, lap.airTempC !== null ? 'lapSpecific' : 'sessionLevel');
  put('trackTempC', lap.trackTempC ?? w?.trackTempC ?? null, lap.trackTempC !== null ? 'lapSpecific' : 'sessionLevel');
  put('fuelLiters', lap.fuelStartL, 'lapSpecific');
  if (w) {
    put('humidityPct', w.humidityPct, 'sessionLevel');
    put('windSpeedMs', w.windSpeedMs, 'sessionLevel');
    put('windDirectionDeg', w.windDirectionDeg, 'sessionLevel');
    put('sky', w.sky, 'sessionLevel');
    put('simulatedDate', w.simulatedDate, 'sessionLevel');
    put('simulatedTimeOfDay', w.simulatedTimeOfDay, 'sessionLevel');
  }
  return out;
}

// The conditions of the lap `lapId` (the telemetry request's Lap key ID) in a getLaps answer, or why there are none
export function conditionsFromVrsLaps(text: string, lapId: string): { ok: true; lap: VrsLap; conditions: ReferenceConditions } | { ok: false; reason: VrsLapsError['code'] | 'lapNotFound' | 'noWeather' } {
  let laps: VrsLap[];
  try {
    laps = decodeVrsLaps(text);
  } catch (error) {
    return { ok: false, reason: error instanceof VrsLapsError ? error.code : 'malformed' };
  }
  const lap = laps.find((l) => l.id === lapId);
  if (!lap) return { ok: false, reason: 'lapNotFound' };
  if (!lap.weather) return { ok: false, reason: 'noWeather' };
  return { ok: true, lap, conditions: vrsLapConditions(lap) };
}

// ---------------------------------------------------------------------------------------------------------------
// The session's setups: DataStoreService.getCarSetups(Key<Session>), asked for in getLaps's shape (seen 2026-12-11).
// It answers an ArrayList of CarSetups.CarSetup: an int (1, meaning unknown), the file's SHA-1 (the name of the CarSetup key each Lap carries),
// the file name as the driver saved it (e.g. fixed.sto), the Session's key, the setup as iRacing's session info
// CarSetup YAML ("CarSetup:\n TiresAero: ..."), and when VRS stored it.

export type VrsSetup = { sha1: string; fileName: string; values: string; savedAt: number | null };

const SHA1 = /^[0-9a-f]{40}$/;
export const VRS_SETUP_LIMITS = { maxNameChars: 200, maxValuesChars: 64 * 1024 };

// A setup's YAML as VRS gives it: iRacing's CarSetup section, nothing else
export const isCarSetupYaml = (text: unknown): text is string =>
  typeof text === 'string' && text.length <= VRS_SETUP_LIMITS.maxValuesChars && /^CarSetup:\r?\n /.test(text);

export function decodeVrsSetups(text: string): VrsSetup[] {
  const { data, strings } = payloadOf(text);
  const reader = new Reader(data, strings);
  const list = reader.object('java.util.ArrayList');
  if (!list || reader.remaining !== 0) throw new VrsLapsError('notLaps');
  return (list.value as (GwtObject | null)[]).map((entry) => {
    if (!entry || entry.type !== CAR_SETUP) throw new VrsLapsError('notLaps');
    const s = entry.value as { sha1: string | null; fileName: string | null; values: string | null; savedAt: number | null };
    if (!s.sha1 || !SHA1.test(s.sha1) || !s.fileName || !isCarSetupYaml(s.values)) throw new VrsLapsError('notLaps');
    return { sha1: s.sha1, fileName: s.fileName.slice(0, VRS_SETUP_LIMITS.maxNameChars), values: s.values, savedAt: s.savedAt };
  });
}

// The expert lap's setup: the one whose SHA-1 is the lap's CarSetup key, else the session's only setup (a lap from
// before VRS recorded the key); never a guess between several
export function setupFromVrs(text: string, lap: Pick<VrsLap, 'setupKey'> | null): { ok: true; setup: VrsSetup; matched: 'lapKey' | 'onlySetup' } | { ok: false; reason: VrsLapsError['code'] | 'noSetup' | 'ambiguous' } {
  let setups: VrsSetup[];
  try {
    setups = decodeVrsSetups(text);
  } catch (error) {
    return { ok: false, reason: error instanceof VrsLapsError ? error.code : 'malformed' };
  }
  const byKey = lap?.setupKey ? setups.find((s) => s.sha1 === lap.setupKey) : undefined;
  if (byKey) return { ok: true, setup: byKey, matched: 'lapKey' };
  if (lap?.setupKey) return { ok: false, reason: 'noSetup' };
  if (setups.length === 1) return { ok: true, setup: setups[0], matched: 'onlySetup' };
  return { ok: false, reason: setups.length ? 'ambiguous' : 'noSetup' };
}

// A VRS setup named exactly fixed.sto (any case) is the session's fixed setup, at the owner's request: it pre-fills
// the Setup type as Fixed, which the Admin can still change. Any other name says nothing about it.
export function setupTypeFromVrsSetup(name: string | null | undefined): 'fixed' | null {
  return name?.trim().toLowerCase() === 'fixed.sto' ? 'fixed' : null;
}

// The conditions with the Setup type a fixed.sto setup gives; anything else unchanged
export function withVrsSetupType(conditions: ReferenceConditions, setup: Pick<VrsSetup, 'fileName'> | null): ReferenceConditions {
  if (!setup || !setupTypeFromVrsSetup(setup.fileName)) return conditions;
  return { ...conditions, setupType: { value: 'fixed', source: 'lapSpecific', note: setup.fileName } };
}
