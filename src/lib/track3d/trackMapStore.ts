import { z } from 'zod';
import { query } from '@/lib/db';
import { closedTrackOutline } from '@/lib/fixTrackLine';
import { SIMULATORS } from '@/lib/simulators';
import { ensureUserSchema } from '@/lib/users';
import {
  centroid,
  MAX_POINTS_STORED,
  residuals,
  trackMapStatus,
  transformInBounds,
  verifyProblems,
  type CalibrationPoint,
  type LatLon,
  type MapTransform,
  type TrackMapStatus,
  type VerifyProblem,
} from './calibration';

// The Track Map Manager's store (docs/track-3d-analysis.md): racingcoach."TrackMapConfigurations" (trackMapSchema.ts),
// one row per Track Data track and simulator. Every figure is worked out here from the saved control points, never
// taken from the browser: the RMS and largest error, whether it can be verified. A change to the calibration bumps
// calibration_version and takes away its verification (and so its being enabled): what was verified is never what's
// shown after it changed.

// The simulators a track map can be configured for: those whose laps the site takes
export const TRACK_MAP_SIMULATORS = SIMULATORS.filter((s) => s.status === 'supported').map((s) => s.id);

export type ImageryProvider = 'esri' | 'none';
export type TerrainProvider = 'cesiumWorldTerrain' | 'none';
export type DefaultCamera = { heading: number; pitch: number; rangeM: number };

export type TrackMapConfig = {
  id: number;
  trackId: number;
  simulator: string;
  center: { lat: number; lon: number } | null;
  originAltitude: number;
  transform: MapTransform;
  allowScale: boolean;
  coordinateSource: 'wgs84' | 'simulatorWorldAlignment';
  points: CalibrationPoint[];
  camera: DefaultCamera | null;
  imagery: ImageryProvider;
  terrain: TerrainProvider;
  rmsM: number | null;
  maxM: number | null;
  calibrationVersion: number;
  revision: number;
  isVerified: boolean;
  isEnabled: boolean;
  disabledAt: string | null;
  updatedAt: string;
  updatedBy: string | null;
  verifiedAt: string | null;
  verifiedBy: string | null;
};

export type TrackMapListItem = {
  trackId: number;
  trackKey: string;
  name: string;
  category: string | null;
  hasOutline: boolean;
  statuses: Record<string, TrackMapStatus>;
};

const latLon = z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]);

export const calibrationInputSchema = z.object({
  transform: z.object({
    originLat: z.number().min(-90).max(90),
    originLon: z.number().min(-180).max(180),
    eastM: z.number(),
    northM: z.number(),
    rotationDeg: z.number(),
    scale: z.number(),
    altitudeM: z.number(),
  }),
  allowScale: z.boolean(),
  points: z.array(z.object({ id: z.string().min(1).max(40), source: latLon, target: latLon })).max(MAX_POINTS_STORED),
  camera: z.object({ heading: z.number().min(-360).max(360), pitch: z.number().min(-90).max(0), rangeM: z.number().min(50).max(50000) }).nullable(),
  imagery: z.enum(['esri', 'none']),
  terrain: z.enum(['cesiumWorldTerrain', 'none']),
});
export type CalibrationInput = z.infer<typeof calibrationInputSchema>;

type Row = {
  id: number;
  track_id: number;
  simulator: string;
  center_latitude: number | null;
  center_longitude: number | null;
  origin_latitude: number;
  origin_longitude: number;
  origin_altitude: number;
  offset_east_m: number;
  offset_north_m: number;
  rotation_degrees: number;
  scale_factor: number;
  altitude_offset_m: number;
  allow_scale: boolean;
  coordinate_source: 'wgs84' | 'simulatorWorldAlignment';
  calibration_points: CalibrationPoint[];
  default_camera_heading: number | null;
  default_camera_pitch: number | null;
  default_camera_range_m: number | null;
  imagery_provider: ImageryProvider;
  terrain_provider: TerrainProvider;
  calibration_rms_m: number | null;
  calibration_max_m: number | null;
  calibration_version: number;
  revision: number;
  is_verified: boolean;
  is_enabled: boolean;
  disabled_at: Date | null;
  updated_at: Date;
  updated_by_name: string | null;
  verified_at: Date | null;
  verified_by_name: string | null;
};

const SELECT = `SELECT c.*, uu.user_name AS updated_by_name, vu.user_name AS verified_by_name
  FROM racingcoach."TrackMapConfigurations" c
  LEFT JOIN racingcoach."Users" uu ON uu.id = c.updated_by
  LEFT JOIN racingcoach."Users" vu ON vu.id = c.verified_by`;

