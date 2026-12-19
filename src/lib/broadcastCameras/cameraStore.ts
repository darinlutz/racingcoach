import type { PoolClient, QueryResultRow } from 'pg';
import { query, transaction } from '@/lib/db';
import { outlineGeometry, type LatLon } from '@/lib/liveMap3d';
import { closedTrackOutline } from '@/lib/fixTrackLine';
import { ensureUserSchema } from '@/lib/users';
import { parseCameraDefaults } from './cameraInput';
import {
  BUILT_IN_DEFAULTS,
  CAMERA_NUMBERS,
  customProblems,
  type CameraNumber,
  type CameraProblem,
  type CameraSet,
  type CustomCamera,
  type DefaultCamera,
} from './cameraRules';

// The 3D Camera Manager's store (docs/broadcast-cameras.md): a track's custom cameras in "TrackCameraConfigurations",
// the global defaults in "SiteSettings" key broadcast_camera_defaults, and every change in "TrackCameraEvents"
// (cameraSchema.ts). A track takes part when the Live Racing page can draw it in 3D: it has an exact (Lat/Lon)
// outline. Cameras are checked here again against the track (cameraRules.ts' customProblems), whatever the browser
// said, and a track's cameras are saved or reset together in one transaction.

export const DEFAULTS_KEY = 'broadcast_camera_defaults';

export class CameraStoreError extends Error {
  constructor(
    public reason: 'noTrack' | 'notEligible' | 'conflict' | 'invalid',
    public problems: { camera: CameraNumber; problems: CameraProblem[] }[] = []
  ) {
    super(reason);
  }
}

export type CameraTrackListItem = { trackId: number; trackKey: string; name: string; category: string | null; customCameras: CameraNumber[] };

export type CameraMeta = { updatedAt: string; updatedBy: string | null };
export type TrackCameraDetail = {
  track: {
    id: number;
    key: string;
    name: string;
    category: string | null;
    outline: LatLon[];
    alts: number[] | null;
    areas: { name: string; start: number; end: number }[];
  };
  // index 0 is Cam 1; null where the camera inherits the defaults
  custom: (CustomCamera | null)[];
  meta: (CameraMeta | null)[];
  revision: string;
};

export type CameraDefaultsDetail = { defaults: DefaultCamera[]; saved: boolean; updatedAt: string | null; updatedBy: string | null; revision: string };

type TrackRow = { id: number; track_key: string; track_name: string; track_category: string | null; track_outline: unknown };
type CameraRow = {
  camera_number: number;
  eye_latitude: number;
  eye_longitude: number;
  altitude_m: number;
  heading_deg: number;
  tilt_deg: number;
  fov_deg: number;
  updated_at: Date;
  updated_by_name: string | null;
};

const exactOutline = (outline: unknown): { points: LatLon[]; alts: number[] | null } | null => {
  const o = outline as { kind?: 'latlon' | 'meters'; points?: LatLon[]; alts?: number[] } | null;
  if (o?.kind !== 'latlon' || !Array.isArray(o.points) || o.points.length < 10) return null;
  const closed = closedTrackOutline({
    kind: 'latlon',
    points: o.points,
    ...(Array.isArray(o.alts) && o.alts.length === o.points.length ? { alts: o.alts } : {}),
  });
  return { points: closed.points, alts: closed.alts ?? null };
};

const toCustom = (r: CameraRow): CustomCamera => ({
  lat: Number(r.eye_latitude),
  lon: Number(r.eye_longitude),
  altitudeM: Number(r.altitude_m),
  headingDeg: Number(r.heading_deg),
  tiltDeg: Number(r.tilt_deg),
  fovDeg: Number(r.fov_deg),
});

// A track's cameras' revision: changes with every save or reset (the stale-write check, and the Live Racing page's
// cue to take the new cameras)
const revisionOf = (rows: Pick<CameraRow, 'updated_at'>[], resets: number) =>
  `${rows.length}.${resets}.${Math.max(0, ...rows.map((r) => r.updated_at.getTime()))}`;

const CAMERA_SELECT = `SELECT c.camera_number, c.eye_latitude, c.eye_longitude, c.altitude_m, c.heading_deg, c.tilt_deg, c.fov_deg,
    c.updated_at, u.user_name AS updated_by_name
  FROM racingcoach."TrackCameraConfigurations" c LEFT JOIN racingcoach."Users" u ON u.id = c.updated_by
  WHERE c.track_id = $1 ORDER BY c.camera_number`;
