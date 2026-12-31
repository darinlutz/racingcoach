import { MAX_LAP_CSV_BYTES, MAX_LAP_GZIP_BYTES } from './lapSizeLimits';
import { gunzipSync, gzipSync } from 'node:zlib';
import { z } from 'zod';
import { isUniqueViolation, query, transaction } from './db';
import { getLapObject, mapLimited, putLapObject, telemetryStorageMode, telemetryStore, type StoredLapObject } from './telemetryStorage';
import { LAP_COMPRESSION, LAP_CONTENT_TYPE, lapObjectKey, sha256Hex, STORAGE_PROVIDERS, STORAGE_STATUS } from './telemetryStorageRules';
import { PENDING_GRACE_SQL } from './telemetryStorageSchema';
import { canSeeAllLaps, ROLES } from './roles';
import { lapCsvTrackLengthFeet, saveTrackLength } from './trackLengths';
import { sameTrackName } from './lapData';
import { altitudesPlausible, boundsPlausible, outlineLengthFeet, outlinePlausible } from './trackDataTrust';
import { lapCsvBounds, saveTrackBounds, saveTrackLocation, trackNeedsBounds, type TrackBounds } from './trackLocations';
import {
  closeStoredTrackOutlines,
  lapCsvOutline,
  medianOutline,
  MIN_MEDIAN_LAPS,
  saveOutlineAltitudes,
  saveTrackOutline,
  trackNeedsAltitudes,
  trackNeedsOutline,
  type TrackOutline,
} from './trackOutlines';
import { learnMeasuredPit } from './virtualCircuit/measuredPitStore';
import { ensureUserSchema } from './users';
import { lapCompletedAt } from './lapRetentionRules';
import { resolveSimulatorCar, resolveSimulatorTrack } from './simulatorMappings';
import { DEFAULT_SIMULATOR } from './simulators';
import { withWorldPositions } from './worldPositions';
import { LAP_FLAGS, type LapFlag } from './raceFlags';

// Laps uploaded by the telemetry collector (collector/ in this repo), stored in
// racingcoach."CollectorLaps". Each lap is one CSV as the collector writes it (iRacing variable names
// and units, one row per 60 Hz sample), kept gzip-compressed: inline in csv_gzip, or as an object in the telemetry
// store (telemetryStorage.ts, docs/telemetry-storage.md), as each row's storage_provider says. Only this module reads
// or writes the CSV bytes, so its callers never know which.

// Same limit as the lap CSVs the Racing page's tabs accept (lapData.ts); see lapSizeLimits.ts
const MAX_CSV_BYTES = MAX_LAP_CSV_BYTES;
export const MAX_UPLOAD_BYTES = MAX_LAP_GZIP_BYTES;

// Columns the lap analysis reads (readLapSamples in lapData.ts)
const REQUIRED_COLUMNS = ['Speed', 'LapDistPct', 'Brake', 'Throttle'];

// The lap's details, as the collector sends them next to the CSV: its session.json lap entry plus the
// session's track, car, driver and iRacing IDs. clientLapId is the collector's own ID for the lap.
// One tire's reading across its tread, left to right as iRacing names them (L, M, R: a left tire's L is its outside, a
// right tire's its inside): carcass temperatures in °C and the tread remaining, 0-1
const tireCornerSchema = z.object({
  tempC: z.array(z.number().min(-60).max(400)).length(3),
  wear: z.array(z.number().min(0).max(1)).length(3),
});

// The four tires as iRacing read them when the car stopped in its pit stall after the run's last lap (the collector's
// PitStallTires; iRacing updates the tread and these temperatures only there)
export const tireReadingSchema = z.object({ lf: tireCornerSchema, rf: tireCornerSchema, lr: tireCornerSchema, rr: tireCornerSchema });

export type TireReading = z.infer<typeof tireReadingSchema>;

export const collectorLapSchema = z.object({
  // Which simulator (simulators/capabilities.json) and the format of these details, with the adapter's version;
  // collectors before they sent them are iRacing's, format 1. trackKey is that simulator's own id for the track, and
  // carKey for the car (iRacing's CarPath, e.g. "mercedesw13", from collectors after 1.68.0; carPictures.ts finds the
  // car's picture by it)
  simulator: z.string().trim().toLowerCase().min(1).max(40).nullish(),
  payloadVersion: z.number().int().positive().max(1000).nullish(),
  adapterVersion: z.string().trim().min(1).max(40).nullish(),
  carKey: z.string().trim().min(1).max(200).nullish(),
  clientLapId: z.uuid(),
  track: z.string().trim().min(1).max(200),
  // iRacing's track key (WeekendInfo.TrackName, e.g. "twinring fullrc"); collectors before 1.29.0 don't send it
  trackKey: z.string().trim().min(1).max(200).nullish(),
  // iRacing's length of the track in feet (WeekendInfo.TrackLength); collectors before it was sent don't send it
  trackLengthFeet: z.number().positive().max(1_000_000).nullish(),
  // iRacing's location of the track in degrees (WeekendInfo.TrackLatitude/TrackLongitude); collectors before 1.39.0 don't send it
  trackLatitude: z.number().min(-90).max(90).nullish(),
  trackLongitude: z.number().min(-180).max(180).nullish(),
  car: z.string().trim().min(1).max(200),
  driver: z.string().trim().min(1).max(200),
  sessionId: z.number().int().min(0),
  subSessionId: z.number().int().min(0),
  sessionNum: z.number().int().min(0).max(1000),
  sessionType: z.string().trim().min(1).max(100),
  lapNumber: z.number().int().min(0).max(100_000),
  lapTimeSeconds: z.number().positive().max(3600),
  samples: z.number().int().positive().max(1_000_000),
  missingSamples: z.number().int().min(0),
  incidents: z.number().int().min(0).max(1000),
  pitRoad: z.boolean(),
  offTrack: z.boolean(),
  // From collectors from 1.107.0: the lap left pit road (the out lap from the pit stall, or a lap with a pit stop),
  // and the flags iRacing showed during it
  pitOut: z.boolean().nullish(),
  flags: z.array(z.enum(LAP_FLAGS)).max(LAP_FLAGS.length).nullish(),
  // From collectors from 1.138.0: lap share where OnPitRoad (ACC/AC isInPitLane) became true and false
  pitLaneEntryPct: z.number().min(0).max(1).nullish(),
  pitLaneExitPct: z.number().min(0).max(1).nullish(),
  // From collectors from 1.110.0: each of the track's timing sectors' time in seconds, null for a sector the lap didn't
  // drive in full (the out lap's before it left the pit stall); none without the track's sectors
  sectorTimes: z.array(z.number().positive().max(3600).nullable()).min(1).max(20).nullish(),
  // From collectors from 1.111.0: the car's setup (DriverSetupName) and whether the session's setup is fixed, and on the
  // run's last lap the tires when the car stopped in its pit stall
  setupName: z.string().trim().min(1).max(200).nullish(),
  setupFixed: z.boolean().nullish(),
  tires: tireReadingSchema.nullish(),
  recordedAt: z.iso.datetime({ offset: true }),
  // The weather at the end of the lap and the session's track usage; collectors before 1.40.0 don't send it
  conditions: z
    .object({
      trackTempC: z.number().min(-60).max(100).nullish(),
      airTempC: z.number().min(-60).max(70).nullish(),
      relativeHumidity: z.number().min(0).max(1).nullish(),
      windVelocity: z.number().min(0).max(150).nullish(),
      windDirection: z.number().min(-10).max(10).nullish(),
      trackUsage: z.string().trim().min(1).max(100).nullish(),
      // From collectors from 1.94.0: the rain (Precipitation, 0-1), iRacing's TrackWetness (0 unknown, 1 dry to 7
      // extremely wet), whether the session is declared wet, and the fitted tires (PlayerTireCompound and its
      // TireCompoundType from session info)
      precipitation: z.number().min(0).max(1).nullish(),
      trackWetness: z.number().int().min(0).max(20).nullish(),
      declaredWet: z.boolean().nullish(),
      tireCompound: z.number().int().min(-1).max(50).nullish(),
      tireCompoundType: z.string().trim().min(1).max(50).nullish(),
    })
    .nullish(),
});

export type CollectorLap = z.infer<typeof collectorLapSchema>;