function toConfig(r: Row): TrackMapConfig {
  return {
    id: r.id,
    trackId: r.track_id,
    simulator: r.simulator,
    center: r.center_latitude == null || r.center_longitude == null ? null : { lat: r.center_latitude, lon: r.center_longitude },
    originAltitude: r.origin_altitude,
    transform: {
      originLat: r.origin_latitude,
      originLon: r.origin_longitude,
      eastM: r.offset_east_m,
      northM: r.offset_north_m,
      rotationDeg: r.rotation_degrees,
      scale: r.scale_factor,
      altitudeM: r.altitude_offset_m,
    },
    allowScale: r.allow_scale,
    coordinateSource: r.coordinate_source,
    points: Array.isArray(r.calibration_points) ? r.calibration_points : [],
    camera:
      r.default_camera_heading == null || r.default_camera_pitch == null || r.default_camera_range_m == null
        ? null
        : { heading: r.default_camera_heading, pitch: r.default_camera_pitch, rangeM: r.default_camera_range_m },
    imagery: r.imagery_provider,
    terrain: r.terrain_provider,
    rmsM: r.calibration_rms_m,
    maxM: r.calibration_max_m,
    calibrationVersion: r.calibration_version,
    revision: r.revision,
    isVerified: r.is_verified,
    isEnabled: r.is_enabled,
    disabledAt: r.disabled_at?.toISOString() ?? null,
    updatedAt: r.updated_at.toISOString(),
    updatedBy: r.updated_by_name,
    verifiedAt: r.verified_at?.toISOString() ?? null,
    verifiedBy: r.verified_by_name,
  };
}

const outlinePoints = (outline: unknown): LatLon[] => {
  const o = outline as { kind?: 'latlon' | 'meters'; points?: LatLon[] } | null;
  if (o?.kind !== 'latlon' || !Array.isArray(o.points)) return [];
  if (o.points.length < 10) return o.points;
  return closedTrackOutline({ kind: 'latlon', points: o.points }).points;
};

export function statusOf(config: TrackMapConfig | null, outline: LatLon[]): TrackMapStatus {
  return trackMapStatus(
    config && {
      exists: true,
      disabledByAdmin: config.disabledAt !== null,
      points: config.points,
      transform: config.transform,
      extent: outline,
      isVerified: config.isVerified,
      isEnabled: config.isEnabled,
    }
  );
}

// Every Track Data track that can be drawn on a map (it has an outline) or already has a configuration, with each
// simulator's status
export async function listTrackMaps(): Promise<TrackMapListItem[]> {
  await ensureUserSchema();
  const tracks = await query<{ id: number; track_key: string; track_name: string; track_category: string | null; track_outline: unknown }>(
    `SELECT t.id, t.track_key, t.track_name, t.track_category, t.track_outline FROM racingcoach."Tracks" t
     WHERE t.track_outline IS NOT NULL OR EXISTS (SELECT 1 FROM racingcoach."TrackMapConfigurations" c WHERE c.track_id = t.id)
     ORDER BY lower(t.track_name)`
  );
  const configs = (await query<Row>(SELECT)).map(toConfig);
  return tracks.map((t) => {
    const outline = outlinePoints(t.track_outline);
    const statuses: Record<string, TrackMapStatus> = {};
    for (const sim of TRACK_MAP_SIMULATORS) {
      statuses[sim] = statusOf(configs.find((c) => c.trackId === t.id && c.simulator === sim) ?? null, outline);
    }
    return { trackId: t.id, trackKey: t.track_key, name: t.track_name, category: t.track_category, hasOutline: outline.length > 0, statuses };
  });
}

// The Track Data tracks with a calibrated 3D map: a configuration for any simulator that's verified and enabled (the
// Cars & Tracks page's Tracks tab marks them 3D)
export async function calibratedTrackIds(): Promise<number[]> {
  await ensureUserSchema();
  const rows = await query<{ track_id: number }>(
    `SELECT DISTINCT track_id FROM racingcoach."TrackMapConfigurations" WHERE is_verified AND is_enabled AND disabled_at IS NULL`
  );
  return rows.map((r) => r.track_id);
}

export type TrackMapDetail = {
  track: { id: number; key: string; name: string; lengthFeet: number | null; outline: LatLon[] };
  config: TrackMapConfig | null;
  status: TrackMapStatus;
  problems: VerifyProblem[];
  // Whether this simulator's laps of the track are placed by the server's world alignment (ACC, AC), and whether that
  // alignment exists yet
  worldAligned: boolean | null;
  laps: { id: number; driver: string; car: string; lapTimeSeconds: number; recordedAt: string }[];
};

