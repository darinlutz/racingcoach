// The driver's uploaded videos on the server (docs/ai-race-director.md, Video library and sharing). Every function takes
// the signed-in user's (or the upload key's) ID and reads only their rows, except readShared, which takes a link's token.

import { randomBytes } from 'node:crypto';
import { query, transaction } from '../db';
import { ensureUserSchema, getUserById } from '../users';
import { canUseRaceDirector, readRaceDirectorSettings } from './access';
import { tooManyLines, videoTooLong } from './settings';
import { RaceRefusedError } from './store';
import {
  cleanName, DOWNLOAD_SECONDS, downloadHeader, isShareToken, looksLikeMp4, PART_BYTES, partCount, partSize, UPLOAD_HOURS, VIDEOS_A_DRIVER, watchSeconds, type ShareChoice, type VideoDetails, type VideoTarget,
} from './videoRules';
import { videoStorage, type VideoStorage } from './videoStorage';
import { RACE_VIDEO_PREFIX } from '../telemetryStorageRules';

type Row = { id: string; status: 'uploading' | 'ready'; bytes: string; seconds: number; storage_bucket: string; storage_key: string; upload_id: string | null; name: string };
const ROW = 'id, status, bytes, seconds, storage_bucket, storage_key, upload_id, name';

export type LibraryVideo = {
  id: string; name: string; bytes: number; seconds: number; width: number; height: number; fps: number; target: VideoTarget; uploadedAt: string;
  raceId: string | null; track: string | null; trackConfig: string | null; car: string | null; racedAt: string | null;
  share: { token: string; download: boolean; expiresAt: string | null; opened: number } | null;
};
export type VideoLibraryView = { videos: LibraryVideo[]; usedBytes: number; quotaBytes: number; maxBytes: number; keepDays: number | null; available: boolean };

function needStorage(bucket?: string): VideoStorage {
  const storage = videoStorage();
  if (!storage || (bucket !== undefined && storage.bucket !== bucket)) throw new RaceRefusedError('unavailable', 'Video storage is not set up on the site');
  return storage;
}

const readRow = async (userId: number, id: string, status: Row['status']): Promise<Row | null> =>
  (await query<Row>(`SELECT ${ROW} FROM racingcoach."RaceDirectorVideos" WHERE id = $1 AND user_id = $2 AND status = $3`, [id, userId, status]))[0] ?? null;

// ------------------------------------------------------------------------------------------------ uploading

export type VideoBegun = { id: string; ready: boolean; partBytes: number; parts: number; have: number[] };