// Resets leave no row, so they are counted from the events for the revision
const RESETS = `SELECT count(*)::int AS n FROM racingcoach."TrackCameraEvents" WHERE track_id = $1 AND action = 'reset'`;

// Every track the Live Racing page can draw in 3D, with which of its cameras are its own
export async function listCameraTracks(): Promise<CameraTrackListItem[]> {
  await ensureUserSchema();
  const rows = await query<{ id: number; track_key: string; track_name: string; track_category: string | null; cameras: number[] | null }>(
    `SELECT t.id, t.track_key, t.track_name, t.track_category,
       (SELECT array_agg(c.camera_number ORDER BY c.camera_number) FROM racingcoach."TrackCameraConfigurations" c WHERE c.track_id = t.id) AS cameras
     FROM racingcoach."Tracks" t
     WHERE t.track_outline->>'kind' = 'latlon' AND jsonb_array_length(COALESCE(t.track_outline->'points', '[]'::jsonb)) >= 10
     ORDER BY lower(t.track_name)`
  );
  return rows.map((r) => ({
    trackId: Number(r.id),
    trackKey: r.track_key,
    name: r.track_name,
    category: r.track_category,
    customCameras: (r.cameras ?? []).map(Number) as CameraNumber[],
  }));
}

async function readTrackRow(trackId: number, client?: PoolClient, lock = false): Promise<TrackRow | null> {
  const sql = `SELECT id, track_key, track_name, track_category, track_outline FROM racingcoach."Tracks" WHERE id = $1${lock ? ' FOR UPDATE' : ''}`;
  const rows = client ? (await client.query<TrackRow>(sql, [trackId])).rows : await query<TrackRow>(sql, [trackId]);
  return rows[0] ?? null;
}

async function cameraRows(trackId: number, client?: PoolClient): Promise<{ rows: CameraRow[]; resets: number }> {
  const run = async <R extends QueryResultRow>(sql: string) => (client ? (await client.query<R>(sql, [trackId])).rows : await query<R>(sql, [trackId]));
  const rows = await run<CameraRow>(CAMERA_SELECT);
  const [{ n }] = await run<{ n: number }>(RESETS);
  return { rows, resets: Number(n) };
}

export async function readTrackCameras(trackId: number): Promise<TrackCameraDetail | null> {
  await ensureUserSchema();
  const track = await readTrackRow(trackId);
  const outline = track && exactOutline(track.track_outline);
  if (!track || !outline) return null;
  const { rows, resets } = await cameraRows(trackId);
  const areas = await query<{ name: string; start_point: number; end_point: number }>(
    'SELECT name, start_point, end_point FROM racingcoach."TrackFocusAreas" WHERE track_id = $1 ORDER BY position',
    [trackId]
  );
  return {
    track: {
      id: Number(track.id),
      key: track.track_key,
      name: track.track_name,
      category: track.track_category,
      outline: outline.points,
      alts: outline.alts,
      areas: areas.map((a) => ({ name: a.name, start: Number(a.start_point), end: Number(a.end_point) })),
    },
    custom: CAMERA_NUMBERS.map((n) => {
      const row = rows.find((r) => Number(r.camera_number) === n);
      return row ? toCustom(row) : null;
    }),
    meta: CAMERA_NUMBERS.map((n) => {
      const row = rows.find((r) => Number(r.camera_number) === n);
      return row ? { updatedAt: row.updated_at.toISOString(), updatedBy: row.updated_by_name } : null;
    }),
    revision: revisionOf(rows, resets),
  };
}

// Locks the track, checks it can have cameras and nobody saved since expectedRevision (null: don't check), and
// answers its geometry
async function lockTrack(client: PoolClient, trackId: number, expectedRevision: string | null) {
  const track = await readTrackRow(trackId, client, true);
  if (!track) throw new CameraStoreError('noTrack');
  const outline = exactOutline(track.track_outline);
  const geometry = outline && outlineGeometry(outline.points, outline.alts);
  if (!geometry) throw new CameraStoreError('notEligible');
  const { rows, resets } = await cameraRows(trackId, client);
  if (expectedRevision !== null && revisionOf(rows, resets) !== expectedRevision) throw new CameraStoreError('conflict');
  return { geometry, rows };
}