// A lap's weather, in iRacing's units: °C, humidity 0-1, wind in m/s and radians (iRacing's WindDir). trackUsage is
// iRacing's words for the session's rubber (SessionTrackRubberState, e.g. "moderate usage")
export type LapConditions = {
  trackTempC: number | null;
  airTempC: number | null;
  relativeHumidity: number | null;
  windVelocity: number | null;
  windDirection: number | null;
  trackUsage: string | null;
  // null for laps from collectors before 1.94.0
  precipitation: number | null;
  trackWetness: number | null;
  declaredWet: boolean | null;
  tireCompound: number | null;
  tireCompoundType: string | null;
};

function toLapConditions(conditions: CollectorLap['conditions']): LapConditions | null {
  if (!conditions) return null;
  return {
    trackTempC: conditions.trackTempC ?? null,
    airTempC: conditions.airTempC ?? null,
    relativeHumidity: conditions.relativeHumidity ?? null,
    windVelocity: conditions.windVelocity ?? null,
    windDirection: conditions.windDirection ?? null,
    trackUsage: conditions.trackUsage ?? null,
    precipitation: conditions.precipitation ?? null,
    trackWetness: conditions.trackWetness ?? null,
    declaredWet: conditions.declaredWet ?? null,
    tireCompound: conditions.tireCompound ?? null,
    tireCompoundType: conditions.tireCompoundType ?? null,
  };
}

export class InvalidLapCsvError extends Error {}

// The lap's retention period has already ended (lapRetentionRules.ts), or the cleanup job deleted it before: it isn't
// stored, and an upload never restarts the clock. The collector stops trying to upload it.
export class LapExpiredError extends Error {
  constructor() {
    super('This lap is past its retention period and was not stored');
  }
}

// Track position columns the collector adds from iRacing's .ibt file once the session's file is written
// (iRacing's live telemetry doesn't include them). Lat/Lon in degrees, Alt in meters.
const POSITION_COLUMNS = ['Lat', 'Lon'];

// Checks the upload is a gzip-compressed lap CSV with one row per sample and the columns the analysis
// needs. Returns the CSV's uncompressed size in bytes, and whether every row has a track position.
export function checkLapCsv(csvGzip: Buffer, samples: number): { csvBytes: number; hasPosition: boolean } {
  let csv: Buffer;
  try {
    csv = gunzipSync(csvGzip, { maxOutputLength: MAX_CSV_BYTES });
  } catch {
    throw new InvalidLapCsvError(`csv must be a gzip-compressed CSV of at most ${MAX_CSV_BYTES / 1024 / 1024} MB`);
  }

  const lines = csv.toString('utf8').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const header = (lines[0] ?? '').split(',').map((column) => column.trim());
  const missing = REQUIRED_COLUMNS.filter((column) => !header.includes(column));
  if (missing.length > 0) {
    throw new InvalidLapCsvError(`csv is missing columns: ${missing.join(', ')}`);
  }
  if (lines.length - 1 !== samples) {
    throw new InvalidLapCsvError(`csv has ${lines.length - 1} rows but the lap has ${samples} samples`);
  }
  // A simulator leaves a channel it doesn't give empty, never 0 (LapCsvFormat.cs); every analysis needs these, so a
  // lap with one entirely empty can't be read as a lap at all. A cell missing here and there is filled from its
  // neighbours when the lap is read (lapSamplesFromText).
  const empty = REQUIRED_COLUMNS.filter((column) => {
    const index = header.indexOf(column);
    return !lines.slice(1).some((line) => (line.split(',')[index] ?? '').trim() !== '');
  });
  if (empty.length > 0) {
    throw new InvalidLapCsvError(`csv has no values in columns: ${empty.join(', ')}`);
  }

  const positionIndexes = POSITION_COLUMNS.map((column) => header.indexOf(column));
  const hasPosition =
    positionIndexes.every((index) => index >= 0) &&
    lines.slice(1).every((line) => {
      const cells = line.split(',');
      return positionIndexes.every((index) => (cells[index] ?? '').trim() !== '');
    });
  return { csvBytes: csv.length, hasPosition };
}

// Where a row's CSV is. csv_gzip only for inline rows: a migrated row may still hold its old copy until the legacy
// purge, which isn't read (or even fetched from TOAST) once the row reads from the store.
// The simulator, its own track id and whether the lap is clean are for placing world coordinates (worldPositions.ts).
const STORAGE_COLUMNS = `l.id AS storage_row_id, l.storage_provider, l.storage_bucket, l.storage_key, l.checksum_sha256,
  CASE WHEN l.storage_provider = '${STORAGE_PROVIDERS.postgres}' THEN l.csv_gzip END AS csv_gzip,
  l.simulator AS storage_simulator, l.native_track_key AS storage_native_track_key,
  NOT (l.pit_road OR l.off_track) AS storage_clean`;

type StorageRow = {
  storage_row_id: number;
  storage_provider: string;
  storage_bucket: string | null;
  storage_key: string | null;
  checksum_sha256: string | null;
  csv_gzip: Buffer | null;
  storage_simulator: string;
  storage_native_track_key: string | null;
  storage_clean: boolean;
};

// The row's compressed CSV, or null when its object is gone (e.g. a database restored from a backup brought back a
// row whose object was already deleted): the row is marked missing and the lap is treated as not there. A store that
// can't be reached throws, so the caller fails rather than coaching from fewer laps than it was given.
async function lapGzip(row: StorageRow): Promise<Buffer | null> {
  if (row.storage_provider === STORAGE_PROVIDERS.postgres) return row.csv_gzip;
  const bytes = await getLapObject(row.storage_bucket!, row.storage_key!, row.checksum_sha256);
  if (bytes) return bytes;
  console.error(`Lap object missing: lap ${row.storage_row_id}, ${row.storage_bucket}/${row.storage_key}`);
  await query(
    `UPDATE racingcoach."CollectorLaps" SET storage_status = $3 WHERE id = $1 AND storage_key = $2`,
    [row.storage_row_id, row.storage_key, STORAGE_STATUS.missing]
  ).catch(() => {});
  return null;
}

const gunzipCsv = (gzip: Buffer) => gunzipSync(gzip, { maxOutputLength: MAX_CSV_BYTES });

// The row's CSV as analysis reads it: another simulator's world coordinates placed on the earth as Lat/Lon/Alt
// (worldPositions.ts); null when its object is gone (lapGzip)
async function lapCsvText(row: StorageRow): Promise<string | null> {
  const gzip = await lapGzip(row);
  if (!gzip) return null;
  return withWorldPositions(gunzipCsv(gzip).toString('utf8'), {
    simulator: row.storage_simulator,
    nativeTrackKey: row.storage_native_track_key,
    clean: row.storage_clean,
  });
}

// How many laps' objects one reader fetches at once
const READ_CONCURRENCY = 6;

// A stored lap's details, as listed on the Racing page (the CSV itself comes from readCollectorLapCsv)
export type CollectorLapSummary = {
  id: number;
  clientLapId: string;
  track: string;
  // iRacing's track key (WeekendInfo.TrackName), which finds the Track Data track (its `name` on the Racing
  // page, see toLapTrack) when iRacing names the layout differently; null for laps from collectors before 1.29.0
  trackKey: string | null;
  // The simulator the lap is from and, for one other than iRacing, its own id for the track (trackKey is then the
  // site's track it's mapped to, simulatorMappings.ts, or null)
  simulator: string;
  nativeTrackKey: string | null;
  car: string;
  // iRacing's car path (CarPath, collectors after 1.68.0) for an iRacing lap, which finds the car's 3D model exactly
  // (docs/car-models.md); null for other simulators' laps (their own car ids) and older laps
  carKey: string | null;
  // The RacingCoach account that uploaded the lap, and its name. That's who drove it as far as the site is
  // concerned: iRacingDriver is the name iRacing reported, which is whoever the sim was logged in as (e.g. a
  // friend driving on someone else's iRacing account)
  userId: number;
  driver: string;
  iracingDriver: string;
  sessionId: number;
  subSessionId: number;
  sessionNum: number;
  sessionType: string;
  lapNumber: number;
  lapTimeSeconds: number;
  samples: number;
  missingSamples: number;
  incidents: number;
  pitRoad: boolean;
  offTrack: boolean;
  // false and [] for laps from collectors before 1.107.0
  pitOut: boolean;
  flags: LapFlag[];
  // Each timing sector's time in seconds (null for one not driven in full); null for laps from collectors before 1.110.0
  sectorTimes: (number | null)[] | null;
  // The car's setup and whether the session's setup is fixed, and the tires when the car stopped in its pit stall after
  // this lap (only a run's last lap has them); null for laps from collectors before 1.111.0
  setupName: string | null;
  setupFixed: boolean | null;
  tires: TireReading | null;
  recordedAt: string;
  // When the lap was completed, for its retention, and when it's deleted (lapRetentionRules.ts)
  completedAt: string;
  expiresAt: string;
  // null for laps from collectors before 1.40.0
  conditions: LapConditions | null;
};

