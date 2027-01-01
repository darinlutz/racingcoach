// A highlight video's commentary on the server (docs/ai-race-director.md, Commentary): the script of a saved storyboard,
// writing it with the Race Announcers, and each line spoken in the driver's own announcer voices, measured, kept
// privately and reused. Every function takes the signed-in user's (or the upload key's) ID and reads only their rows.

import { createHash } from 'node:crypto';
import { baseName } from '../broadcastValidation';
import { getCoachVoice, speaksElevenLabs, spokenText, synthesizeSpeech, withPronunciations, type CoachVoice } from '../coachVoice';
import { query, transaction } from '../db';
import { elevenLabsModel, elevenLabsVoiceId } from '../elevenLabs';
import { isLanguage, type Language } from '../i18n/languages';
import { ANNOUNCER_ROLES, getNamePronunciation, getRaceAnnouncerSettings, namePronunciations, type RaceAnnouncerSettings } from '../raceAnnouncer';
import { reporterNameFor } from '../reporter/store';
import { canUseVoiceAi } from '../roles';
import { getEnableAiFeatures } from '../siteSettings';
import { mapLimited, telemetryStore } from '../telemetryStorage';
import { raceCommentaryObjectKey } from '../telemetryStorageRules';
import { PENDING_GRACE_SQL } from '../telemetryStorageSchema';
import { ensureUserSchema, type User } from '../users';
import { mp3DurationMs } from '../visualCoaching/narration';
import { MAX_SEGMENTS, mergeSegments, placeScript, sceneKey, SCENES_A_CALL, type Segment } from './commentary';
import { writeCommentary } from './commentaryWriter';
import { readRaceDirectorSettings } from './access';
import { listProductions, readRace, type Production } from './store';

const MAX_CLIP_BYTES = 2 * 1024 * 1024;
const CONCURRENCY = 3;
export const CLIPS_A_CALL = 8;
const UNUSED_CLIP_DAYS = 30;

type Script = { enabled: boolean; color: boolean; reporter: boolean; language: Language; segments: Segment[]; revision: number };
type ScriptRow = Omit<Script, 'language'> & { language: string };
const COLUMNS = 'enabled, color, reporter, language, segments, revision';

export type CommentaryView = Script & {
  written: boolean;
  // Why no line can be written or spoken now, if so. What's there can still be read, edited and turned off
  unavailable: 'aiOff' | 'membership' | 'commentaryOff' | null;
  // An Admin has turned the voices off: lines can still be written, and voices already made are used
  voicesOff: boolean;
  reporterName: string | null;
  voices: Record<string, { id: string; seconds: number }>; // the made clips, by line
};

export async function commentaryUnavailable(user: User): Promise<CommentaryView['unavailable']> {
  return !(await getEnableAiFeatures()) ? 'aiOff' : !(await readRaceDirectorSettings()).commentary ? 'commentaryOff' : canUseVoiceAi(user) ? null : 'membership';
}

async function readScript(userId: number, productionId: string, language: Language): Promise<Script & { written: boolean }> {
  const [row] = await query<ScriptRow>(`SELECT ${COLUMNS} FROM racingcoach."RaceDirectorScripts" WHERE production_id = $1 AND user_id = $2`, [productionId, userId]);
  if (!row) return { enabled: true, color: true, reporter: true, language, segments: [], revision: 0, written: false };
  return { ...row, language: isLanguage(row.language) ? row.language : language, written: true };
}

const productionOf = async (userId: number, raceId: string, id: string): Promise<Production | null> => (await listProductions(userId, raceId)).find((p) => p.id === id) ?? null;