// Saves one or more of a track's cameras as its own, together
export async function saveTrackCameras(
  trackId: number,
  cameras: { number: CameraNumber; camera: CustomCamera }[],
  adminId: number,
  expectedRevision: string | null
): Promise<TrackCameraDetail> {
  await ensureUserSchema();
  if (cameras.length === 0 || new Set(cameras.map((c) => c.number)).size !== cameras.length) throw new CameraStoreError('invalid');
  await transaction(async (client) => {
    const { geometry, rows } = await lockTrack(client, trackId, expectedRevision);
    const problems = cameras.map((c) => ({ camera: c.number, problems: customProblems(geometry, c.camera) })).filter((p) => p.problems.length > 0);
    if (problems.length > 0) throw new CameraStoreError('invalid', problems);
    for (const { number, camera } of cameras) {
      const before = rows.find((r) => Number(r.camera_number) === number);
      await client.query(
        `INSERT INTO racingcoach."TrackCameraConfigurations"
           (track_id, camera_number, eye_latitude, eye_longitude, altitude_m, heading_deg, tilt_deg, fov_deg, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (track_id, camera_number) DO UPDATE SET
           eye_latitude = EXCLUDED.eye_latitude, eye_longitude = EXCLUDED.eye_longitude, altitude_m = EXCLUDED.altitude_m,
           heading_deg = EXCLUDED.heading_deg, tilt_deg = EXCLUDED.tilt_deg, fov_deg = EXCLUDED.fov_deg,
           updated_at = clock_timestamp(), updated_by = EXCLUDED.updated_by`,
        [trackId, number, camera.lat, camera.lon, camera.altitudeM, camera.headingDeg, camera.tiltDeg, camera.fovDeg, adminId]
      );
      await client.query(
        `INSERT INTO racingcoach."TrackCameraEvents" (track_id, camera_number, action, before, after, admin_id) VALUES ($1, $2, 'save', $3, $4, $5)`,
        [trackId, number, before ? JSON.stringify(toCustom(before)) : null, JSON.stringify(camera), adminId]
      );
    }
  });
  forgetLiveCameras();
  return (await readTrackCameras(trackId))!;
}

// Takes away a track's own cameras, so they inherit the global defaults again (and any later change to them)
export async function resetTrackCameras(trackId: number, numbers: CameraNumber[], adminId: number, expectedRevision: string | null): Promise<TrackCameraDetail> {
  await ensureUserSchema();
  if (numbers.length === 0) throw new CameraStoreError('invalid');
  await transaction(async (client) => {
    const { rows } = await lockTrack(client, trackId, expectedRevision);
    for (const number of numbers) {
      const before = rows.find((r) => Number(r.camera_number) === number);
      if (!before) continue;
      await client.query('DELETE FROM racingcoach."TrackCameraConfigurations" WHERE track_id = $1 AND camera_number = $2', [trackId, number]);
      await client.query(
        `INSERT INTO racingcoach."TrackCameraEvents" (track_id, camera_number, action, before, admin_id) VALUES ($1, $2, 'reset', $3, $4)`,
        [trackId, number, JSON.stringify(toCustom(before)), adminId]
      );
    }
  });
  forgetLiveCameras();
  return (await readTrackCameras(trackId))!;
}

// The global defaults: saved ones, or the built-in ones (the Live Racing cameras from before) while none are saved or
// what's saved can't be read
export async function readCameraDefaults(): Promise<CameraDefaultsDetail> {
  await ensureUserSchema();
  const [row] = await query<{ value: string; updated_at: Date; user_name: string | null }>(
    `SELECT s.value, s.updated_at, u.user_name FROM racingcoach."SiteSettings" s LEFT JOIN racingcoach."Users" u ON u.id = s.updated_by WHERE s.key = $1`,
    [DEFAULTS_KEY]
  );
  let saved: DefaultCamera[] | null = null;
  try {
    saved = row ? parseCameraDefaults(JSON.parse(row.value)) : null;
  } catch {
    saved = null;
  }
  return {
    defaults: saved ?? BUILT_IN_DEFAULTS.map((d) => ({ ...d })),
    saved: saved !== null,
    updatedAt: row?.updated_at.toISOString() ?? null,
    updatedBy: row?.user_name ?? null,
    revision: saved && row ? String(row.updated_at.getTime()) : 'builtIn',
  };
}