// How many of the user's most recent laps the Racing page lists
const LIST_LIMIT = 1000;

// The signed-in user looking at recorded laps. Coaches and Admins can see every driver's laps (canSeeAllLaps);
// Users their own and Coaches' laps, never another User's (or an Admin's)
export type LapViewer = { id: number; role: string | null | undefined };

// The SQL condition for the laps the viewer can see, on "CollectorLaps" l joined to the uploader's "Users" u, with
// lapViewerParam as parameter $n. ROLES.coach is a constant, not user input. Never an expired lap (lapRetentionDb.ts),
// even before the cleanup job has deleted it.
const visibleTo = (n: number) =>
  `($${n}::integer IS NULL OR l.user_id = $${n} OR u.role = '${ROLES.coach}') AND l.expires_at > now()`;

// The visibleTo parameter: null for a viewer who can see every driver's laps
const lapViewerParam = (viewer: LapViewer) => (canSeeAllLaps(viewer.role) ? null : viewer.id);

// The laps the viewer can see, newest first: with driverIds, only those drivers' (the Racing page's Driver box);
// null for every driver the viewer can see
export async function listCollectorLaps(viewer: LapViewer, driverIds: number[] | null): Promise<CollectorLapSummary[]> {
  await ensureUserSchema();
  const rows = await query<{
    id: number;
    client_lap_id: string;
    track: string;
    track_key: string | null;
    simulator: string;
    native_track_key: string | null;
    car: string;
    car_key: string | null;
    user_id: number;
    user_name: string;
    driver: string;
    iracing_session_id: string;
    iracing_subsession_id: string;
    session_num: number;
    session_type: string;
    lap_number: number;
    lap_time_seconds: number;
    sample_count: number;
    missing_samples: number;
    incidents: number;
    pit_road: boolean;
    off_track: boolean;
    pit_out: boolean;
    flags: string[] | null;
    sector_times: (number | null)[] | null;
    setup_name: string | null;
    setup_fixed: boolean | null;
    tire_reading: TireReading | null;
    recorded_at: Date;
    completed_at: Date;
    expires_at: Date;
    conditions: LapConditions | null;
  }>(
    `SELECT l.id, l.client_lap_id, l.track, l.track_key, l.simulator, l.native_track_key, l.car, l.car_key, l.user_id, u.user_name, l.driver, l.iracing_session_id,
            l.iracing_subsession_id, l.session_num, l.session_type, l.lap_number, l.lap_time_seconds, l.sample_count,
            l.missing_samples, l.incidents, l.pit_road, l.off_track, l.pit_out, l.flags, l.sector_times, l.setup_name, l.setup_fixed, l.tire_reading, l.recorded_at, l.completed_at,
            l.expires_at, l.conditions
     FROM racingcoach."CollectorLaps" l JOIN racingcoach."Users" u ON u.id = l.user_id
     WHERE ${visibleTo(1)} AND ($2::integer[] IS NULL OR l.user_id = ANY($2::integer[]))
     ORDER BY l.recorded_at DESC, l.id DESC LIMIT $3`,
    [lapViewerParam(viewer), driverIds, LIST_LIMIT]
  );
  return rows.map((row) => ({
    id: row.id,
    clientLapId: row.client_lap_id,
    track: row.track,
    trackKey: row.track_key,
    simulator: row.simulator,
    nativeTrackKey: row.native_track_key,
    car: row.car,
    carKey: row.simulator === 'iracing' ? row.car_key : null,
    userId: Number(row.user_id),
    driver: row.user_name,
    iracingDriver: row.driver,
    // BIGINT columns come back from pg as strings
    sessionId: Number(row.iracing_session_id),
    subSessionId: Number(row.iracing_subsession_id),
    sessionNum: row.session_num,
    sessionType: row.session_type,
    lapNumber: row.lap_number,
    lapTimeSeconds: row.lap_time_seconds,
    samples: row.sample_count,
    missingSamples: row.missing_samples,
    incidents: row.incidents,
    pitRoad: row.pit_road,
    offTrack: row.off_track,
    pitOut: row.pit_out,
    flags: (row.flags ?? []).filter((flag): flag is LapFlag => (LAP_FLAGS as readonly string[]).includes(flag)),
    sectorTimes: row.sector_times,
    setupName: row.setup_name,
    setupFixed: row.setup_fixed,
    tires: row.tire_reading,
    recordedAt: row.recorded_at.toISOString(),
    completedAt: row.completed_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    conditions: row.conditions,
  }));
}

// The lap's CSV, or null if there's no lap with that id or the viewer can't see it (see LapViewer)
export async function readCollectorLapCsv(viewer: LapViewer, id: number): Promise<string | null> {
  await ensureUserSchema();
  const [row] = await query<StorageRow>(
    `SELECT ${STORAGE_COLUMNS} FROM racingcoach."CollectorLaps" l JOIN racingcoach."Users" u ON u.id = l.user_id
     WHERE l.id = $1 AND ${visibleTo(2)}`,
    [id, lapViewerParam(viewer)]
  );
  if (!row) return null;
  return lapCsvText(row);
}

// One of the user's own laps as its uncompressed CSV bytes, for Download My Data (personalDataExport.ts); null when
// it isn't theirs, has expired or its object is gone
export async function readOwnLapCsvBytes(userId: number, lapId: number): Promise<Buffer | null> {
  await ensureUserSchema();
  const [row] = await query<StorageRow>(
    `SELECT ${STORAGE_COLUMNS} FROM racingcoach."CollectorLaps" l WHERE l.id = $1 AND l.user_id = $2 AND l.expires_at > now()`,
    [lapId, userId]
  );
  if (!row) return null;
  const gzip = await lapGzip(row);
  return gzip ? gunzipCsv(gzip) : null;
}

// The CSVs of the user's own laps with these numbers in one iRacing session, for AI Race Director's graphics
export async function ownSessionLaps(userId: number, subSessionId: number, sessionNum: number, lapNumbers: number[]): Promise<string[]> {
  if (lapNumbers.length === 0) return [];
  await ensureUserSchema();
  const rows = await query<StorageRow>(
    `SELECT ${STORAGE_COLUMNS} FROM racingcoach."CollectorLaps" l
     WHERE l.user_id = $1 AND l.simulator = '${DEFAULT_SIMULATOR}' AND l.iracing_subsession_id = $2 AND l.session_num = $3 AND l.lap_number = ANY($4::int[]) AND l.expires_at > now()
     ORDER BY l.lap_number LIMIT 200`,
    [userId, subSessionId, sessionNum, lapNumbers]
  );
  return (await mapLimited(rows, READ_CONCURRENCY, lapCsvText)).filter((csv): csv is string => csv !== null);
}

// Every unexpired iRacing lap of these users that touched pit road (not off track) and has track positions, oldest
// first, with its CSV, for re-measuring Track Data's pit road (src/lib/virtualCircuit/pitRemeasure.ts). A lap whose
// object is gone is skipped.
export async function forEachPitLapCsv(
  userIds: number[],
  visit: (lap: { id: number; trackKey: string; csv: string }) => Promise<void> | void,
): Promise<void> {
  await ensureUserSchema();
  const rows = await query<StorageRow & { id: number; track_key: string }>(
    `SELECT l.id, l.track_key, ${STORAGE_COLUMNS} FROM racingcoach."CollectorLaps" l
     WHERE l.user_id = ANY($1::int[]) AND l.simulator = '${DEFAULT_SIMULATOR}' AND l.pit_road AND NOT l.off_track
       AND l.has_position AND l.track_key IS NOT NULL AND l.expires_at > now()
     ORDER BY l.completed_at`,
    [userIds]
  );
  for (const row of rows) {
    const csv = await lapCsvText(row);
    if (csv) await visit({ id: row.id, trackKey: row.track_key, csv });
  }
}