export async function readCommentary(user: User, raceId: string, productionId: string, language: Language): Promise<CommentaryView | null> {
  const production = await productionOf(user.id, raceId, productionId);
  if (!production) return null;
  const script = await readScript(user.id, productionId, language);
  const clips = script.segments.length ? await planClips(user.id, raceId, script) : [];
  return {
    ...script, unavailable: await commentaryUnavailable(user), voicesOff: (await readRaceDirectorSettings()).voices === 'off', reporterName: await reporterNameFor(user),
    voices: Object.fromEntries(clips.flatMap((c) => (c.made ? [[c.segment.id, { id: c.made.id, seconds: c.made.ms / 1000 }]] : []))),
  };
}

// Saves the driver's changes; 'stale' when it changed somewhere else since that revision
export async function saveCommentary(
  user: User, raceId: string, productionId: string, language: Language, input: { segments?: unknown; enabled?: unknown; color?: unknown; reporter?: unknown; revision?: unknown }
): Promise<CommentaryView | null | 'stale' | { invalid: string }> {
  const production = await productionOf(user.id, raceId, productionId);
  if (!production) return null;
  for (const key of ['enabled', 'color', 'reporter'] as const) if (typeof input[key] !== 'boolean') return { invalid: key };
  const script = await readScript(user.id, productionId, language);
  const segments = mergeSegments(input.segments, script.segments, production.scenes);
  if (typeof segments === 'string') return { invalid: segments };
  const [saved] = await query(
    `INSERT INTO racingcoach."RaceDirectorScripts" (production_id, user_id, enabled, color, reporter, language, segments) SELECT $1, $2, $3, $4, $5, $6, $7::jsonb WHERE $8 = 0
     ON CONFLICT (production_id) DO NOTHING RETURNING 1`,
    [productionId, user.id, input.enabled, input.color, input.reporter, script.language, JSON.stringify(segments), script.written ? 1 : 0]
  );
  if (!saved) {
    const [changed] = await query(
      `UPDATE racingcoach."RaceDirectorScripts" SET enabled = $3, color = $4, reporter = $5, segments = $6::jsonb, revision = revision + 1, updated_at = now()
       WHERE production_id = $1 AND user_id = $2 AND revision = $7 RETURNING 1`,
      [productionId, user.id, input.enabled, input.color, input.reporter, JSON.stringify(segments), Number.isInteger(input.revision) ? input.revision : -1]
    );
    if (!changed) return 'stale';
  }
  return readCommentary(user, raceId, productionId, language);
}

export type WriteRequest = { scenes: string[]; line: string | null; seconds: number | null; fresh: boolean };
export function writeRequest(body: Record<string, unknown> | null): WriteRequest | null {
  const line = typeof body?.line === 'string' ? body.line : null;
  const scenes = Array.isArray(body?.scenes) && body.scenes.every((s) => typeof s === 'string') ? [...new Set(body.scenes as string[])] : [];
  if (line === null && (scenes.length === 0 || scenes.length > SCENES_A_CALL)) return null;
  const seconds = typeof body?.seconds === 'number' && body.seconds >= 1.5 && body.seconds <= 30 ? body.seconds : null;
  return { scenes, line, seconds, fresh: line === null && body?.fresh === true };
}