// Starts an upload, or carries on with one of the same file. One that's in the library already isn't sent again
export async function beginVideo(userId: number, details: VideoDetails): Promise<VideoBegun> {
  await ensureUserSchema();
  const storage = needStorage();
  const settings = await readRaceDirectorSettings();
  if (details.bytes > settings.videoMaxMb * 1e6) throw new RaceRefusedError('videoTooLarge', `Videos can be up to ${settings.videoMaxMb} MB`);
  if (videoTooLong(details.seconds, settings)) throw new RaceRefusedError('videoTooLong', `Videos can be up to ${settings.maxMinutes} minutes long`);
  if (tooManyLines(details.width, details.height, settings)) throw new RaceRefusedError('videoTooSharp', `Videos can be up to ${settings.maxLines}p`);
  const row = await transaction(async (client) => {
    // One at a time per driver, so two uploads at once can't both take the last of the space
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('racingcoach_race_videos'), $1)`, [userId]);
    const { rows: same } = await client.query<Row>(`SELECT ${ROW} FROM racingcoach."RaceDirectorVideos" WHERE user_id = $1 AND sha256 = $2 AND bytes = $3`, [userId, details.sha256, details.bytes]);
    if (same[0]) return same[0];
    const { rows: [used] } = await client.query<{ bytes: string; n: string }>('SELECT COALESCE(sum(bytes), 0) AS bytes, count(*) AS n FROM racingcoach."RaceDirectorVideos" WHERE user_id = $1', [userId]);
    if (Number(used.bytes) + details.bytes > settings.videoQuotaGb * 1e9 || Number(used.n) >= VIDEOS_A_DRIVER) throw new RaceRefusedError('libraryFull', 'The video library is full');
    const { rows } = await client.query<Row>(
      `WITH made AS (SELECT gen_random_uuid() AS id)
       INSERT INTO racingcoach."RaceDirectorVideos" (id, user_id, race_id, production_id, name, target, bytes, sha256, seconds, width, height, fps, track, track_config, car, raced_at, storage_bucket, storage_key)
       SELECT made.id, $1, r.id, (SELECT p.id FROM racingcoach."RaceDirectorProductions" p WHERE p.id = $3::uuid AND p.race_id = r.id AND p.user_id = $1), $4, $5, $6, $7, $8, $9, $10, $11,
              r.meta->>'track', r.meta->>'trackConfig', r.meta->>'car', r.started_at, $12, $13 || made.id || '.mp4'
       FROM made LEFT JOIN racingcoach."RaceDirectorRaces" r ON r.id = $2::uuid AND r.user_id = $1 RETURNING ${ROW}`,
      [userId, details.raceId, details.productionId, details.name, details.target, details.bytes, details.sha256, details.seconds, details.width, details.height, details.fps, storage.bucket, `${RACE_VIDEO_PREFIX}u${userId}/`]
    );
    return rows[0];
  });
  const answer = (ready: boolean, have: number[] = []): VideoBegun => ({ id: row.id, ready, partBytes: PART_BYTES, parts: partCount(details.bytes), have });
  if (row.status === 'ready') return answer(true);
  needStorage(row.storage_bucket);
  const have = row.upload_id ? await storage.parts(row.storage_key, row.upload_id) : null;
  if (have) return answer(false, have.filter((p) => p.bytes === partSize(details.bytes, p.part)).map((p) => p.part));
  const uploadId = await storage.begin(row.storage_key);
  await query('UPDATE racingcoach."RaceDirectorVideos" SET upload_id = $3, created_at = now() WHERE id = $1 AND user_id = $2', [row.id, userId, uploadId]);
  return answer(false);
}

export async function videoPartUrls(userId: number, id: string, wanted: (bytes: number) => number[] | null): Promise<{ part: number; url: string }[] | null | { invalid: string }> {
  await ensureUserSchema();
  const row = await readRow(userId, id, 'uploading');
  if (!row?.upload_id) return null;
  const parts = wanted(Number(row.bytes));
  if (!parts) return { invalid: 'parts' };
  const storage = needStorage(row.storage_bucket);
  return Promise.all(parts.map(async (part) => ({ part, url: await storage.signPart(row.storage_key, row.upload_id!, part, partSize(Number(row.bytes), part)) })));
}

// Joins the parts, and takes the video only when it's the size it was said to be and an MP4. 'missing' when parts are
export async function finishVideo(userId: number, id: string): Promise<{ id: string } | null | 'missing'> {
  await ensureUserSchema();
  if (await readRow(userId, id, 'ready')) return { id }; // asked again after an answer that got lost
  const row = await readRow(userId, id, 'uploading');
  if (!row?.upload_id) return null;
  const storage = needStorage(row.storage_bucket);
  const bytes = Number(row.bytes);
  if ((await storage.size(row.storage_key)) === null) {
    const parts = (await storage.parts(row.storage_key, row.upload_id)) ?? [];
    if (parts.length !== partCount(bytes) || parts.some((p) => p.bytes !== partSize(bytes, p.part))) return 'missing';
    await storage.complete(row.storage_key, row.upload_id, parts.sort((a, b) => a.part - b.part));
  }
  if ((await storage.size(row.storage_key)) !== bytes || !looksLikeMp4(await storage.head(row.storage_key))) {
    await query('DELETE FROM racingcoach."RaceDirectorVideos" WHERE id = $1 AND user_id = $2', [id, userId]); // the trigger queues the file
    throw new RaceRefusedError('invalid', 'The uploaded file is not the MP4 it was said to be');
  }
  const done = await query(`UPDATE racingcoach."RaceDirectorVideos" SET status = 'ready', upload_id = NULL, uploaded_at = now() WHERE id = $1 AND user_id = $2 RETURNING 1`, [id, userId]);
  return done.length > 0 ? { id } : null;
}

async function dropUpload(row: Pick<Row, 'id' | 'storage_bucket' | 'storage_key' | 'upload_id'>): Promise<boolean> {
  const storage = videoStorage();
  if (row.upload_id && storage?.bucket === row.storage_bucket) await storage.abort(row.storage_key, row.upload_id);
  return (await query(`DELETE FROM racingcoach."RaceDirectorVideos" WHERE id = $1 AND status = 'uploading' RETURNING 1`, [row.id])).length > 0;
}
export async function cancelUpload(userId: number, id: string): Promise<boolean> {
  await ensureUserSchema();
  const row = await readRow(userId, id, 'uploading');
  return row ? dropUpload(row) : false;
}

// ------------------------------------------------------------------------------------------------ the library

export async function readLibrary(userId: number): Promise<VideoLibraryView> {
  await ensureUserSchema();
  const settings = await readRaceDirectorSettings();
  const rows = await query<Omit<LibraryVideo, 'bytes' | 'share' | 'uploadedAt' | 'racedAt'> & { bytes: string; uploadedAt: Date; racedAt: Date | null; token: string | null; download: boolean; expiresAt: Date | null; opened: number }>(
    `SELECT v.id, v.name, v.bytes, v.seconds, v.width, v.height, v.fps, v.target, v.uploaded_at AS "uploadedAt", v.race_id AS "raceId", v.track, v.track_config AS "trackConfig", v.car, v.raced_at AS "racedAt",
            s.token, s.allow_download AS download, s.expires_at AS "expiresAt", s.opened
     FROM racingcoach."RaceDirectorVideos" v LEFT JOIN racingcoach."RaceDirectorShares" s ON s.video_id = v.id AND (s.expires_at IS NULL OR s.expires_at > now())
     WHERE v.user_id = $1 AND v.status = 'ready' ORDER BY v.uploaded_at DESC`,
    [userId]
  );
  // An upload under way counts against the space too
  const [used] = await query<{ bytes: string }>('SELECT COALESCE(sum(bytes), 0) AS bytes FROM racingcoach."RaceDirectorVideos" WHERE user_id = $1', [userId]);
  return {
    videos: rows.map(({ token, download, expiresAt, opened, ...v }) => ({
      ...v, bytes: Number(v.bytes), uploadedAt: v.uploadedAt.toISOString(), racedAt: v.racedAt?.toISOString() ?? null,
      share: token ? { token, download, expiresAt: expiresAt?.toISOString() ?? null, opened } : null,
    })),
    usedBytes: Number(used.bytes), quotaBytes: settings.videoQuotaGb * 1e9, maxBytes: settings.videoMaxMb * 1e6, keepDays: settings.videoDays, available: videoStorage() !== null,
  };
}
const readVideo = async (userId: number, id: string) => (await readLibrary(userId)).videos.find((v) => v.id === id) ?? null;

export async function renameVideo(userId: number, id: string, name: unknown): Promise<LibraryVideo | null | { invalid: string }> {
  await ensureUserSchema();
  const clean = cleanName(name);
  if (!clean) return { invalid: 'name' };
  await query(`UPDATE racingcoach."RaceDirectorVideos" SET name = $3 WHERE id = $1 AND user_id = $2 AND status = 'ready'`, [id, userId, clean]);
  return readVideo(userId, id);
}

// The file goes through the cleanup queue, by trigger; its link cascades
export async function deleteVideo(userId: number, id: string): Promise<boolean> {
  await ensureUserSchema();
  return (await query(`DELETE FROM racingcoach."RaceDirectorVideos" WHERE id = $1 AND user_id = $2 AND status = 'ready' RETURNING 1`, [id, userId])).length > 0;
}

const signed = (row: Row, download: boolean) =>
  needStorage(row.storage_bucket).signGet(row.storage_key, download ? DOWNLOAD_SECONDS : watchSeconds(row.seconds), download ? downloadHeader(row.name) : undefined);

export async function videoUrl(userId: number, id: string, download: boolean): Promise<string | null> {
  await ensureUserSchema();
  const row = await readRow(userId, id, 'ready');
  return row && (await signed(row, download));
}

// ------------------------------------------------------------------------------------------------ links

// One link a video. Changing its choices keeps the address; fresh gives it a new one, so the old stops working
export async function shareVideo(userId: number, id: string, choice: ShareChoice, fresh: boolean): Promise<LibraryVideo | null> {
  await ensureUserSchema();
  await query(
    `INSERT INTO racingcoach."RaceDirectorShares" (video_id, user_id, token, allow_download, expires_at)
     SELECT id, user_id, $3, $4, now() + make_interval(days => $5::int) FROM racingcoach."RaceDirectorVideos" WHERE id = $1 AND user_id = $2 AND status = 'ready'
     ON CONFLICT (video_id) DO UPDATE SET allow_download = EXCLUDED.allow_download, expires_at = EXCLUDED.expires_at,
       token = CASE WHEN $6 OR "RaceDirectorShares".expires_at <= now() THEN EXCLUDED.token ELSE "RaceDirectorShares".token END,
       opened = CASE WHEN $6 OR "RaceDirectorShares".expires_at <= now() THEN 0 ELSE "RaceDirectorShares".opened END`,
    [id, userId, randomBytes(32).toString('base64url'), choice.download, choice.days, fresh]
  );
  return readVideo(userId, id);
}

export async function unshareVideo(userId: number, id: string): Promise<LibraryVideo | null> {
  await ensureUserSchema();
  await query('DELETE FROM racingcoach."RaceDirectorShares" WHERE video_id = $1 AND user_id = $2', [id, userId]);
  return readVideo(userId, id);
}

export type SharedVideo = { name: string; seconds: number; width: number; height: number; download: boolean };
// What a link shows anyone who has it: the video, never whose it is. Null for one that's off, has run out, or whose owner
// no longer has AI Race Director
async function shared(token: string): Promise<(Row & { width: number; height: number; allow_download: boolean }) | null> {
  if (!isShareToken(token)) return null;
  await ensureUserSchema();
  const [row] = await query<Row & { width: number; height: number; allow_download: boolean; user_id: number }>(
    `SELECT v.id, v.status, v.bytes, v.seconds, v.storage_bucket, v.storage_key, v.upload_id, v.name, v.width, v.height, v.user_id, s.allow_download
     FROM racingcoach."RaceDirectorShares" s JOIN racingcoach."RaceDirectorVideos" v ON v.id = s.video_id
     WHERE s.token = $1 AND v.status = 'ready' AND (s.expires_at IS NULL OR s.expires_at > now())`,
    [token]
  );
  return row && (await canUseRaceDirector(await getUserById(row.user_id))) ? row : null;
}
// opened: the link's page is being shown, which its owner sees counted
export async function readShared(token: string, opened = false): Promise<SharedVideo | null> {
  const row = await shared(token);
  if (row && opened) await query('UPDATE racingcoach."RaceDirectorShares" SET opened = opened + 1 WHERE token = $1', [token]);
  return row && { name: row.name, seconds: row.seconds, width: row.width, height: row.height, download: row.allow_download };
}
export async function sharedVideoUrl(token: string, download: boolean): Promise<string | null> {
  const row = await shared(token);
  if (!row || (download && !row.allow_download)) return null;
  return signed(row, download);
}

// ------------------------------------------------------------------------------------------------ Admins and jobs

export type VideoUsage = { videos: number; bytes: number; drivers: number; links: number; available: boolean };
export async function readVideoUsage(): Promise<VideoUsage> {
  await ensureUserSchema();
  const [row] = await query<Record<'videos' | 'bytes' | 'drivers' | 'links', string>>(
    `SELECT count(*) FILTER (WHERE status = 'ready') AS videos, COALESCE(sum(bytes), 0) AS bytes, count(DISTINCT user_id) AS drivers,
            (SELECT count(*) FROM racingcoach."RaceDirectorShares" WHERE expires_at IS NULL OR expires_at > now()) AS links
     FROM racingcoach."RaceDirectorVideos"`
  );
  return { videos: Number(row.videos), bytes: Number(row.bytes), drivers: Number(row.drivers), links: Number(row.links), available: videoStorage() !== null };
}

// Hourly: uploads nobody finished, links that have run out, and videos past the period an Admin set (none by default)
export async function sweepVideos(keepDays: number | null): Promise<number> {
  await ensureUserSchema();
  const stale = await query<Row>(`SELECT ${ROW} FROM racingcoach."RaceDirectorVideos" WHERE status = 'uploading' AND created_at < now() - make_interval(hours => $1) LIMIT 100`, [UPLOAD_HOURS]);
  let n = 0;
  for (const row of stale) if (await dropUpload(row)) n++;
  n += (await query('DELETE FROM racingcoach."RaceDirectorShares" WHERE expires_at <= now() RETURNING 1')).length;
  if (keepDays === null) return n;
  const old = await query(
    `DELETE FROM racingcoach."RaceDirectorVideos" WHERE id IN (
       SELECT id FROM racingcoach."RaceDirectorVideos" WHERE status = 'ready' AND uploaded_at < now() - make_interval(days => $1) ORDER BY uploaded_at LIMIT 200) RETURNING 1`,
    [keepDays]
  );
  return n + old.length;
}