// Laps by id with their car and CSV, in the order asked for (ids that don't exist, or that the viewer can't see,
// see LapViewer, are left out)
export async function readCollectorLapsById(
  viewer: LapViewer,
  ids: number[]
): Promise<{ id: number; car: string; lapNumber: number; csv: string }[]> {
  await ensureUserSchema();
  const rows = await query<StorageRow & { id: number; car: string; lap_number: number }>(
    `SELECT l.id, l.car, l.lap_number, ${STORAGE_COLUMNS}
     FROM racingcoach."CollectorLaps" l JOIN racingcoach."Users" u ON u.id = l.user_id
     WHERE l.id = ANY($1::integer[]) AND ${visibleTo(2)}`,
    [ids, lapViewerParam(viewer)]
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered = [...new Set(ids)].flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const csvs = await mapLimited(ordered, READ_CONCURRENCY, lapCsvText);
  const csvById = new Map(ordered.map((row, i) => [row.id, csvs[i]]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    const csv = csvById.get(id);
    return row && csv ? [{ id, car: row.car, lapNumber: row.lap_number, csv }] : [];
  });
}

// Whose the recorded laps a debrief is of are, and what they were driven in (no CSVs), oldest first: only ones the
// viewer can see. For the Debrief Coach (debriefKnowledge.ts)
export async function debriefLapDetails(viewer: LapViewer, clientLapIds: string[]) {
  if (clientLapIds.length === 0) return [];
  await ensureUserSchema();
  return query<{
    userId: number;
    track: string;
    trackKey: string | null;
    car: string;
    carKey: string | null;
    simulator: string;
    conditions: LapConditions | null;
  }>(
    `SELECT l.user_id AS "userId", l.track, l.track_key AS "trackKey", l.car, l.car_key AS "carKey", l.simulator, l.conditions
     FROM racingcoach."CollectorLaps" l JOIN racingcoach."Users" u ON u.id = l.user_id
     WHERE ${visibleTo(1)} AND l.client_lap_id = ANY($2::uuid[])
     ORDER BY l.completed_at`,
    [lapViewerParam(viewer), clientLapIds]
  );
}

// The user's laps with these collector IDs (clientLapId), with their CSVs, in the order asked for. Laps
// that aren't the user's, don't exist or have expired are left out.
export async function readCollectorLapsByClientId(
  userId: number,
  clientLapIds: string[]
): Promise<
  {
    clientLapId: string;
    track: string;
    trackKey: string | null;
    car: string;
    // iRacing's car folder (CarPath; collectors after 1.68.0), and the simulator
    carKey: string | null;
    simulator: string;
    lapNumber: number;
    lapTimeSeconds: number;
    incidents: number;
    offTrack: boolean;
    // When the lap was completed (ISO), for telling one stint from the next
    completedAt: string;
    csv: string;
  }[]
> {
  await ensureUserSchema();
  const rows = await query<
    StorageRow & {
      client_lap_id: string;
      track: string;
      track_key: string | null;
      car: string;
      car_key: string | null;
      simulator: string;
      lap_number: number;
      lap_time_seconds: number;
      incidents: number;
      off_track: boolean;
      completed_at: Date;
    }
  >(
    `SELECT l.client_lap_id, l.track, l.track_key, l.car, l.car_key, l.simulator, l.lap_number, l.lap_time_seconds, l.incidents, l.off_track,
            l.completed_at, ${STORAGE_COLUMNS}
     FROM racingcoach."CollectorLaps" l
     WHERE l.user_id = $1 AND l.client_lap_id = ANY($2::uuid[]) AND l.expires_at > now()`,
    [userId, clientLapIds]
  );
  const csvs = await mapLimited(rows, READ_CONCURRENCY, lapCsvText);
  const csvByRow = new Map(rows.map((row, i) => [row, csvs[i]]));
  return clientLapIds.flatMap((id) => {
    const row = rows.find((r) => r.client_lap_id.toLowerCase() === id.toLowerCase());
    const csv = row ? csvByRow.get(row) : null;
    if (!row || !csv) return [];
    return [
      {
        clientLapId: row.client_lap_id,
        track: row.track,
        trackKey: row.track_key,
        car: row.car,
        carKey: row.car_key,
        simulator: row.simulator ?? 'iracing',
        lapNumber: row.lap_number,
        lapTimeSeconds: Number(row.lap_time_seconds),
        incidents: row.incidents,
        offTrack: row.off_track,
        completedAt: row.completed_at.toISOString(),
        csv,
      },
    ];
  });
}

// One unexpired lap's details for the Driver Rating's session finder (src/lib/driverRating/evidence.ts), no CSV
export type RatingLapRow = {
  id: number;
  track: string;
  trackKey: string | null;
  simulator: string;
  car: string;
  subsessionId: number;
  sessionNum: number;
  sessionType: string;
  lapNumber: number;
  lapTimeSeconds: number;
  samples: number;
  missingSamples: number;
  incidents: number;
  pitRoad: boolean;
  offTrack: boolean;
  pitOut: boolean;
  flags: string[];
  setupFixed: boolean | null;
  hasPosition: boolean;
  conditions: LapConditions | null;
  completedAt: Date;
  uploadedAt: Date;
  expiresAt: Date;
};

// The user's unexpired laps completed at or after `since` (all of them without), oldest first. Uses the
// (user_id, recorded_at) index: recorded_at is never later than completed_at by more than the upload's delay
export async function readRatingLaps(userId: number, since: Date | null): Promise<RatingLapRow[]> {
  await ensureUserSchema();
  const rows = await query<{
    id: number;
    track: string;
    track_key: string | null;
    simulator: string;
    car: string;
    iracing_subsession_id: string;
    session_num: number;
    session_type: string;
    lap_number: number;
    lap_time_seconds: number;
    sample_count: number;
    missing_samples: number;
    incidents: number;
    pit_road: boolean;
    off_track: boolean;
    pit_out: boolean;
    flags: string[] | null;
    setup_fixed: boolean | null;
    has_position: boolean;
    conditions: LapConditions | null;
    completed_at: Date;
    uploaded_at: Date;
    expires_at: Date;
  }>(
    `SELECT l.id, l.track, l.track_key, l.simulator, l.car, l.iracing_subsession_id, l.session_num, l.session_type,
            l.lap_number, l.lap_time_seconds, l.sample_count, l.missing_samples, l.incidents, l.pit_road, l.off_track,
            l.pit_out, l.flags, l.setup_fixed, l.has_position, l.conditions, l.completed_at, l.uploaded_at, l.expires_at
     FROM racingcoach."CollectorLaps" l
     WHERE l.user_id = $1 AND l.expires_at > now() AND ($2::timestamptz IS NULL OR l.completed_at >= $2)
     ORDER BY l.completed_at, l.id`,
    [userId, since]
  );
  return rows.map((row) => ({
    id: row.id,
    track: row.track,
    trackKey: row.track_key,
    simulator: row.simulator ?? DEFAULT_SIMULATOR,
    car: row.car,
    subsessionId: Number(row.iracing_subsession_id),
    sessionNum: row.session_num,
    sessionType: row.session_type,
    lapNumber: row.lap_number,
    lapTimeSeconds: Number(row.lap_time_seconds),
    samples: row.sample_count,
    missingSamples: row.missing_samples,
    incidents: row.incidents,
    pitRoad: row.pit_road,
    offTrack: row.off_track,
    pitOut: row.pit_out,
    flags: row.flags ?? [],
    setupFixed: row.setup_fixed,
    hasPosition: row.has_position,
    conditions: row.conditions,
    completedAt: row.completed_at,
    uploadedAt: row.uploaded_at,
    expiresAt: row.expires_at,
  }));
}

// The CSVs of the user's unexpired laps with these ids (as analysis reads them), by id; a lap whose object is gone
// is left out
export async function readRatingLapCsvs(userId: number, ids: number[]): Promise<Map<number, string>> {
  await ensureUserSchema();
  if (ids.length === 0) return new Map();
  const rows = await query<StorageRow & { id: number }>(
    `SELECT l.id, ${STORAGE_COLUMNS} FROM racingcoach."CollectorLaps" l
     WHERE l.user_id = $1 AND l.id = ANY($2::integer[]) AND l.expires_at > now()`,
    [userId, ids]
  );
  const csvs = await mapLimited(rows, READ_CONCURRENCY, lapCsvText);
  const byId = new Map<number, string>();
  rows.forEach((row, i) => {
    if (csvs[i]) byId.set(row.id, csvs[i]!);
  });
  return byId;
}

// A driver whose laps a Coach or Admin can open in Debrief Coach
export type LapOwner = { userId: number; userName: string; lapCount: number };

// Every account with recorded laps that the viewer can see (see LapViewer), by name
export async function listLapOwners(viewer: LapViewer): Promise<LapOwner[]> {
  await ensureUserSchema();
  const rows = await query<{ id: number; user_name: string; lap_count: string }>(
    `SELECT u.id, u.user_name, count(*) AS lap_count
     FROM racingcoach."CollectorLaps" l JOIN racingcoach."Users" u ON u.id = l.user_id
     WHERE ${visibleTo(1)}
     GROUP BY u.id, u.user_name ORDER BY lower(u.user_name), u.id`,
    [lapViewerParam(viewer)]
  );
  return rows.map((row) => ({ userId: Number(row.id), userName: row.user_name, lapCount: Number(row.lap_count) }));
}

// Saves a lap for the user. Uploading the same clientLapId again (a retry) keeps the first copy and
// reports it as a duplicate, unless the new CSV has track positions and the stored one doesn't: the
// collector uploads each lap again once it has added them from the .ibt file, and that copy replaces it.
// Either way the first copy's completion time and expiry stay. Throws LapExpiredError for a lap past its retention
// period at the user's level, or one the cleanup job already deleted.
//
// Unless TELEMETRY_STORAGE_MODE=postgres, the CSV goes to the telemetry store first and the row is written after, so a row
// never points at an object that isn't there. Before the object is written a 'pending' cleanup entry names it, and
// the transaction that writes the row removes it: an upload that fails or dies half way leaves an entry the cleanup
// worker deletes the object for, never an orphan nobody knows about. When the store can't take it, the lap is stored
// inline instead (the backfill moves it later), so the collector's uploads keep working through a store outage.
export async function saveCollectorLap(
  userId: number,
  lap: CollectorLap,
  csvGzip: Buffer,
  csvBytes: number,
  hasPosition: boolean
): Promise<{ id: number; duplicate: boolean; replaced: boolean }> {
  await ensureUserSchema();
  const simulator = lap.simulator ?? DEFAULT_SIMULATOR;
  // The site's track: iRacing's key is one already, and another simulator's only through an explicit mapping
  // A mapped track or car also gives the lap the site's names, so it lists, groups and compares with iRacing's laps
  const site = await resolveSimulatorTrack(simulator, lap.trackKey ?? null, lap.track);
  const siteTrackKey = site.trackKey;
  const nativeTrackKey = simulator === DEFAULT_SIMULATOR ? null : (lap.trackKey ?? null);
  const siteCar = await resolveSimulatorCar(simulator, lap.carKey ?? null, lap.car);
  // The retention clock starts when the lap was completed, never later than now (lapCompletedAt)
  const completedAt = lapCompletedAt(new Date(lap.recordedAt), new Date());
  const [check] = await query<{ expired: boolean; deleted: boolean }>(
    `SELECT racingcoach.lap_expires_at($3, racingcoach.lap_retention_class(u.membership_level, u.role)) <= now() AS expired,
            EXISTS (SELECT 1 FROM racingcoach."ExpiredLaps" e WHERE e.user_id = u.id AND e.client_lap_id = $2) AS deleted
     FROM racingcoach."Users" u WHERE u.id = $1`,
    [userId, lap.clientLapId, completedAt]
  );
  if (!check || check.expired || check.deleted) throw new LapExpiredError();

  // A retry of a lap already stored, which this copy wouldn't replace, is answered before anything is uploaded
  const existing = await existingLap(userId, lap.clientLapId);
  if (existing && !existing.live) throw new LapExpiredError();
  if (existing && (!hasPosition || existing.hasPosition)) {
    // The tire readings can come with a later copy: the run ended while the first was on its way
    if (lap.tires) await saveTireReading(userId, lap.clientLapId, lap.tires);
    return { id: existing.id, duplicate: true, replaced: false };
  }

  const sha256 = sha256Hex(csvGzip);
  const object = await storeLapObject(userId, lap, simulator, csvGzip, csvBytes, sha256);
  const storage = storageValues(object, csvGzip, sha256);

  if (!existing) {
    try {
      const id = await transaction(async (client) => {
        const { rows } = await client.query<{ id: number }>(
          `INSERT INTO racingcoach."CollectorLaps" (
             user_id, client_lap_id, track, car, driver, iracing_session_id, iracing_subsession_id, session_num,
             session_type, lap_number, lap_time_seconds, sample_count, missing_samples, incidents, pit_road,
             off_track, recorded_at, csv_bytes, csv_gzip, has_position, track_key, conditions, completed_at, expires_at,
             simulator, native_track_key, payload_version, adapter_version, car_key,
             storage_provider, storage_status, storage_bucket, storage_key, stored_bytes, checksum_sha256, content_type,
             compression, stored_at, verified_at, pit_out, flags, sector_times, setup_name, setup_fixed, tire_reading)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23,
                  racingcoach.lap_expires_at($23, racingcoach.lap_retention_class(membership_level, role)), $24, $25, $26, $27, $28,
                  $29, $30, $31, $32, $33, $34, $35, $36, $37, NULL, $38, $39, $40, $41, $42, $43
           FROM racingcoach."Users" WHERE id = $1
           RETURNING id`,
          [
            userId,
            lap.clientLapId,
            site.trackName ?? lap.track,
            siteCar ?? lap.car,
            lap.driver,
            lap.sessionId,
            lap.subSessionId,
            lap.sessionNum,
            lap.sessionType,
            lap.lapNumber,
            lap.lapTimeSeconds,
            lap.samples,
            lap.missingSamples,
            lap.incidents,
            lap.pitRoad,
            lap.offTrack,
            lap.recordedAt,
            csvBytes,
            storage.csvGzip,
            hasPosition,
            siteTrackKey,
            // pg would send a plain object as JSON anyway; stringified so null stays SQL NULL
            lap.conditions ? JSON.stringify(toLapConditions(lap.conditions)) : null,
            completedAt,
            simulator,
            nativeTrackKey,
            lap.payloadVersion ?? 1,
            lap.adapterVersion ?? null,
            lap.carKey ?? null,
            ...storage.params,
            lap.pitOut ?? false,
            lap.flags && lap.flags.length > 0 ? lap.flags : null,
            lap.sectorTimes && lap.sectorTimes.some((time) => time !== null) ? lap.sectorTimes : null,
            lap.setupName ?? null,
            lap.setupFixed ?? null,
            lap.tires ? JSON.stringify(lap.tires) : null,
          ]
        );
        if (!rows[0]) throw new Error(`No user ${userId} to save a lap for`);
        await clearPendingEntry(client, object);
        return rows[0].id;
      });
      // "Tracks" holds iRacing's lengths, locations, bounds and outlines. Another simulator's are its own, even for a
      // track mapped to one of the site's, as its layout and coordinates needn't match
      // Shared by everyone, so only a Coach's or Admin's lap changes what's there (src/lib/trackDataTrust.ts)
      if (simulator === DEFAULT_SIMULATOR) {
        const trusted = await teachesTrackData(userId);
        await saveTrackLength(lap.trackKey ?? null, lap.trackLengthFeet ?? null, {
          trusted,
          csvLengthFeet: () => lapCsvTrackLengthFeet(gunzipCsv(csvGzip).toString('utf8')),
        });
        await saveTrackLocation(lap.trackKey ?? null, lap.trackLatitude ?? null, lap.trackLongitude ?? null, trusted);
      }
      if (simulator === DEFAULT_SIMULATOR && hasPosition) await saveTrackShapeFromLap(lap.trackKey ?? null, csvGzip, !lap.pitRoad && !lap.offTrack);
      if (simulator === DEFAULT_SIMULATOR) {
        await learnMeasuredPit({
          trackKey: lap.trackKey ?? null,
          csv: gunzipCsv(csvGzip).toString('utf8'),
          pitRoad: lap.pitRoad,
          offTrack: lap.offTrack,
          pitLaneEntryPct: lap.pitLaneEntryPct,
          pitLaneExitPct: lap.pitLaneExitPct,
        });
      }
      return { id, duplicate: false, replaced: false };
    } catch (error) {
      // Another upload of the same lap got there first; carry on as a retry would
      if (!isUniqueViolation(error)) throw error;
    }
  }

  if (hasPosition) {
    // The samples and lap details are the same as the first upload's; only the CSV gains columns. Moving the row to a
    // new object (or inline) queues its old object for deletion (the collector_laps_object_replaced trigger).
    const replaced = await transaction(async (client) => {
      const { rows } = await client.query<{ id: number }>(
        `UPDATE racingcoach."CollectorLaps"
         SET csv_gzip = $3, csv_bytes = $4, has_position = true, uploaded_at = now(),
             storage_provider = $5, storage_status = $6, storage_bucket = $7, storage_key = $8, stored_bytes = $9,
             checksum_sha256 = $10, content_type = $11, compression = $12, stored_at = $13, verified_at = NULL
         WHERE user_id = $1 AND client_lap_id = $2 AND NOT has_position AND expires_at > now()
         RETURNING id`,
        [userId, lap.clientLapId, storage.csvGzip, csvBytes, ...storage.params]
      );
      if (rows[0]) {
        await clearPendingEntry(client, object);
        // A position upgrade retains the original ID, so the new-lap scan cannot discover it.
        await client.query(
          `INSERT INTO racingcoach."DriverRatingQueue" (user_id, touched_at)
           SELECT $1, now() WHERE EXISTS (SELECT 1 FROM racingcoach."SiteSettings"
             WHERE key='driver_rating' AND value::jsonb->>'mode' IN ('admins','everyone'))
           ON CONFLICT (user_id) DO UPDATE SET touched_at=now()`,
          [userId]
        );
      }
      return rows[0] ?? null;
    });
    if (replaced) {
      if (simulator === DEFAULT_SIMULATOR) await saveTrackShapeFromLap(lap.trackKey ?? null, csvGzip, !lap.pitRoad && !lap.offTrack);
      if (simulator === DEFAULT_SIMULATOR) {
        await learnMeasuredPit({
          trackKey: lap.trackKey ?? null,
          csv: gunzipCsv(csvGzip).toString('utf8'),
          pitRoad: lap.pitRoad,
          offTrack: lap.offTrack,
          pitLaneEntryPct: lap.pitLaneEntryPct,
          pitLaneExitPct: lap.pitLaneExitPct,
        });
      }
      return { id: replaced.id, duplicate: true, replaced: true };
    }
  }
  const stored = await existingLap(userId, lap.clientLapId);
  // Expired since its first upload (e.g. the level went down) and not deleted yet
  if (!stored?.live) throw new LapExpiredError();
  if (lap.tires) await saveTireReading(userId, lap.clientLapId, lap.tires);
  return { id: stored.id, duplicate: true, replaced: false };
}

// Saves the tires as the car stopped in its pit stall after one of the user's laps (POST /api/collector/laps/tires, or a
// lap uploaded again with them). The first reading stays: one stop ends one run. False when the user has no such lap
// that's still kept
export async function saveTireReading(userId: number, clientLapId: string, tires: TireReading): Promise<boolean> {
  await ensureUserSchema();
  const rows = await query<{ id: number }>(
    `UPDATE racingcoach."CollectorLaps" SET tire_reading = COALESCE(tire_reading, $3::jsonb)
     WHERE user_id = $1 AND client_lap_id = $2 AND expires_at > now()
     RETURNING id`,
    [userId, clientLapId, JSON.stringify(tires)]
  );
  return rows.length > 0;
}

async function existingLap(userId: number, clientLapId: string) {
  const [row] = await query<{ id: number; live: boolean; has_position: boolean }>(
    'SELECT id, expires_at > now() AS live, has_position FROM racingcoach."CollectorLaps" WHERE user_id = $1 AND client_lap_id = $2',
    [userId, clientLapId]
  );
  return row ? { id: row.id, live: row.live, hasPosition: row.has_position } : null;
}

let warnedUnconfigured = false;

// Writes the lap's object when new laps go to the telemetry store; null means store it inline
async function storeLapObject(
  userId: number,
  lap: CollectorLap,
  simulator: string,
  csvGzip: Buffer,
  csvBytes: number,
  sha256: string
): Promise<StoredLapObject | null> {
  if (telemetryStorageMode() !== 'r2') return null;
  const store = telemetryStore();
  if (!store) {
    if (!warnedUnconfigured) {
      warnedUnconfigured = true;
      console.error('TELEMETRY_S3_* is not set: storing laps in Postgres');
    }
    return null;
  }
  const key = lapObjectKey({ simulator, userId, clientLapId: lap.clientLapId, sha256 });
  await query(
    `INSERT INTO racingcoach."TelemetryObjectCleanup" (storage_provider, storage_bucket, storage_key, user_id, reason, not_before)
     VALUES ($1, $2, $3, $4, 'pending', now() + ${PENDING_GRACE_SQL})
     ON CONFLICT (storage_bucket, storage_key) DO UPDATE
       SET reason = 'pending', not_before = GREATEST(racingcoach."TelemetryObjectCleanup".not_before, EXCLUDED.not_before)`,
    [store.provider, store.bucket, key, userId]
  );
  try {
    return await putLapObject(key, csvGzip, { sha256, csvBytes, userId, clientLapId: lap.clientLapId, simulator });
  } catch (error) {
    // Structured, and never the lap's contents
    console.error(
      JSON.stringify({
        event: 'telemetry_put_failed',
        userId,
        clientLapId: lap.clientLapId,
        bucket: store.bucket,
        key,
        bytes: csvGzip.length,
        error: error instanceof Error ? error.message : String(error),
        fallback: 'postgres',
      })
    );
    return null;
  }
}

// The storage columns' values, in the order the INSERT and replace UPDATE take them ($29-$37 / $5-$13), and csv_gzip.
// Inline rows clear any key: a row backfilled while still read inline gets a new CSV here, so its copy would be stale,
// and clearing the key queues that copy for deletion.
function storageValues(object: StoredLapObject | null, csvGzip: Buffer, sha256: string) {
  return {
    csvGzip: object ? null : csvGzip,
    params: [
      object ? STORAGE_PROVIDERS.r2 : STORAGE_PROVIDERS.postgres,
      object ? STORAGE_STATUS.stored : STORAGE_STATUS.inline,
      object?.bucket ?? null,
      object?.key ?? null,
      csvGzip.length,
      sha256,
      LAP_CONTENT_TYPE,
      LAP_COMPRESSION,
      object ? new Date() : null,
    ],
  };
}

// The upload's pending cleanup entry goes in the same transaction as the row that now references its object
async function clearPendingEntry(client: { query: (sql: string, params: unknown[]) => Promise<unknown> }, object: StoredLapObject | null) {
  if (!object) return;
  await client.query(
    `DELETE FROM racingcoach."TelemetryObjectCleanup" WHERE storage_bucket = $1 AND storage_key = $2 AND reason = 'pending'`,
    [object.bucket, object.key]
  );
}

// Gives the lap's track its bounds (trackLocations.ts) from the lap's Lat/Lon, when it has none yet, and its outline
// for Live Racing (trackOutlines.ts) when it has none: from the lap itself when it's clean (no pit road, no
// off-track), else from the track's recent laps together (outlineFromRecentLaps). A failure
// is only logged: the lap is saved either way.
// Whether this account's laps may change Track Data that's already there: Coaches and Admins only
async function teachesTrackData(userId: number): Promise<boolean> {
  const [row] = await query<{ role: string }>('SELECT role FROM racingcoach."Users" WHERE id = $1', [userId]);
  return row?.role === ROLES.coach || row?.role === ROLES.admin;
}

// A track's first bounds and outline, kept for good, so they must fit the track: about as long round as its length,
// and no wider than a lap of it, near its location (src/lib/trackDataTrust.ts). Until the track has a length, none.
async function saveTrackShapeFromLap(trackKey: string | null, csvGzip: Buffer, clean: boolean): Promise<void> {
  try {
    if (!trackKey) return;
    const needsBounds = await trackNeedsBounds(trackKey);
    const needsOutline = await trackNeedsOutline(trackKey);
    // An outline saved before altitudes were kept gets them from the next lap with them (the Live Racing 3D map's hills)
    const needsAltitudes = !needsOutline && (await trackNeedsAltitudes(trackKey));
    if (!needsBounds && !needsOutline && !needsAltitudes) return;
    const { length, location } = await trackLengthAndLocation(trackKey);
    const csv = gunzipCsv(csvGzip).toString('utf8');
    if (needsBounds) {
      const bounds = lapCsvBounds(csv);
      if (bounds && boundsPlausible(bounds, length, location)) await saveTrackBounds(trackKey, bounds);
    }
    if (needsOutline) {
      // A clean lap's own outline; otherwise the median of the track's recent laps (medianOutline), as at tracks
      // like Suzuka nearly every lap puts a wheel off somewhere and none would ever be clean
      const outline = clean ? lapCsvOutline(csv) : await outlineFromRecentLaps(trackKey);
      if (outline && outlinePlausible(outline.points, length, location)) {
        await saveTrackOutline(trackKey, outline);
        console.log(`Saved the Live Racing outline of ${trackKey}${clean ? '' : ' from several laps'}`);
      } else {
        // Otherwise silent: the map just never appears (warn, so the error monitor doesn't email it)
        const reason = !outline
          ? clean
            ? 'the lap has too few track positions'
            : `fewer than ${MIN_MEDIAN_LAPS} laps with track positions`
          : !length
            ? 'the track has no length yet'
            : `its length round, ${Math.round(outlineLengthFeet(outline.points))} ft, or its place doesn't fit the track's ${Math.round(length)} ft`;
        console.warn(`Track outline not saved for ${trackKey}: ${reason}`);
      }
    }
    if (needsAltitudes) {
      const outline = clean ? lapCsvOutline(csv) : await outlineFromRecentLaps(trackKey);
      if (outline?.alts && altitudesPlausible(outline.alts, length)) {
        await saveOutlineAltitudes(trackKey, outline.alts);
        console.log(`Saved the Live Racing outline's altitudes of ${trackKey}${clean ? '' : ' from several laps'}`);
      }
    }
  } catch (error) {
    console.error('Save track shape error:', error);
  }
}

// The track's length and iRacing location, which a lap's bounds and outline must fit (trackDataTrust.ts)
async function trackLengthAndLocation(trackKey: string): Promise<{ length: number | null; location: [number, number] | null }> {
  const [track] = await query<{ length: number | null; lat: number | null; lon: number | null }>(
    `SELECT track_length_feet AS length, track_latitude AS lat, track_longitude AS lon
     FROM racingcoach."Tracks" WHERE lower(track_key) = lower($1) LIMIT 1`,
    [trackKey]
  );
  return {
    length: track?.length != null ? Number(track.length) : null,
    location: track?.lat != null && track?.lon != null ? [Number(track.lat), Number(track.lon)] : null,
  };
}

// The median outline (medianOutline) of the track's latest laps with track positions, off pit road, of anyone's,
// and of the lines kept from its expired laps (keepExpiringTrackLines); null with too few. Each lap's outline is its
// own (lapCsvOutline); laps without enough positions are left out, and so are laps whose line was kept, which count
// through their kept line.
const MEDIAN_LAPS = 7;
async function outlineFromRecentLaps(trackKey: string): Promise<TrackOutline | null> {
  const rows = await query<StorageRow>(
    `SELECT ${STORAGE_COLUMNS} FROM racingcoach."CollectorLaps" l
     WHERE lower(l.track_key) = lower($1) AND l.has_position AND NOT l.pit_road AND l.expires_at > now()
       AND l.simulator = '${DEFAULT_SIMULATOR}' AND NOT l.track_line_kept
     ORDER BY l.recorded_at DESC LIMIT ${MEDIAN_LAPS}`,
    [trackKey]
  );
  const outlines: TrackOutline[] = [];
  for (const row of rows) {
    const gzip = await lapGzip(row);
    const outline = gzip ? lapCsvOutline(gunzipCsv(gzip).toString('utf8')) : null;
    if (outline) outlines.push(outline);
  }
  for (const line of await keptTrackLines(trackKey)) {
    if (outlines.length >= MEDIAN_LAPS) break;
    outlines.push(line.outline);
  }
  return medianOutline(outlines);
}

// ---------------------------------------------------------------------------------------------------------------
// Driving lines kept past lap retention (racingcoach."TrackLines", schema in lapRetentionDb.ts). A track learns its
// bounds, outline and altitudes from uploaded laps with track positions, but a track whose laps never gave them (too
// few clean laps for one, or laps from before the track had a length) would lose its only source when those laps
// expire. So, hourly, before an iRacing lap with track positions expires at a track still missing any of them, its
// driving line is kept: the outline of the lap (500 points) and the extent of its positions, with no user, lap or
// time of driving, like the track outlines themselves (the Privacy Policy: track maps and outlines derived from laps
// don't identify the driver and are kept). The track then learns from those kept lines as it would from its laps.
// ---------------------------------------------------------------------------------------------------------------

// How long before its expiry a lap's line is kept: a day, so a server down for hours still keeps it
const KEEP_LINES_BEFORE = "interval '1 day'";
// Laps looked at per hourly run (each one's CSV is read)
const KEEP_LINES_PER_RUN = 100;
// Lines kept per track, newest first: as many as the median takes
export const KEPT_LINES_PER_TRACK = MEDIAN_LAPS;

// A track still missing its bounds, outline or the outline's altitudes (t is racingcoach."Tracks")
const TRACK_NEEDS_SHAPE_SQL = `(t.track_south IS NULL OR t.track_outline IS NULL
  OR (t.track_outline->>'kind' = 'latlon' AND NOT (t.track_outline ? 'alts')))`;

type KeptLine = { clean: boolean; outline: TrackOutline; bounds: TrackBounds | null };

// The lines kept from the track's expired laps, newest first
async function keptTrackLines(trackKey: string): Promise<KeptLine[]> {
  return query<KeptLine>(
    `SELECT clean, outline, bounds FROM racingcoach."TrackLines" WHERE lower(track_key) = lower($1)
     ORDER BY kept_at DESC, id DESC LIMIT ${KEPT_LINES_PER_TRACK}`,
    [trackKey]
  );
}

// Keeps the driving lines of iRacing laps with track positions (off pit road) that expire within KEEP_LINES_BEFORE,
// at tracks still missing their bounds, outline or altitudes, then teaches those tracks from them. Each lap is looked
// at once (track_line_kept); a lap whose object can't be read now is tried again next hour. Answers how many lines
// were kept. Run hourly by the lap retention schedule (lapRetention.ts), dry run or not.
export async function keepExpiringTrackLines(): Promise<number> {
  await ensureUserSchema();
  const laps = await query<StorageRow & { track_key: string }>(
    `SELECT ${STORAGE_COLUMNS}, l.track_key FROM racingcoach."CollectorLaps" l
     WHERE l.has_position AND NOT l.pit_road AND NOT l.track_line_kept AND l.simulator = '${DEFAULT_SIMULATOR}'
       AND l.expires_at > now() AND l.expires_at <= now() + ${KEEP_LINES_BEFORE}
       AND EXISTS (SELECT 1 FROM racingcoach."Tracks" t WHERE lower(t.track_key) = lower(l.track_key) AND ${TRACK_NEEDS_SHAPE_SQL})
     ORDER BY l.expires_at LIMIT ${KEEP_LINES_PER_RUN}`
  );
  let kept = 0;
  const tracks = new Map<string, string>();
  for (const lap of laps) {
    try {
      const gzip = await lapGzip(lap);
      if (!gzip) continue;
      const csv = gunzipCsv(gzip).toString('utf8');
      const outline = lapCsvOutline(csv);
      await transaction(async (client) => {
        if (outline?.kind === 'latlon') {
          await client.query(
            `INSERT INTO racingcoach."TrackLines" (track_key, clean, outline, bounds) VALUES ($1, $2, $3, $4)`,
            [lap.track_key, lap.storage_clean, JSON.stringify(outline), JSON.stringify(lapCsvBounds(csv))]
          );
        }
        await client.query(`UPDATE racingcoach."CollectorLaps" SET track_line_kept = true WHERE id = $1`, [lap.storage_row_id]);
      });
      if (outline?.kind === 'latlon') {
        kept++;
        tracks.set(lap.track_key.toLowerCase(), lap.track_key);
      }
    } catch (error) {
      console.error('Keep track line error:', error instanceof Error ? error.message : error);
    }
  }
  for (const trackKey of tracks.values()) {
    await query(
      `DELETE FROM racingcoach."TrackLines" WHERE lower(track_key) = lower($1) AND id NOT IN (
         SELECT id FROM racingcoach."TrackLines" WHERE lower(track_key) = lower($1)
         ORDER BY kept_at DESC, id DESC LIMIT ${KEPT_LINES_PER_TRACK})`,
      [trackKey]
    );
    await saveTrackShapeFromKeptLines(trackKey);
  }
  return kept;
}

// The Track Data track a lap file's track name (an Expert Lap's, from its Garage 61 / RacingCoach file name) names,
// by its track key: the track of that name, ignoring case, punctuation and plurals (sameTrackName), else, for a name
// with a layout in parentheses Track Data doesn't have (e.g. "Barber Motorsports Park (Full Course)"), the track of
// that name without a layout of its own (config_name Default or none). Several matches: those with focus areas;
// still more than one, none, as the file can't say which.
async function trackKeyForFileTrack(fileTrack: string): Promise<string | null> {
  const tracks = await query<{ track_name: string; config_name: string | null; track_key: string; areas: boolean }>(
    `SELECT t.track_name, t.config_name, t.track_key,
            EXISTS (SELECT 1 FROM racingcoach."TrackFocusAreas" f WHERE f.track_id = t.id) AS areas
     FROM racingcoach."Tracks" t WHERE t.track_key IS NOT NULL`
  );
  const pick = (matches: typeof tracks) => {
    const withAreas = matches.filter((track) => track.areas);
    const choice = withAreas.length > 0 ? withAreas : matches;
    return choice.length === 1 ? choice[0].track_key : null;
  };
  const named = tracks.filter((track) => sameTrackName(track.track_name, fileTrack));
  if (named.length > 0) return pick(named);
  const base = fileTrack.replace(/\s*\([^)]*\)\s*$/, '');
  if (base === fileTrack) return null;
  return pick(
    tracks.filter(
      (track) => sameTrackName(track.track_name, base) && (!track.config_name || track.config_name.toLowerCase() === 'default')
    )
  );
}