// Writes some scenes' lines, or one line again, in place of what they had. fresh starts the script over, in the driver's
// language as it is now; until then a script keeps the one it was written in
export async function writeLines(user: User, raceId: string, productionId: string, language: Language, what: WriteRequest): Promise<CommentaryView | null | { invalid: string } | { failed: true }> {
  const [race, production] = await Promise.all([readRace(user.id, raceId), productionOf(user.id, raceId, productionId)]);
  if (!race || !production) return null;
  if (!race.summary) return { invalid: 'notReady' };
  const script = await readScript(user.id, productionId, language);
  const only = what.line === null ? null : (script.segments.find((s) => s.id === what.line) ?? null);
  if (what.line !== null && !only) return { invalid: 'line' };
  const write = new Set(only ? [only.scene] : what.scenes);
  if ([...write].some((id) => !production.scenes.some((s) => s.id === id))) return { invalid: 'scene' };
  const spoken = what.fresh ? language : script.language;
  const settings = await getRaceAnnouncerSettings(user.id);
  const reporterName = await reporterNameFor(user);
  const { segments, dropped } = await writeCommentary({
    race: { meta: race.meta, summary: race.summary, events: race.events }, scenes: production.scenes, write, only, onlySeconds: what.seconds ?? (only ? Math.max(3, only.text.split(/\s+/).length / 2.4) : 0),
    existing: what.fresh ? [] : script.segments, about: production.options.driver ?? (race.meta.playerCarIdx >= 0 ? race.meta.playerCarIdx : null), voices: { color: script.color, reporter: script.reporter ? reporterName : null },
    instructions: settings.instructions, language: spoken,
  });
  if (dropped.length > 0) console.warn(`AI Race Director commentary: ${dropped.length} line(s) left out: ${dropped.join('; ').slice(0, 500)}`);
  if (only && segments.length === 0) return { failed: true };
  await transaction(async (client) => {
    await client.query(
      `INSERT INTO racingcoach."RaceDirectorScripts" (production_id, user_id, language) VALUES ($1, $2, $3) ON CONFLICT (production_id) DO NOTHING`,
      [productionId, user.id, spoken]
    );
    const { rows } = await client.query<ScriptRow>(`SELECT ${COLUMNS} FROM racingcoach."RaceDirectorScripts" WHERE production_id = $1 AND user_id = $2 FOR UPDATE`, [productionId, user.id]);
    const old = what.fresh ? [] : rows[0].segments;
    let next: Segment[];
    if (only) next = old.map((s) => (s.id === only.id ? segments[0] : s));
    else {
      const kept = old.filter((s) => !write.has(s.scene));
      const taken = new Set(kept.map((s) => s.id));
      let n = 0;
      for (const s of segments) {
        do s.id = `${s.scene}-${++n}`.slice(-60);
        while (taken.has(s.id));
        taken.add(s.id);
      }
      next = [...kept, ...segments].slice(0, MAX_SEGMENTS);
    }
    await client.query(
      `UPDATE racingcoach."RaceDirectorScripts" SET segments = $3::jsonb, language = $4, revision = revision + 1, updated_at = now() WHERE production_id = $1 AND user_id = $2`,
      [productionId, user.id, JSON.stringify(next), spoken]
    );
  });
  return readCommentary(user, raceId, productionId, language);
}

export async function deleteCommentary(userId: number, productionId: string): Promise<boolean> {
  await ensureUserSchema();
  return (await query('DELETE FROM racingcoach."RaceDirectorScripts" WHERE production_id = $1 AND user_id = $2 RETURNING 1', [productionId, userId])).length > 0;
}

// ------------------------------------------------------------------------------------------------ the voices

type Clip = { segment: Segment; hash: string; spoken: string; voice: CoachVoice; provider: 'elevenlabs' | 'chirp' | 'openai'; accent: 'latinAmerica' | 'spain'; language: Language; made: { id: string; ms: number } | null };

const voiceFor = (settings: RaceAnnouncerSettings, speaker: Segment['speaker']) => ({ lead: settings.leadVoice, color: settings.colorVoice, reporter: settings.reporterVoice })[speaker];

