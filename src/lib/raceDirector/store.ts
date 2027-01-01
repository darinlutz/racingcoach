// AI Race Director's races on the server (docs/ai-race-director.md): the timeline chunks the collector uploads, the
// analysis that turns them into events, and the driver's own changes. Every function takes the signed-in user's (or the
// upload key's) ID and reads only their rows. Deterministic rules only: no AI call is made here.

import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type { PoolClient } from 'pg';
import { query, transaction } from '../db';
import { mapLimited, telemetryStore } from '../telemetryStorage';
import { raceTimelineObjectKey } from '../telemetryStorageRules';
import { PENDING_GRACE_SQL } from '../telemetryStorageSchema';
import { ownSessionLaps } from '../collectorLaps';
import { lapSamplesFromText } from '../lapData';
import { readLiveTrack } from '../trackOutlines';
import { findTrackByKey, readTracks } from '../tracks';
import type { Units } from '../units';
import { ensureUserSchema } from '../users';
import { detectRace } from './detect';
import { cleanText, customEvent, hasEdits, matchEvents, mergeEdits, viewEvent, type EventEdits, type StoredEvent, type ViewEvent } from './edits';
import { lapNumbers, raceGraphics, type FilmedScene, type GraphicsWords, type RaceGraphics } from './graphics';
import { buildRaceModel } from './raceModel';
import { buildStoryboard, cleanOptions, cleanScenes, optionsProblem, sceneProblem, totalSeconds, type HighlightOptions, type Scene, type Storyboard } from './highlights';
import { reviewable, reviewGraphics, reviewIncident } from './incidentReview';
import { contextFrom, type RaceMeta } from './schemas';
import { readRaceDirectorSettings } from './access';
import { tooLong } from './settings';
import { emptyTimeline, readChunk, TimelineFormatError, type Timeline } from './timelineFormat';
import { DETECTOR_VERSION, type EventType, type RaceContext, type RaceEvent, type RaceSummary } from './types';

export const RACE_LIMITS = {
  chunkBytes: 2 * 1024 * 1024, // compressed; the collector's are under 512 KB before compression
  chunkRawBytes: 4 * 1024 * 1024,
  chunks: 1000, // a 24-hour race is about 480
  raceBytes: 200 * 1024 * 1024,
  races: 1000,
  customEvents: 200,
  // Car samples one analysis reads into memory (about 24 bytes each)
  samples: 16_000_000,
} as const;