export async function saveCameraDefaults(defaults: DefaultCamera[], adminId: number, expectedRevision: string | null): Promise<CameraDefaultsDetail> {
  await ensureUserSchema();
  if (!parseCameraDefaults(defaults)) throw new CameraStoreError('invalid');
  await changeDefaults(expectedRevision, async (client, before) => {
    await client.query(
      `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = clock_timestamp(), updated_by = EXCLUDED.updated_by`,
      [DEFAULTS_KEY, JSON.stringify(defaults), adminId]
    );
    await client.query(`INSERT INTO racingcoach."TrackCameraEvents" (action, before, after, admin_id) VALUES ('saveDefaults', $1, $2, $3)`, [
      before,
      JSON.stringify(defaults),
      adminId,
    ]);
  });
  return readCameraDefaults();
}

// Back to the built-in defaults: the row goes, so nothing is stored for what the site does anyway
export async function resetCameraDefaults(adminId: number, expectedRevision: string | null): Promise<CameraDefaultsDetail> {
  await ensureUserSchema();
  await changeDefaults(expectedRevision, async (client, before) => {
    if (before === null) return;
    await client.query('DELETE FROM racingcoach."SiteSettings" WHERE key = $1', [DEFAULTS_KEY]);
    await client.query(`INSERT INTO racingcoach."TrackCameraEvents" (action, before, admin_id) VALUES ('resetDefaults', $1, $2)`, [before, adminId]);
  });
  return readCameraDefaults();
}

async function changeDefaults(expectedRevision: string | null, change: (client: PoolClient, before: string | null) => Promise<void>) {
  await transaction(async (client) => {
    // One change at a time (a transaction-level lock, as the row may not exist yet to lock)
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('racingcoach.broadcast_camera_defaults'))`);
    const [row] = (
      await client.query<{ value: string; updated_at: Date }>('SELECT value, updated_at FROM racingcoach."SiteSettings" WHERE key = $1', [DEFAULTS_KEY])
    ).rows;
    const current = row && parseCameraDefaults(safeJson(row.value)) ? String(row.updated_at.getTime()) : 'builtIn';
    if (expectedRevision !== null && current !== expectedRevision) throw new CameraStoreError('conflict');
    await change(client, row ? row.value : null);
  });
  forgetLiveCameras();
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The Live Racing page's cameras (GET /api/live/cameras): kept 30 s per track on each server, so pages polling them
// never ask the database each time; a save on this server forgets them at once, others within 30 s

const LIVE_TTL_MS = 30_000;
const liveCache = new Map<string, { set: CameraSet | null; until: number }>();
let defaultsCache: { detail: CameraDefaultsDetail; until: number } | null = null;

export function forgetLiveCameras() {
  liveCache.clear();
  defaultsCache = null;
}

export async function readLiveCameraSet(trackKey: string): Promise<CameraSet | null> {
  const key = trackKey.trim().toLowerCase();
  const cached = liveCache.get(key);
  if (cached && cached.until > Date.now()) return cached.set;
  if (!defaultsCache || defaultsCache.until <= Date.now()) defaultsCache = { detail: await readCameraDefaults(), until: Date.now() + LIVE_TTL_MS };
  const defaults = defaultsCache.detail;
  const [track] = await query<{ id: number }>(
    `SELECT id FROM racingcoach."Tracks" WHERE lower(track_key) = $1 AND track_outline->>'kind' = 'latlon' LIMIT 1`,
    [key]
  );
  let set: CameraSet | null = null;
  if (track) {
    const { rows, resets } = await cameraRows(Number(track.id));
    set = {
      revision: `${defaults.revision}:${revisionOf(rows, resets)}`,
      defaults: defaults.saved ? defaults.defaults : null,
      custom: CAMERA_NUMBERS.map((n) => {
        const row = rows.find((r) => Number(r.camera_number) === n);
        return row ? toCustom(row) : null;
      }),
    };
  }
  if (liveCache.size > 500) liveCache.clear();
  liveCache.set(key, { set, until: Date.now() + LIVE_TTL_MS });
  return set;
}