// Teaches the track an Expert Lap names whatever of its bounds, outline and altitudes it's still missing, from the
// lap's track positions (a Garage 61 export has Lat/Lon but no altitudes), like a collector lap: only what's missing,
// and only when it fits the track's length and location. Expert Laps are chosen laps, so it's taken as clean. Answers
// the track key it found, or null when its name matches no one track. A failure is only logged.
export async function learnTrackShapeFromExpertLap(fileTrack: string, csv: string): Promise<string | null> {
  try {
    await ensureUserSchema();
    const trackKey = await trackKeyForFileTrack(fileTrack);
    if (!trackKey) {
      console.warn(`Expert Lap teaches no track: no one Track Data track is named ${fileTrack}`);
      return null;
    }
    await saveTrackShapeFromLap(trackKey, gzipSync(csv), true);
    return trackKey;
  } catch (error) {
    console.error('Learn track shape from Expert Lap error:', error);
    return null;
  }
}

// Teaches a track still missing its bounds, outline or altitudes from the lines kept from its expired laps: the
// newest kept bounds that fit the track, a clean line's outline (else the median of the kept lines and the track's
// laps), and altitudes the same way. Like a lap, only fills in what's missing. A failure is only logged.
async function saveTrackShapeFromKeptLines(trackKey: string): Promise<void> {
  try {
    const needsBounds = await trackNeedsBounds(trackKey);
    const needsOutline = await trackNeedsOutline(trackKey);
    const needsAltitudes = !needsOutline && (await trackNeedsAltitudes(trackKey));
    if (!needsBounds && !needsOutline && !needsAltitudes) return;
    const lines = await keptTrackLines(trackKey);
    if (lines.length === 0) return;
    const { length, location } = await trackLengthAndLocation(trackKey);
    if (needsBounds) {
      const bounds = lines.find((line) => line.bounds && boundsPlausible(line.bounds, length, location))?.bounds;
      if (bounds) await saveTrackBounds(trackKey, bounds);
    }
    if (needsOutline) {
      const clean = lines.find((line) => line.clean && outlinePlausible(line.outline.points, length, location))?.outline;
      const outline = clean ?? (await outlineFromRecentLaps(trackKey));
      if (outline && outlinePlausible(outline.points, length, location)) {
        await saveTrackOutline(trackKey, outline);
        console.log(`Saved the Live Racing outline of ${trackKey} from kept driving lines`);
      }
    }
    if (needsAltitudes) {
      const clean = lines.find((line) => line.clean && line.outline.alts)?.outline;
      const outline = clean ?? (await outlineFromRecentLaps(trackKey));
      if (outline?.alts && altitudesPlausible(outline.alts, length)) {
        await saveOutlineAltitudes(trackKey, outline.alts);
        console.log(`Saved the Live Racing outline's altitudes of ${trackKey} from kept driving lines`);
      }
    }
  } catch (error) {
    console.error('Save track shape from kept lines error:', error);
  }
}