export async function readTrackMap(trackId: number, simulator: string): Promise<TrackMapDetail | null> {
  await ensureUserSchema();
  const [t] = await query<{ id: number; track_key: string; track_name: string; track_length_feet: number | null; track_outline: unknown }>(
    `SELECT id, track_key, track_name, track_length_feet, track_outline FROM racingcoach."Tracks" WHERE id = $1`,
    [trackId]
  );
  if (!t) return null;
  const [row] = await query<Row>(`${SELECT} WHERE c.track_id = $1 AND c.simulator = $2`, [trackId, simulator]);
  const config = row ? toConfig(row) : null;
  const outline = outlinePoints(t.track_outline);
  let worldAligned: boolean | null = null;
  if (simulator !== 'iracing') {
    const [m] = await query<{ aligned: boolean }>(
      `SELECT bool_or(world_alignment IS NOT NULL) AS aligned FROM racingcoach."SimulatorTracks" WHERE simulator = $1 AND track_id = $2`,
      [simulator, trackId]
    );
    worldAligned = Boolean(m?.aligned);
  }
  // Recent clean laps with positions, for drawing actual telemetry over the imagery (an Admin reads any lap). For
  // ACC and AC the positions come from their world coordinates when the lap is read
  const laps = await query<{ id: number; user_name: string; car: string; lap_time_seconds: number; recorded_at: Date }>(
    `SELECT l.id, u.user_name, l.car, l.lap_time_seconds, l.recorded_at
     FROM racingcoach."CollectorLaps" l JOIN racingcoach."Users" u ON u.id = l.user_id
     WHERE lower(l.track_key) = lower($1) AND l.simulator = $2 AND l.expires_at > now()
       AND NOT l.pit_road AND NOT l.off_track AND (l.simulator <> 'iracing' OR l.has_position)
     ORDER BY l.recorded_at DESC LIMIT 15`,
    [t.track_key, simulator]
  );
  return {
    track: {
      id: t.id,
      key: t.track_key,
      name: t.track_name,
      lengthFeet: t.track_length_feet == null ? null : Math.round(Number(t.track_length_feet)),
      outline,
    },
    config,
    status: statusOf(config, outline),
    problems: config ? verifyProblems({ points: config.points, transform: config.transform, extent: outline }) : ['tooFewPoints'],
    worldAligned,
    laps: laps.map((l) => ({ id: l.id, driver: l.user_name, car: l.car, lapTimeSeconds: l.lap_time_seconds, recordedAt: l.recorded_at.toISOString() })),
  };
}

export class TrackMapConflictError extends Error {}
export class TrackMapInvalidError extends Error {
  constructor(readonly reason: 'outOfBounds' | 'noTrack' | 'notVerifiable' | 'notVerified', readonly problems: VerifyProblem[] = []) {
    super(reason);
  }
}

const sameCalibration = (a: TrackMapConfig, b: CalibrationInput) =>
  JSON.stringify([a.transform, a.allowScale, a.points]) === JSON.stringify([b.transform, b.allowScale, b.points]);