async function planClips(userId: number, raceId: string, script: Script): Promise<Clip[]> {
  const [{ voices }, settings, { spanishAccent }, pronunciation, [race]] = await Promise.all([
    readRaceDirectorSettings(), getRaceAnnouncerSettings(userId), getCoachVoice(userId), getNamePronunciation(userId),
    query<{ driver: string | null; name: string }>(
      `SELECT r.meta->>'driverName' AS driver, u.user_name AS name
       FROM racingcoach."RaceDirectorRaces" r JOIN racingcoach."Users" u ON u.id = r.user_id WHERE r.id = $1 AND r.user_id = $2`,
      [raceId, userId]
    ),
  ]);
  const names = namePronunciations([baseName(race?.driver ?? ''), race?.name ?? ''], pronunciation);
  const clips = script.segments.map((segment): Clip => {
    const role = ANNOUNCER_ROLES[segment.speaker];
    const chosen = voiceFor(settings, segment.speaker);
    const picked = voices === 'standard' && chosen === 'ElevenLabs' ? 'Charon' : chosen;
    const eleven = speaksElevenLabs(picked, role, script.language, spanishAccent);
    const provider = eleven ? 'elevenlabs' : process.env.GOOGLE_TTS_API_KEY ? 'chirp' : 'openai';
    // synthesizeSpeech speaks an ElevenLabs choice that isn't set up as Charon (its default)
    const voice: CoachVoice = picked === 'ElevenLabs' && !eleven ? 'Charon' : picked;
    const spoken = withPronunciations(segment.spoken ?? segment.text, names);
    const identity = [
      'v1', provider, eleven ? elevenLabsVoiceId(role, script.language, spanishAccent) : provider === 'openai' ? role : voice, eleven ? elevenLabsModel() : '', script.language, spanishAccent,
      // Chirp has no delivery, so the same words sound the same at every intensity
      provider === 'chirp' ? '' : segment.intensity, spokenText(spoken, script.language),
    ];
    return { segment, spoken, voice, provider, accent: spanishAccent, language: script.language, hash: createHash('sha256').update(JSON.stringify(identity)).digest('hex'), made: null };
  });
  if (clips.length > 0) {
    const rows = await query<{ id: string; content_hash: string; duration_ms: number }>(
      'UPDATE racingcoach."RaceDirectorSpeech" SET last_used_at = now() WHERE race_id = $1 AND user_id = $2 AND content_hash = ANY($3::text[]) RETURNING id, content_hash, duration_ms',
      [raceId, userId, clips.map((c) => c.hash)]
    );
    const made = new Map(rows.map((r) => [r.content_hash, { id: r.id, ms: r.duration_ms }]));
    for (const clip of clips) clip.made = made.get(clip.hash) ?? null;
  }
  return clips;
}

// The clips a script still needs: of lines that will be in the video, each once
export async function missingClips(user: User, raceId: string, productionId: string, language: Language): Promise<{ missing: Clip[] } | null> {
  const production = await productionOf(user.id, raceId, productionId);
  if (!production) return null;
  const script = await readScript(user.id, productionId, language);
  const keys = new Map(production.scenes.map((s) => [s.id, sceneKey(s)]));
  const seen = new Set<string>();
  const missing = (await planClips(user.id, raceId, script)).filter((c) => !c.made && keys.get(c.segment.scene) === c.segment.key && !seen.has(c.hash) && seen.add(c.hash));
  return { missing };
}

export async function makeClips(userId: number, raceId: string, clips: Clip[]): Promise<number> {
  let made = 0;
  await mapLimited(clips, CONCURRENCY, async (clip) => {
    try {
      const audio = await synthesizeSpeech(clip.spoken, clip.voice, clip.language, clip.accent, ANNOUNCER_ROLES[clip.segment.speaker], 'mp3', clip.segment.intensity);
      const ms = audio.length > 0 && audio.length <= MAX_CLIP_BYTES ? mp3DurationMs(audio) : null;
      if (!ms) throw new Error(`a ${clip.provider} clip couldn't be measured`);
      await storeClip(userId, raceId, clip, audio, ms);
      made++;
    } catch (error) {
      console.error('AI Race Director commentary clip failed:', error instanceof Error ? error.message : error);
    }
  });
  // Lines since rewritten: their voices can be made again
  await query('DELETE FROM racingcoach."RaceDirectorSpeech" WHERE race_id = $1 AND user_id = $2 AND last_used_at < now() - make_interval(days => $3)', [raceId, userId, UNUSED_CLIP_DAYS]);
  return made;
}