export type RaceStatus = 'recording' | 'analyzing' | 'ready' | 'failed';
export type RefusalReason = 'deleted' | 'notFound' | 'full' | 'tooLarge' | 'invalid' | 'chunksMissing' | 'videoTooLarge' | 'libraryFull' | 'unavailable' | 'recordingOff' | 'productionLimit' | 'videoTooLong' | 'videoTooSharp';
export class RaceRefusedError extends Error {
  readonly reason: RefusalReason;
  constructor(reason: RefusalReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (id: unknown): id is string => typeof id === 'string' && UUID.test(id);

// ------------------------------------------------------------------------------------------------ uploads

// The race the collector is recording, by its key: made on the first call and brought up to date by later ones (the
// field, the results). Answers its ID and the chunks already here
export async function beginRace(userId: number, meta: RaceMeta): Promise<{ raceId: string; have: { seq: number; sha256: string }[] }> {
  await ensureUserSchema();
  const settings = await readRaceDirectorSettings();
  return transaction(async (client) => {
    // One request at a time per driver, so two can't both make the race
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('race_director'), $1)`, [userId]);
    // A race analyzed from its replay was asked for by the driver, so one they deleted before may come back
    if (meta.source === 'replay') await client.query('DELETE FROM racingcoach."RaceDirectorDeleted" WHERE user_id = $1 AND race_key = $2', [userId, meta.raceKey]);
    const { rows: gone } = await client.query('SELECT 1 FROM racingcoach."RaceDirectorDeleted" WHERE user_id = $1 AND race_key = $2', [userId, meta.raceKey]);
    if (gone.length > 0) throw new RaceRefusedError('deleted', 'This race was deleted on RacingCoach.app');
    const { rows: existing } = await client.query<{ id: string; meta: RaceMeta }>('SELECT id, meta FROM racingcoach."RaceDirectorRaces" WHERE user_id = $1 AND race_key = $2', [userId, meta.raceKey]);
    let raceId = existing[0]?.id;
    // The race as it was recorded has more in it than its replay
    if (raceId && meta.source === 'replay' && existing[0].meta.source !== 'replay') throw new RaceRefusedError('invalid', 'This race already has its own timeline');
    if (!raceId) {
      // A race already begun goes on, and one the driver has analyzed from its replay isn't being recorded
      if (!settings.recording && meta.source !== 'replay') throw new RaceRefusedError('recordingOff', 'Recording races is turned off on RacingCoach.app');
      const { rows } = await client.query<{ races: number; bytes: string }>(
        `SELECT (SELECT count(*) FROM racingcoach."RaceDirectorRaces" WHERE user_id = $1)::int AS races,
                (SELECT COALESCE(sum(bytes), 0) FROM racingcoach."RaceDirectorChunks" WHERE user_id = $1) AS bytes`,
        [userId]
      );
      if (rows[0].races >= RACE_LIMITS.races || Number(rows[0].bytes) >= settings.timelineQuotaGb * 1e9)
        throw new RaceRefusedError('full', 'The race library is full: delete some races on RacingCoach.app');
      const { rows: made } = await client.query<{ id: string }>(
        `INSERT INTO racingcoach."RaceDirectorRaces" (user_id, race_key, simulator, subsession_id, session_num, started_at, meta)
         VALUES ($1, $2, $3, $4, $5, LEAST($6::timestamptz, now()), $7::jsonb) RETURNING id`,
        [userId, meta.raceKey, meta.simulator, meta.subSessionId || null, meta.sessionNum, meta.startedAt, JSON.stringify(meta)]
      );
      raceId = made[0].id;
    } else {
      await client.query('UPDATE racingcoach."RaceDirectorRaces" SET meta = $2::jsonb, updated_at = now() WHERE id = $1', [raceId, JSON.stringify(mergeMeta(existing[0].meta, meta))]);
    }
    const { rows: have } = await client.query<{ seq: number; sha256: string }>('SELECT seq, sha256 FROM racingcoach."RaceDirectorChunks" WHERE race_id = $1 ORDER BY seq', [raceId]);
    return { raceId, have };
  });
}

// The newest details win, but nothing already known is lost: a driver who has left is still in the race's events, and
// final results aren't replaced by provisional ones
export function mergeMeta(old: RaceMeta, now: RaceMeta): RaceMeta {
  const listed = new Set(now.drivers.map((d) => d.carIdx));
  const keepResults = now.results.length === 0 || (old.resultsOfficial && !now.resultsOfficial);
  return {
    ...now,
    startedAt: old.startedAt,
    drivers: [...now.drivers, ...old.drivers.filter((d) => !listed.has(d.carIdx))].slice(0, 128),
    grid: now.grid.length > 0 ? now.grid : old.grid,
    results: keepResults ? old.results : now.results,
    resultsOfficial: keepResults ? old.resultsOfficial : now.resultsOfficial,
    weather: now.weather ?? old.weather,
  };
}

export async function saveChunk(userId: number, raceId: string, seq: number, sha256: string, body: Buffer): Promise<{ stored: boolean }> {
  if (!Number.isInteger(seq) || seq < 1 || seq > RACE_LIMITS.chunks) throw new RaceRefusedError('invalid', 'Invalid chunk number');
  if (createHash('sha256').update(body).digest('hex') !== sha256) throw new RaceRefusedError('invalid', "The chunk doesn't match its checksum");
  let range: { fromMs: number; toMs: number; records: number };
  try {
    range = readChunk(gunzipSync(body, { maxOutputLength: RACE_LIMITS.chunkRawBytes }), emptyTimeline());
  } catch (error) {
    throw new RaceRefusedError('invalid', error instanceof TimelineFormatError ? error.message : 'The chunk could not be read');
  }
  if (range.records === 0) throw new RaceRefusedError('invalid', 'The chunk is empty');
  await ensureUserSchema();
  const [race] = await query<{ bytes: string; user_bytes: string; same: boolean }>(
    `SELECT (SELECT COALESCE(sum(bytes), 0) FROM racingcoach."RaceDirectorChunks" WHERE race_id = r.id AND seq <> $3) AS bytes,
            (SELECT COALESCE(sum(bytes), 0) FROM racingcoach."RaceDirectorChunks" WHERE user_id = r.user_id) AS user_bytes,
            EXISTS (SELECT 1 FROM racingcoach."RaceDirectorChunks" WHERE race_id = r.id AND seq = $3 AND sha256 = $4) AS same
     FROM racingcoach."RaceDirectorRaces" r WHERE r.id = $1 AND r.user_id = $2`,
    [raceId, userId, seq, sha256]
  );
  if (!race) throw new RaceRefusedError('notFound', 'No such race');
  if (race.same) return { stored: false };
  if (Number(race.bytes) + body.length > RACE_LIMITS.raceBytes) throw new RaceRefusedError('tooLarge', 'The race timeline is too large');
  if (Number(race.user_bytes) + body.length > (await readRaceDirectorSettings()).timelineQuotaGb * 1e9) throw new RaceRefusedError('full', 'The race library is full: delete some races on RacingCoach.app');

  // The bucket first, with a cleanup entry in case the row never commits; when that fails, the row itself holds it
  let object: { bucket: string; key: string } | null = null;
  const bucket = telemetryStore();
  if (bucket) {
    const key = raceTimelineObjectKey(userId, raceId, seq, sha256);
    try {
      await query(
        `INSERT INTO racingcoach."TelemetryObjectCleanup" (storage_provider, storage_bucket, storage_key, user_id, reason, not_before)
         VALUES ($1, $2, $3, $4, 'pending', now() + ${PENDING_GRACE_SQL})
         ON CONFLICT (storage_bucket, storage_key) DO UPDATE
           SET not_before = GREATEST(racingcoach."TelemetryObjectCleanup".not_before, now() + ${PENDING_GRACE_SQL})`,
        [bucket.provider, bucket.bucket, key, userId]
      );
      await bucket.putObject(key, body, { contentType: 'application/gzip', metadata: { kind: 'race-timeline', 'user-id': String(userId), sha256 } });
      object = { bucket: bucket.bucket, key };
    } catch (error) {
      console.error('Race timeline chunk not written to the telemetry bucket, kept in Postgres:', error instanceof Error ? error.message : error);
    }
  }
  await transaction(async (client) => {
    const { rows } = await client.query('SELECT 1 FROM racingcoach."RaceDirectorRaces" WHERE id = $1 AND user_id = $2 FOR UPDATE', [raceId, userId]);
    if (rows.length === 0) throw new RaceRefusedError('notFound', 'No such race');
    await client.query(
      `INSERT INTO racingcoach."RaceDirectorChunks" (race_id, seq, user_id, sha256, bytes, from_ms, to_ms, storage_provider, storage_bucket, storage_key, data)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (race_id, seq) DO UPDATE SET sha256 = EXCLUDED.sha256, bytes = EXCLUDED.bytes, from_ms = EXCLUDED.from_ms, to_ms = EXCLUDED.to_ms,
         storage_provider = EXCLUDED.storage_provider, storage_bucket = EXCLUDED.storage_bucket, storage_key = EXCLUDED.storage_key, data = EXCLUDED.data, uploaded_at = now()`,
      [raceId, seq, userId, sha256, body.length, range.fromMs, range.toMs, object ? 'r2' : 'postgres', object?.bucket ?? null, object?.key ?? null, object ? null : body]
    );
    if (object) await client.query(`DELETE FROM racingcoach."TelemetryObjectCleanup" WHERE storage_bucket = $1 AND storage_key = $2 AND reason = 'pending'`, [object.bucket, object.key]);
    await client.query(`UPDATE racingcoach."RaceDirectorRaces" SET updated_at = now() WHERE id = $1`, [raceId]);
  });
  return { stored: true };
}

export type RaceCounts = { events: number; overtakes: number; timesOvertaken: number; battles: number; incidents: number };

// Every chunk is up: analyzes the race. Again after a race carried on, or its results became final
export async function finalizeRace(userId: number, raceId: string, chunks: number, sawFinish: boolean): Promise<RaceCounts> {
  await ensureUserSchema();
  const [race] = await query<{ have: number }>(
    `SELECT (SELECT count(*) FROM racingcoach."RaceDirectorChunks" c WHERE c.race_id = r.id AND c.seq <= $3)::int AS have
     FROM racingcoach."RaceDirectorRaces" r WHERE r.id = $1 AND r.user_id = $2`,
    [raceId, userId, chunks]
  );
  if (!race) throw new RaceRefusedError('notFound', 'No such race');
  if (race.have < chunks) throw new RaceRefusedError('chunksMissing', `${chunks - race.have} chunks are missing`);
  await query('UPDATE racingcoach."RaceDirectorRaces" SET saw_finish = saw_finish OR $2 WHERE id = $1', [raceId, sawFinish]);
  const analyzed = await analyzeRace(userId, raceId);
  if (!analyzed) throw new RaceRefusedError('invalid', 'The race could not be analyzed');
  return analyzed;
}

// ------------------------------------------------------------------------------------------------ analysis

type ChunkRow = { seq: number; sha256: string; storage_provider: string; storage_bucket: string | null; storage_key: string | null; data: Buffer | null };

async function chunkBytes(chunk: ChunkRow): Promise<Buffer> {
  let body = chunk.data;
  if (chunk.storage_provider === 'r2') {
    const store = telemetryStore();
    if (!store || store.bucket !== chunk.storage_bucket) throw new Error('The telemetry bucket is not configured');
    body = await store.getObject(chunk.storage_key!, RACE_LIMITS.chunkBytes);
  }
  if (!body) throw new Error(`Chunk ${chunk.seq} is missing`);
  if (createHash('sha256').update(body).digest('hex') !== chunk.sha256) throw new Error(`Chunk ${chunk.seq} doesn't match its checksum`);
  return gunzipSync(body, { maxOutputLength: RACE_LIMITS.chunkRawBytes });
}

export async function readTimeline(raceId: string, fromMs = 0, toMs = Number.MAX_SAFE_INTEGER): Promise<Timeline> {
  const chunks = await query<ChunkRow>(
    `SELECT seq, sha256, storage_provider, storage_bucket, storage_key, data FROM racingcoach."RaceDirectorChunks"
     WHERE race_id = $1 AND to_ms >= $2 AND from_ms <= $3 ORDER BY seq`,
    [raceId, fromMs, toMs]
  );
  const timeline = emptyTimeline();
  // A few at a time, read in order
  for (let i = 0; i < chunks.length; i += 8) {
    for (const bytes of await mapLimited(chunks.slice(i, i + 8), 4, chunkBytes)) {
      readChunk(bytes, timeline);
      if (timeline.samples > RACE_LIMITS.samples) throw new RaceRefusedError('tooLarge', 'The race has too many samples to analyze');
    }
    // Lets other requests through between batches
    await new Promise((resolve) => setImmediate(resolve));
  }
  return timeline;
}

async function trackAreas(trackKey: string | null): Promise<RaceContext['areas']> {
  if (!trackKey) return [];
  const track = findTrackByKey(await readTracks(), trackKey);
  return (track?.areas ?? []).map((a) => ({ name: a.name, start: a.startPoint, end: a.endPoint }));
}

// One analysis at a time per server: the live pages share its processor
const globalForRaces = globalThis as typeof globalThis & { raceDirectorQueue?: Promise<unknown> };
export function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const next = (globalForRaces.raceDirectorQueue ?? Promise.resolve()).then(work, work);
  globalForRaces.raceDirectorQueue = next.catch(() => {});
  return next;
}

// Works out the race's events from its timeline and saves them, keeping the IDs and the driver's changes of the ones it
// had found before. Null when the race has nothing to analyze (its status says so)
export function analyzeRace(userId: number, raceId: string): Promise<RaceCounts | null> {
  return oneAtATime(async () => {
    const [race] = await query<{ meta: RaceMeta }>(
      `UPDATE racingcoach."RaceDirectorRaces" SET status = 'analyzing', status_detail = NULL, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING meta`,
      [raceId, userId]
    );
    if (!race) throw new RaceRefusedError('notFound', 'No such race');
    const fail = (detail: string) =>
      query(`UPDATE racingcoach."RaceDirectorRaces" SET status = 'failed', status_detail = $2, updated_at = now() WHERE id = $1`, [raceId, detail]);
    try {
      const timeline = await readTimeline(raceId);
      const started = performance.now();
      const found = detectRace(timeline, contextFrom(race.meta, await trackAreas(race.meta.trackKey)));
      const ms = Math.round(performance.now() - started);
      if (!found) {
        await fail('noSamples');
        return null;
      }
      await saveEvents(userId, raceId, found.events, found.summary, ms);
      return countsOf(found.events, found.summary);
    } catch (error) {
      await fail(error instanceof RaceRefusedError ? error.reason : 'error').catch(() => {});
      throw error;
    }
  });
}

const countsOf = (events: RaceEvent[], summary: RaceSummary): RaceCounts => ({
  events: events.length, overtakes: summary.overtakes, timesOvertaken: summary.overtaken, battles: summary.battles,
  incidents: events.filter((e) => e.involvesUser && (e.incidentPoints != null || ['offTrack', 'possibleSpin', 'possibleContact', 'possibleMultiCarIncident', 'stoppedOnTrack'].includes(e.type))).length,
});

async function saveEvents(userId: number, raceId: string, events: RaceEvent[], summary: RaceSummary, ms: number): Promise<void> {
  await transaction(async (client) => {
    await client.query('SELECT 1 FROM racingcoach."RaceDirectorRaces" WHERE id = $1 FOR UPDATE', [raceId]);
    const old = await readEvents(client, userId, raceId);
    const matches = matchEvents(old, events);
    const kept = new Set([...matches.values()].map((e) => e.id));
    const { rows: reviewed } = await client.query<{ event_id: string }>('SELECT event_id FROM racingcoach."RaceDirectorReviews" WHERE race_id = $1', [raceId]);
    const reviews = new Set(reviewed.map((r) => r.event_id));
    // One the driver changed, or had assessed, stays
    const theirs = (e: StoredEvent) => hasEdits(e.edits) || reviews.has(e.id);
    const lost = old.filter((e) => e.detected && !kept.has(e.id));
    await client.query('DELETE FROM racingcoach."RaceDirectorEvents" WHERE race_id = $1 AND id = ANY($2::uuid[])', [raceId, lost.filter((e) => !theirs(e)).map((e) => e.id)]);
    await client.query('UPDATE racingcoach."RaceDirectorEvents" SET gone = true, updated_at = now() WHERE race_id = $1 AND id = ANY($2::uuid[])', [raceId, lost.filter(theirs).map((e) => e.id)]);
    const rows = events.map((event, i) => ({ id: matches.get(i)?.id ?? null, t: event.t, detected: event }));
    for (let i = 0; i < rows.length; i += 500)
      await client.query(
        `INSERT INTO racingcoach."RaceDirectorEvents" (id, race_id, user_id, t, detected)
         SELECT COALESCE(x.id, gen_random_uuid()), $1, $2, x.t, x.detected
         FROM jsonb_to_recordset($3::jsonb) AS x(id UUID, t DOUBLE PRECISION, detected JSONB)
         ON CONFLICT (id) DO UPDATE SET t = EXCLUDED.t, detected = EXCLUDED.detected, gone = false, updated_at = now()`,
        [raceId, userId, JSON.stringify(rows.slice(i, i + 500))]
      );
    await client.query(
      `UPDATE racingcoach."RaceDirectorRaces" SET status = 'ready', status_detail = NULL, summary = $2::jsonb, detector_version = $3, analysis_ms = $4, analyzed_at = now(), updated_at = now() WHERE id = $1`,
      [raceId, JSON.stringify(summary), DETECTOR_VERSION, ms]
    );
  });
}

type EventRow = { id: string; detected: RaceEvent | null; custom: RaceEvent | null; edits: EventEdits; gone: boolean };
async function readEvents(client: Pick<PoolClient, 'query'>, userId: number, raceId: string): Promise<StoredEvent[]> {
  const { rows } = await client.query<EventRow>('SELECT id, detected, custom, edits, gone FROM racingcoach."RaceDirectorEvents" WHERE race_id = $1 AND user_id = $2 ORDER BY t, id', [raceId, userId]);
  return rows;
}
const plain = { query: async (sql: string, params?: unknown[]) => ({ rows: await query(sql, params) }) } as unknown as Pick<PoolClient, 'query'>;

// ------------------------------------------------------------------------------------------------ reading

export type ReplayMatch = { status: 'matched' | 'manual'; offsetSeconds: number; errorSeconds: number | null; at: string };

export type RaceListItem = {
  id: string; startedAt: string; fromReplay: boolean; track: string; trackConfig: string | null; car: string | null; carPath: string | null; series: number | null; official: boolean | null;
  start: number | null; finish: number | null; finishOfficial: boolean; overtakes: number | null; overtaken: number | null; incidents: number | null; battles: number | null;
  seconds: number | null; status: RaceStatus; statusDetail: string | null; sawFinish: boolean; outdated: boolean; storyboards: number;
  // Whether the collector has matched the race with a replay, by its IDs or by hand (docs/ai-race-director.md, Phase 2)
  replay: ReplayMatch['status'] | null;
};

type RaceRow = {
  id: string; started_at: Date; meta: RaceMeta; status: RaceStatus; status_detail: string | null; saw_finish: boolean; summary: RaceSummary | null; detector_version: number | null;
  analysis_ms: number | null; analyzed_at: Date | null; replay_match: ReplayMatch | null; storyboards: number; bytes: string; chunks: number;
};

function listItem(row: Omit<RaceRow, 'bytes' | 'chunks' | 'analysis_ms' | 'analyzed_at'>): RaceListItem {
  const { meta, summary } = row;
  return {
    id: row.id, startedAt: row.started_at.toISOString(), fromReplay: meta.source === 'replay', track: meta.track, trackConfig: meta.trackConfig, car: meta.car, carPath: meta.carPath, series: meta.seriesId, official: meta.official,
    start: summary?.gridPosition?.inClass ?? null, finish: summary?.finishPosition?.inClass ?? null, finishOfficial: summary?.finishOfficial ?? false,
    overtakes: summary?.overtakes ?? null, overtaken: summary?.overtaken ?? null, incidents: summary?.incidentPoints ?? null, battles: summary?.battles ?? null,
    seconds: summary?.green != null ? (summary.checkered ?? summary.to) - summary.green : null,
    status: row.status, statusDetail: row.status_detail, sawFinish: row.saw_finish, outdated: row.detector_version != null && row.detector_version < DETECTOR_VERSION, storyboards: row.storyboards, replay: row.replay_match?.status ?? null,
  };
}

export async function listRaces(userId: number, limit = 200): Promise<RaceListItem[]> {
  await ensureUserSchema();
  const rows = await query<RaceRow>(
    `SELECT id, started_at, meta - 'drivers' - 'grid' - 'results' AS meta, status, status_detail, saw_finish, summary - 'progress' AS summary, detector_version, replay_match,
            (SELECT count(*) FROM racingcoach."RaceDirectorProductions" p WHERE p.race_id = r.id)::int AS storyboards
     FROM racingcoach."RaceDirectorRaces" r WHERE user_id = $1 ORDER BY started_at DESC LIMIT $2`,
    [userId, limit]
  );
  return rows.map(listItem);
}

export type RaceDetails = {
  race: RaceListItem; meta: RaceMeta; summary: RaceSummary | null; events: ViewEvent[]; areas: RaceContext['areas'];
  analysis: { ms: number | null; at: string | null; bytes: number; chunks: number };
};

export async function readRace(userId: number, raceId: string): Promise<RaceDetails | null> {
  await ensureUserSchema();
  const [row] = await query<RaceRow>(
    `SELECT id, started_at, meta, status, status_detail, saw_finish, summary, detector_version, analysis_ms, analyzed_at, replay_match,
            (SELECT count(*) FROM racingcoach."RaceDirectorProductions" p WHERE p.race_id = r.id)::int AS storyboards,
            (SELECT COALESCE(sum(bytes), 0) FROM racingcoach."RaceDirectorChunks" c WHERE c.race_id = r.id) AS bytes,
            (SELECT count(*) FROM racingcoach."RaceDirectorChunks" c WHERE c.race_id = r.id)::int AS chunks
     FROM racingcoach."RaceDirectorRaces" r WHERE id = $1 AND user_id = $2`,
    [raceId, userId]
  );
  if (!row) return null;
  const [events, areas] = await Promise.all([readEvents(plain, userId, raceId), trackAreas(row.meta.trackKey)]);
  return {
    race: listItem(row), meta: row.meta, summary: row.summary, events: events.map(viewEvent).sort((a, b) => a.t - b.t), areas,
    analysis: { ms: row.analysis_ms, at: row.analyzed_at?.toISOString() ?? null, bytes: Number(row.bytes), chunks: row.chunks },
  };
}

export type FieldCar = { car: number; pct: number; position: number | null; classPosition: number | null; pit: boolean; offTrack: boolean };

// Where every car was at one moment, from the chunk that covers it
export async function readField(userId: number, raceId: string, t: number): Promise<FieldCar[] | null> {
  await ensureUserSchema();
  const [race] = await query('SELECT 1 FROM racingcoach."RaceDirectorRaces" WHERE id = $1 AND user_id = $2', [raceId, userId]);
  if (!race) return null;
  const ms = Math.round(t * 1000);
  const timeline = await readTimeline(raceId, ms - 3000, ms + 1000);
  const cars: FieldCar[] = [];
  for (const [car, track] of timeline.cars) {
    let at = -1;
    for (let i = 0; i < track.n && (track.t[i] <= ms || (at < 0 && track.t[i] <= ms + 250)); i++) at = i;
    if (at < 0 || !track.present(at) || ms - track.t[at] > 3000) continue;
    // On to the moment itself, between the two samples round it
    let pct = track.pct[at] / 1e6;
    const next = at + 1;
    if (next < track.n && track.present(next) && track.t[next] > track.t[at] && track.t[at] < ms) {
      let d = track.pct[next] / 1e6 - pct;
      if (d < -0.5) d += 1;
      if (Math.abs(d) < 0.1) pct = (pct + (d * (ms - track.t[at])) / (track.t[next] - track.t[at]) + 1) % 1;
    }
    cars.push({ car, pct, position: track.pos[at] || null, classPosition: track.classPos[at] || null, pit: track.pit(at), offTrack: track.surface(at) === 0 });
  }
  return cars;
}

// ------------------------------------------------------------------------------------------------ the collector's replays

export type CollectorRace = {
  id: string; startedAt: string; track: string; trackConfig: string | null; trackKey: string | null; car: string | null; subSessionId: number; sessionNum: number; trackLengthM: number | null;
  from: number | null; to: number | null; drivers: { carIdx: number; name: string; carNumber: string | null; customerId: number | null }[];
  events: number; overtakes: number | null; incidents: number | null; ready: boolean; fromReplay: boolean; replay: ReplayMatch | null;
};

// The driver's races as the collector matches an open replay with them: with subSessionId the ones of that iRacing
// session, else the latest offline ones
export async function racesForReplay(userId: number, subSessionId: number | null): Promise<CollectorRace[]> {
  await ensureUserSchema();
  const rows = await query<RaceRow & { events: number }>(
    `SELECT id, started_at, meta, status, summary - 'progress' AS summary, replay_match, (SELECT count(*) FROM racingcoach."RaceDirectorEvents" e WHERE e.race_id = r.id)::int AS events
     FROM racingcoach."RaceDirectorRaces" r WHERE user_id = $1 AND subsession_id IS NOT DISTINCT FROM $2::bigint ORDER BY started_at DESC LIMIT 40`,
    [userId, subSessionId]
  );
  return rows.map(({ meta, summary, ...row }) => ({
    id: row.id, startedAt: row.started_at.toISOString(), track: meta.track, trackConfig: meta.trackConfig, trackKey: meta.trackKey, car: meta.car, subSessionId: meta.subSessionId, sessionNum: meta.sessionNum,
    trackLengthM: meta.trackLengthM, from: summary?.from ?? null, to: summary?.to ?? null,
    drivers: meta.drivers.map((d) => ({ carIdx: d.carIdx, name: d.name, carNumber: d.carNumber, customerId: d.customerId })),
    events: row.events, overtakes: summary?.overtakes ?? null, incidents: summary?.incidentPoints ?? null, ready: row.status === 'ready', fromReplay: meta.source === 'replay', replay: row.replay_match,
  }));
}

export type CalibrationWindow = { at: number; from: number; step: number; cars: { car: number; pcts: number[] }[] };
const CALIBRATION = { half: 15, step: 0.25, shares: [0.15, 0.4, 0.65, 0.9] } as const;

// Where the cars were for half a minute round a few moments of the race, for the collector to find the replay's clock by
export async function readCalibration(userId: number, raceId: string): Promise<{ windows: CalibrationWindow[] } | null> {
  await ensureUserSchema();
  const [race] = await query<{ summary: RaceSummary | null }>(`SELECT summary - 'progress' AS summary FROM racingcoach."RaceDirectorRaces" WHERE id = $1 AND user_id = $2`, [raceId, userId]);
  if (!race) return null;
  if (!race.summary) return { windows: [] };
  const { summary } = race;
  const [start, end] = [summary.green ?? summary.from, summary.checkered ?? summary.to];
  const { half, step, shares } = CALIBRATION;
  const count = Math.round((2 * half) / step) + 1;
  const windows: CalibrationWindow[] = [];
  for (const share of shares) {
    const at = Math.round(start + (end - start) * share);
    const from = Math.max(0, at - half);
    const timeline = await readTimeline(raceId, (from - 3) * 1000, (at + half + 3) * 1000);
    const cars = [...timeline.cars].map(([car, track]) => {
      let i = 0;
      const pcts = Array.from({ length: count }, (_, k) => {
        const ms = (from + k * step) * 1000;
        while (i + 1 < track.n && track.t[i + 1] <= ms) i++;
        // Only between two samples close together: a gap in the timeline isn't guessed at
        if (i + 1 >= track.n || track.t[i] > ms || track.t[i + 1] - track.t[i] > 1500 || !track.present(i) || !track.present(i + 1) || track.pit(i)) return -1;
        let d = (track.pct[i + 1] - track.pct[i]) / 1e6;
        if (d < -0.5) d += 1;
        if (Math.abs(d) > 0.1) return -1;
        return Math.round((((track.pct[i] / 1e6 + (d * (ms - track.t[i])) / (track.t[i + 1] - track.t[i]) + 1) % 1) + Number.EPSILON) * 1e5) / 1e5;
      });
      return { car, pcts };
    });
    const moving = cars.filter((c) => c.pcts.some((p) => p >= 0));
    if (moving.length > 0) windows.push({ at, from, step, cars: moving });
  }
  return { windows };
}

// Scenes the collector can preview in the replay: the race's biggest moments, and each saved storyboard's. `name` says
// what an event type is called, in the driver's language
export type PreviewScene = Pick<Scene, 'id' | 'type' | 'start' | 'end' | 'car' | 'camera' | 'speed' | 'replay'> & { label: string };
export const MAX_MOMENTS = 60;
export async function readPreviewScenes(userId: number, raceId: string, name: (type: EventType) => string): Promise<{ moments: PreviewScene[]; storyboards: { id: string; name: string; scenes: PreviewScene[] }[] } | null> {
  const race = await readRace(userId, raceId);
  if (!race) return null;
  const drivers = new Map(race.meta.drivers.map((d) => [d.carIdx, d.name]));
  const label = (type: EventType, car: number | null) => (car != null && drivers.has(car) ? `${name(type)}: ${drivers.get(car)}` : name(type));
  const moments = race.events
    .filter((e) => !e.gone && e.edits.highlight !== 'exclude' && (e.edits.preferredCar ?? e.car) != null)
    .sort((a, b) => b.importance - a.importance)
    .slice(0, MAX_MOMENTS)
    .sort((a, b) => a.t - b.t)
    .map((e) => {
      const car = e.edits.preferredCar ?? e.car;
      return { id: e.id, type: e.type, start: e.clip.start, end: e.clip.end, car, camera: e.clip.camera, speed: 1, replay: false, label: label(e.type, car) };
    });
  const storyboards = (await listProductions(userId, raceId)).map((p) => ({
    id: p.id, name: p.name, scenes: p.scenes.map(({ id, type, start, end, car, camera, speed, replay }) => ({ id, type, start, end, car, camera, speed, replay, label: label(type, car) })),
  }));
  return { moments, storyboards };
}

// What the graphics of these scenes show (graphics.ts), from the whole race's timeline and the driver's own laps of it
// An incident's review, by its storyboard, also has what's drawn over its viewpoints (incidentReview.ts)
export async function readRaceGraphics(
  userId: number, raceId: string, scenes: FilmedScene[], storyboard: string | null,
  text: { words: GraphicsWords; names: (type: EventType) => string; angle: (scene: Scene, driver: string | null) => string; locale: string; units: Units }
): Promise<RaceGraphics | null> {
  const race = await readRace(userId, raceId);
  if (!race?.summary) return null;
  const { meta, summary, events, areas } = race;
  const track = meta.trackKey ? await readLiveTrack(meta.trackKey) : null;
  const board = storyboard && isUuid(storyboard) ? (await listProductions(userId, raceId)).find((p) => p.id === storyboard && p.options.preset === 'incidentReview') : undefined;
  const incident = board && events.find((e) => board.scenes.some((s) => s.events[0] === e.id) && reviewable(e));
  return oneAtATime(async () => {
    const timeline = await readTimeline(raceId);
    const model = buildRaceModel(timeline, contextFrom(meta, areas));
    if (!model) return null;
    const own = scenes.filter((s) => s.car === meta.playerCarIdx);
    const laps = meta.subSessionId > 0 ? await ownSessionLaps(userId, meta.subSessionId, meta.sessionNum, lapNumbers(timeline.cars.get(meta.playerCarIdx), own)) : [];
    const read = laps.map(lapSamplesFromText);
    const outline = track?.outline ?? null;
    const graphics = raceGraphics({ meta, summary, events, areas, timeline, model, outline, scenes, laps: read }, text);
    const review = incident && reviewIncident({ event: incident, meta, summary, timeline, laps: read, units: text.units, other: board!.scenes.find((s) => s.id === 'other')?.car });
    if (!review) return graphics;
    const names = new Map(graphics.cars.map((c) => [c.car, c.name]));
    const shown = board!.scenes.filter((s) => scenes.some((f) => f.id === s.id));
    return { ...graphics, review: reviewGraphics(review, outline, shown, { title: text.words.review, note: text.words.reviewNote, seconds: text.words.seconds, locale: text.locale, units: text.units, angle: (s) => text.angle(s, s.car === null ? null : (names.get(s.car) ?? null)) }) };
  });
}

export async function saveReplayMatch(userId: number, raceId: string, match: Omit<ReplayMatch, 'at'>): Promise<boolean> {
  await ensureUserSchema();
  const rows = await query('UPDATE racingcoach."RaceDirectorRaces" SET replay_match = $3::jsonb, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING id', [raceId, userId, JSON.stringify({ ...match, at: new Date().toISOString() })]);
  return rows.length > 0;
}

// ------------------------------------------------------------------------------------------------ the driver's changes

async function lockedEvent(client: PoolClient, userId: number, raceId: string, eventId: string): Promise<{ event: StoredEvent; meta: RaceMeta } | null> {
  const { rows } = await client.query<EventRow & { meta: RaceMeta }>(
    `SELECT e.id, e.detected, e.custom, e.edits, e.gone, r.meta FROM racingcoach."RaceDirectorEvents" e JOIN racingcoach."RaceDirectorRaces" r ON r.id = e.race_id
     WHERE e.id = $1 AND e.race_id = $2 AND e.user_id = $3 FOR UPDATE OF e`,
    [eventId, raceId, userId]
  );
  return rows[0] ? { event: rows[0], meta: rows[0].meta } : null;
}

export async function editEvent(userId: number, raceId: string, eventId: string, change: Record<string, unknown>): Promise<ViewEvent | null | { invalid: string }> {
  await ensureUserSchema();
  return transaction(async (client) => {
    const found = await lockedEvent(client, userId, raceId, eventId);
    if (!found) return null;
    const edits = mergeEdits(found.event, change, new Set(found.meta.drivers.map((d) => d.carIdx)));
    if (typeof edits === 'string') return { invalid: edits };
    await client.query('UPDATE racingcoach."RaceDirectorEvents" SET edits = $2::jsonb, updated_at = now() WHERE id = $1', [eventId, JSON.stringify(edits)]);
    return viewEvent({ ...found.event, edits });
  });
}

export async function addEvent(
  userId: number, raceId: string, input: { type: EventType; t: number; start: number; end: number; car: number | null; notes?: string }
): Promise<ViewEvent | null | { invalid: string }> {
  await ensureUserSchema();
  const [race] = await query<{ meta: RaceMeta; summary: RaceSummary | null; own: number }>(
    `SELECT meta, summary - 'progress' AS summary, (SELECT count(*) FROM racingcoach."RaceDirectorEvents" e WHERE e.race_id = r.id AND e.custom IS NOT NULL)::int AS own
     FROM racingcoach."RaceDirectorRaces" r WHERE id = $1 AND user_id = $2`,
    [raceId, userId]
  );
  if (!race) return null;
  if (race.own >= RACE_LIMITS.customEvents) return { invalid: 'limit' };
  if (input.car !== null && !race.meta.drivers.some((d) => d.carIdx === input.car)) return { invalid: 'car' };
  if (!race.summary || input.t < race.summary.from - 60 || input.t > race.summary.to + 60) return { invalid: 't' };
  const where = input.car === null ? null : ((await readField(userId, raceId, input.t).catch(() => null))?.find((c) => c.car === input.car) ?? null);
  const event = customEvent({ ...input, lap: null, pct: where?.pct ?? null, isUser: input.car !== null && input.car === race.meta.playerCarIdx });
  const stored: StoredEvent = { id: '', detected: null, custom: event, edits: {}, gone: false };
  const edits = mergeEdits(stored, input.notes ? { notes: input.notes } : {}, new Set());
  if (typeof edits === 'string') return { invalid: edits };
  const [row] = await query<{ id: string }>(
    'INSERT INTO racingcoach."RaceDirectorEvents" (race_id, user_id, t, custom, edits) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb) RETURNING id',
    [raceId, userId, event.t, JSON.stringify(event), JSON.stringify(edits)]
  );
  return viewEvent({ ...stored, id: row.id, edits });
}

// Only an event the driver added; a detected one is excluded from highlights or marked wrong instead
export async function removeEvent(userId: number, raceId: string, eventId: string): Promise<boolean> {
  await ensureUserSchema();
  const rows = await query('DELETE FROM racingcoach."RaceDirectorEvents" WHERE id = $1 AND race_id = $2 AND user_id = $3 AND (custom IS NOT NULL OR gone) RETURNING 1', [eventId, raceId, userId]);
  return rows.length > 0;
}

// Deletes the race, its timeline and everything made from it, for good. The files' deletion is queued by the triggers
export async function deleteRace(userId: number, raceId: string): Promise<boolean> {
  await ensureUserSchema();
  return transaction(async (client) => {
    const { rows } = await client.query<{ race_key: string }>('DELETE FROM racingcoach."RaceDirectorRaces" WHERE id = $1 AND user_id = $2 RETURNING race_key', [raceId, userId]);
    if (rows.length === 0) return false;
    await client.query('INSERT INTO racingcoach."RaceDirectorDeleted" (user_id, race_key) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, rows[0].race_key]);
    return true;
  });
}

// ------------------------------------------------------------------------------------------------ storyboards

export type Production = { id: string; name: string; options: HighlightOptions; scenes: Scene[]; revision: number; createdAt: string; updatedAt: string };
type ProductionRow = { id: string; name: string; options: HighlightOptions; scenes: Scene[]; revision: number; created_at: Date; updated_at: Date };
const production = (row: ProductionRow): Production => ({
  id: row.id, name: row.name, options: row.options, scenes: row.scenes, revision: row.revision, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
});
export const MAX_PRODUCTIONS = 30; // a race
const COLUMNS = 'id, name, options, scenes, revision, created_at, updated_at';

export async function listProductions(userId: number, raceId: string): Promise<Production[]> {
  await ensureUserSchema();
  return (await query<ProductionRow>(`SELECT ${COLUMNS} FROM racingcoach."RaceDirectorProductions" WHERE race_id = $1 AND user_id = $2 ORDER BY created_at DESC`, [raceId, userId])).map(production);
}

// What an automatic storyboard with these options would be, saved only when the driver saves it
export async function planHighlights(userId: number, raceId: string, options: unknown): Promise<Storyboard | null | { invalid: string }> {
  const race = await readRace(userId, raceId);
  if (!race) return null;
  if (!race.summary) return { invalid: 'notReady' };
  const invalid = optionsProblem(options, { cars: new Set(race.meta.drivers.map((d) => d.carIdx)), classes: new Set(race.meta.drivers.map((d) => d.classId)) });
  if (invalid) return { invalid };
  if (tooLong((options as HighlightOptions).targetSeconds, await readRaceDirectorSettings())) return { invalid: 'tooLong' };
  if ((options as HighlightOptions).preset === 'incidentReview') return { invalid: 'preset' }; // planned from its incident instead
  return buildStoryboard(race.events, { drivers: race.meta.drivers, playerCarIdx: race.meta.playerCarIdx >= 0 ? race.meta.playerCarIdx : null, summary: race.summary }, cleanOptions(options as HighlightOptions));
}

export async function saveProduction(
  userId: number, raceId: string, input: { id: string | null; name: unknown; options: unknown; scenes: unknown; revision: unknown }
): Promise<Production | null | { invalid: string } | 'stale'> {
  const race = await readRace(userId, raceId);
  if (!race) return null;
  if (!race.summary) return { invalid: 'notReady' };
  const cars = new Set(race.meta.drivers.map((d) => d.carIdx));
  const name = typeof input.name === 'string' ? cleanText(input.name, 120) : '';
  if (!name) return { invalid: 'name' };
  const invalid = optionsProblem(input.options, { cars, classes: new Set(race.meta.drivers.map((d) => d.classId)) })
    ?? sceneProblem(input.scenes, { cars, from: race.summary.from, to: race.summary.to, events: new Set(race.events.map((e) => e.id)) });
  if (invalid) return { invalid };
  if (tooLong(totalSeconds(input.scenes as Scene[]), await readRaceDirectorSettings())) return { invalid: 'tooLong' };
  const options = cleanOptions(input.options as HighlightOptions);
  const values = [raceId, userId, name, options.preset, JSON.stringify(options), JSON.stringify(cleanScenes(input.scenes as Scene[]))];
  if (input.id === null) {
    const [row] = await query<ProductionRow>(
      `INSERT INTO racingcoach."RaceDirectorProductions" (race_id, user_id, name, preset, options, scenes)
       SELECT $1, $2, $3, $4, $5::jsonb, $6::jsonb
       WHERE (SELECT count(*) FROM racingcoach."RaceDirectorProductions" WHERE race_id = $1) < ${MAX_PRODUCTIONS} RETURNING ${COLUMNS}`,
      values
    );
    return row ? production(row) : { invalid: 'limit' };
  }
  const [row] = await query<ProductionRow>(
    `UPDATE racingcoach."RaceDirectorProductions" SET name = $3, preset = $4, options = $5::jsonb, scenes = $6::jsonb, revision = revision + 1, updated_at = now()
     WHERE id = $7 AND race_id = $1 AND user_id = $2 AND revision = $8 RETURNING ${COLUMNS}`,
    [...values, input.id, Number.isInteger(input.revision) ? input.revision : -1]
  );
  if (row) return production(row);
  const [there] = await query('SELECT 1 FROM racingcoach."RaceDirectorProductions" WHERE id = $1 AND race_id = $2 AND user_id = $3', [input.id, raceId, userId]);
  return there ? 'stale' : null;
}

export async function deleteProduction(userId: number, raceId: string, id: string): Promise<boolean> {
  await ensureUserSchema();
  return (await query('DELETE FROM racingcoach."RaceDirectorProductions" WHERE id = $1 AND race_id = $2 AND user_id = $3 RETURNING 1', [id, raceId, userId])).length > 0;
}

// ------------------------------------------------------------------------------------------------ Admins and jobs

export type RaceDirectorUsage = { races: number; drivers: number; bytes: number; ready: number; failed: number; events: number; averageMs: number | null; slowestMs: number | null };
export async function readUsage(): Promise<RaceDirectorUsage> {
  await ensureUserSchema();
  const [row] = await query<Record<keyof RaceDirectorUsage, string | null>>(
    `SELECT count(*) AS races, count(DISTINCT user_id) AS drivers, (SELECT COALESCE(sum(bytes), 0) FROM racingcoach."RaceDirectorChunks") AS bytes,
            count(*) FILTER (WHERE status = 'ready') AS ready, count(*) FILTER (WHERE status = 'failed') AS failed,
            (SELECT count(*) FROM racingcoach."RaceDirectorEvents") AS events, round(avg(analysis_ms)) AS "averageMs", max(analysis_ms) AS "slowestMs"
     FROM racingcoach."RaceDirectorRaces"`
  );
  const n = (value: string | null) => (value === null ? null : Number(value));
  return {
    races: Number(row.races), drivers: Number(row.drivers), bytes: Number(row.bytes), ready: Number(row.ready), failed: Number(row.failed), events: Number(row.events),
    averageMs: n(row.averageMs), slowestMs: n(row.slowestMs),
  };
}

// Races past the period an Admin set (none by default), oldest first, a batch an hour
export async function purgeOldRaces(retentionDays: number | null): Promise<number> {
  if (retentionDays === null) return 0;
  await ensureUserSchema();
  const rows = await query(
    `WITH old AS (
       DELETE FROM racingcoach."RaceDirectorRaces" WHERE id IN (
         SELECT id FROM racingcoach."RaceDirectorRaces" WHERE started_at < now() - make_interval(days => $1) ORDER BY started_at LIMIT 200
       ) RETURNING user_id, race_key
     )
     INSERT INTO racingcoach."RaceDirectorDeleted" (user_id, race_key) SELECT user_id, race_key FROM old ON CONFLICT DO NOTHING RETURNING 1`,
    [retentionDays]
  );
  return rows.length;
}