// Gives tracks without bounds or an outline theirs from laps already stored with track positions: the latest lap of
// each, preferring ones without pit road or off-track (a clean lap gives the outline itself; an off-track one, the
// median of the track's recent laps). Runs once per server start (Track
// Data's /api/tracks and Live Racing wait for it), so tracks driven before bounds and outlines were kept get them;
// after that each new lap with positions does.
let backfill: Promise<void> | null = null;
export function backfillTrackBounds(): Promise<void> {
  backfill ??= (async () => {
    try {
      await ensureUserSchema();
      await closeStoredTrackOutlines();
      // Ids first, so the sort doesn't carry every lap's CSV
      const laps = await query<{ id: number; track_key: string; clean: boolean }>(
        `SELECT DISTINCT ON (lower(l.track_key)) l.id, l.track_key, NOT (l.pit_road OR l.off_track) AS clean
         FROM racingcoach."CollectorLaps" l
         JOIN racingcoach."Tracks" t ON lower(t.track_key) = lower(l.track_key)
         WHERE l.has_position AND l.expires_at > now() AND l.simulator = '${DEFAULT_SIMULATOR}'
           AND (t.track_south IS NULL OR (NOT l.pit_road AND (t.track_outline IS NULL
             OR (t.track_outline->>'kind' = 'latlon' AND NOT (t.track_outline ? 'alts')))))
         ORDER BY lower(l.track_key), (l.pit_road OR l.off_track), l.recorded_at DESC`
      );
      for (const lap of laps) {
        const [row] = await query<StorageRow>(
          `SELECT ${STORAGE_COLUMNS} FROM racingcoach."CollectorLaps" l WHERE l.id = $1 AND l.expires_at > now()`,
          [lap.id]
        );
        const gzip = row ? await lapGzip(row) : null;
        if (gzip) await saveTrackShapeFromLap(lap.track_key, gzip, lap.clean);
      }
      // Tracks whose laps have expired, from the driving lines kept from them
      const keptTracks = await query<{ track_key: string }>(
        `SELECT DISTINCT ON (lower(k.track_key)) k.track_key FROM racingcoach."TrackLines" k
         WHERE EXISTS (SELECT 1 FROM racingcoach."Tracks" t WHERE lower(t.track_key) = lower(k.track_key) AND ${TRACK_NEEDS_SHAPE_SQL})
         ORDER BY lower(k.track_key)`
      );
      for (const { track_key } of keptTracks) await saveTrackShapeFromKeptLines(track_key);
    } catch (error) {
      console.error('Backfill track shapes error:', error);
    }
  })();
  return backfill;
}