async function storeClip(userId: number, raceId: string, clip: Clip, audio: Buffer, ms: number): Promise<void> {
  const store = telemetryStore();
  let key: string | null = null;
  if (store) {
    key = raceCommentaryObjectKey(userId, raceId, clip.hash);
    // First an entry that deletes the object, should its row never be saved
    await query(
      `INSERT INTO racingcoach."TelemetryObjectCleanup" (storage_provider, storage_bucket, storage_key, user_id, reason, not_before)
       VALUES ($1, $2, $3, $4, 'pending', now() + ${PENDING_GRACE_SQL})
       ON CONFLICT (storage_bucket, storage_key) DO UPDATE SET not_before = GREATEST(racingcoach."TelemetryObjectCleanup".not_before, now() + ${PENDING_GRACE_SQL})`,
      [store.provider, store.bucket, key, userId]
    );
    try {
      await store.putObject(key, audio, { contentType: 'audio/mpeg', metadata: { kind: 'race-director-commentary', 'user-id': String(userId) } });
    } catch (error) {
      console.error('AI Race Director commentary: the bucket failed, keeping the clip in Postgres:', error instanceof Error ? error.message : error);
      key = null;
    }
  }
  await transaction(async (client) => {
    await client.query(
      `INSERT INTO racingcoach."RaceDirectorSpeech" (race_id, user_id, content_hash, provider, duration_ms, bytes, storage_provider, storage_bucket, storage_key, audio)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (race_id, content_hash) DO UPDATE SET last_used_at = now()`,
      [raceId, userId, clip.hash, clip.provider, ms, audio.length, key ? 'r2' : 'postgres', key ? store!.bucket : null, key, key ? null : audio]
    );
    if (key) await client.query(`DELETE FROM racingcoach."TelemetryObjectCleanup" WHERE storage_bucket = $1 AND storage_key = $2 AND reason = 'pending'`, [store!.bucket, key]);
  });
}

// One clip's MP3, for its owner only
export async function readClip(userId: number, id: string): Promise<Buffer | null> {
  await ensureUserSchema();
  const [row] = await query<{ storage_provider: string; storage_bucket: string | null; storage_key: string | null; audio: Buffer | null }>(
    'SELECT storage_provider, storage_bucket, storage_key, audio FROM racingcoach."RaceDirectorSpeech" WHERE id = $1 AND user_id = $2', [id, userId]
  );
  if (!row) return null;
  if (row.storage_provider === 'postgres') return row.audio;
  const store = telemetryStore();
  if (!store || store.bucket !== row.storage_bucket || !row.storage_key) return null;
  return store.getObject(row.storage_key, MAX_CLIP_BYTES);
}

// ------------------------------------------------------------------------------------------------ for the collector

export type VideoCommentary = { clips: { id: string; scene: string; at: number; seconds: number }[]; missing: number };

// What a storyboard's video has to say, placed by the voices' real lengths. missing counts the lines without a voice yet,
// or that don't fit. null without commentary, or with it turned off
export async function videoCommentary(userId: number, raceId: string, language: Language): Promise<Map<string, VideoCommentary>> {
  const out = new Map<string, VideoCommentary>();
  if (!(await getEnableAiFeatures()) || !(await readRaceDirectorSettings()).commentary) return out;
  for (const production of await listProductions(userId, raceId)) {
    const script = await readScript(userId, production.id, language);
    if (!script.enabled || script.segments.length === 0) continue;
    const made = new Map((await planClips(userId, raceId, script)).flatMap((c) => (c.made ? [[c.segment.id, c.made] as const] : [])));
    const placed = placeScript(production.scenes, script.segments.filter((s) => made.has(s.id)), new Map([...made].map(([id, m]) => [id, m.ms / 1000])));
    const fit = placed.filter((p) => p.problem === null);
    out.set(production.id, {
      clips: fit.map((p) => ({ id: made.get(p.id)!.id, scene: p.scene, at: p.at, seconds: Math.round(p.seconds * 1000) / 1000 })), missing: script.segments.length - fit.length,
    });
  }
  return out;
}