// Saves the editor's configuration. expectedRevision is the revision it loaded (null for a new one); a newer one
// saved meanwhile is a conflict. A changed calibration is a new calibration version, unverified and not enabled
export async function saveTrackMap(trackId: number, simulator: string, input: CalibrationInput, expectedRevision: number | null, userId: number): Promise<TrackMapDetail> {
  if (!transformInBounds(input.transform)) throw new TrackMapInvalidError('outOfBounds');
  const detail = await readTrackMap(trackId, simulator);
  if (!detail) throw new TrackMapInvalidError('noTrack');
  const current = detail.config;
  if ((current?.revision ?? null) !== expectedRevision) throw new TrackMapConflictError();
  const r = residuals(input.points, input.transform);
  const changed = !current || !sameCalibration(current, input);
  const center = centroid(detail.track.outline);
  const values = [
    center?.lat ?? null,
    center?.lon ?? null,
    input.transform.originLat,
    input.transform.originLon,
    input.transform.eastM,
    input.transform.northM,
    input.transform.rotationDeg,
    input.transform.scale,
    input.transform.altitudeM,
    input.allowScale,
    JSON.stringify(input.points),
    input.camera?.heading ?? null,
    input.camera?.pitch ?? null,
    input.camera?.rangeM ?? null,
    input.imagery,
    input.terrain,
    r.rms,
    r.max,
    userId,
  ];
  if (!current) {
    await query(
      `INSERT INTO racingcoach."TrackMapConfigurations" (track_id, simulator, coordinate_source, center_latitude, center_longitude,
         origin_latitude, origin_longitude, offset_east_m, offset_north_m, rotation_degrees, scale_factor, altitude_offset_m,
         allow_scale, calibration_points, default_camera_heading, default_camera_pitch, default_camera_range_m,
         imagery_provider, terrain_provider, calibration_rms_m, calibration_max_m, updated_by)
       VALUES ($20, $21, $22, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16, $17, $18, $19)`,
      [...values, trackId, simulator, simulator === 'iracing' ? 'wgs84' : 'simulatorWorldAlignment']
    );
  } else {
    const updated = await query(
      `UPDATE racingcoach."TrackMapConfigurations" SET center_latitude = $1, center_longitude = $2, origin_latitude = $3,
         origin_longitude = $4, offset_east_m = $5, offset_north_m = $6, rotation_degrees = $7, scale_factor = $8,
         altitude_offset_m = $9, allow_scale = $10, calibration_points = $11::jsonb, default_camera_heading = $12,
         default_camera_pitch = $13, default_camera_range_m = $14, imagery_provider = $15, terrain_provider = $16,
         calibration_rms_m = $17, calibration_max_m = $18, updated_by = $19, updated_at = now(), revision = revision + 1,
         calibration_version = calibration_version + CASE WHEN $20 THEN 1 ELSE 0 END,
         is_verified = is_verified AND NOT $20, is_enabled = is_enabled AND NOT $20,
         verified_at = CASE WHEN $20 THEN NULL ELSE verified_at END, verified_by = CASE WHEN $20 THEN NULL ELSE verified_by END
       WHERE id = $21 AND revision = $22 RETURNING id`,
      [...values, changed, current.id, expectedRevision]
    );
    if (updated.length === 0) throw new TrackMapConflictError();
  }
  return (await readTrackMap(trackId, simulator))!;
}

// Verify (the saved calibration meets the tolerances, checked here), Enable (needs verification) or Disable
export async function changeTrackMapState(
  trackId: number,
  simulator: string,
  action: 'verify' | 'unverify' | 'enable' | 'disable',
  expectedRevision: number,
  userId: number
): Promise<TrackMapDetail> {
  const detail = await readTrackMap(trackId, simulator);
  if (!detail?.config) throw new TrackMapInvalidError('noTrack');
  const c = detail.config;
  if (c.revision !== expectedRevision) throw new TrackMapConflictError();
  if (action === 'verify' && detail.problems.length > 0) throw new TrackMapInvalidError('notVerifiable', detail.problems);
  if (action === 'enable' && !c.isVerified) throw new TrackMapInvalidError('notVerified');
  const set = {
    verify: 'is_verified = true, verified_at = now(), verified_by = $3',
    unverify: 'is_verified = false, is_enabled = false, verified_at = NULL, verified_by = NULL',
    enable: 'is_enabled = true, disabled_at = NULL',
    disable: 'is_enabled = false, disabled_at = now()',
  }[action];
  const updated = await query(
    `UPDATE racingcoach."TrackMapConfigurations" SET ${set}, revision = revision + 1, updated_at = now(), updated_by = $3
     WHERE id = $1 AND revision = $2 RETURNING id`,
    [c.id, expectedRevision, userId]
  );
  if (updated.length === 0) throw new TrackMapConflictError();
  return (await readTrackMap(trackId, simulator))!;
}

// What Lap Compare's 3D view gets for a track: the configuration for the laps' simulator, else iRacing's (ACC and AC
// laps are placed on the iRacing outline by their world alignment, so iRacing's imagery calibration fits them too)
export async function trackMapForLaps(trackKey: string, simulator: string): Promise<{ config: TrackMapConfig; status: TrackMapStatus } | null> {
  await ensureUserSchema();
  const rows = await query<Row & { track_outline: unknown }>(
    `${SELECT.replace('SELECT c.*', 'SELECT c.*, t.track_outline')} JOIN racingcoach."Tracks" t ON t.id = c.track_id
     WHERE lower(t.track_key) = lower($1) AND c.simulator IN ($2, 'iracing')
     ORDER BY (c.simulator = $2) DESC LIMIT 1`,
    [trackKey, simulator]
  );
  if (!rows[0]) return null;
  const config = toConfig(rows[0]);
  return { config, status: statusOf(config, outlinePoints(rows[0].track_outline)) };
}
