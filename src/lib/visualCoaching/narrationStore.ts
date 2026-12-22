// Narrated lessons on the server (docs/visual-coaching.md, Phase 4): each narration segment of a lesson spoken in the
// driver's own coach voice (the In-Car AI Coach's, the one voice of the RacingCoach Coach and Race Engineer, with its
// pronunciations, in the lesson's language), measured, stored privately and reused, then the lesson retimed to the
// real audio. The text always comes from a lesson the server rebuilt itself, never from the request, so nothing but a
// validated lesson's own captions is ever synthesized.
//
// ElevenLabs (the RaceCoach voice, Gold members and Admins) gives a character alignment, so captions follow the words
// as said (alignment 'measured'); Chirp and the OpenAI fallback give none, so their word timing is spread over the
// clip and labelled 'estimated'. Either way the clip's duration is measured from its MP3 frames (mp3DurationMs), and a
// clip that can't be measured isn't used: that segment plays as captions only.

import { createHash } from 'node:crypto';
import { getCoachVoice, speaksElevenLabs, spokenText, synthesizeSpeech, withPronunciations, type CoachVoice } from '../coachVoice';
import { query, transaction } from '../db';
import { elevenLabsModel, elevenLabsSpeechWithTimestamps, elevenLabsVoiceId } from '../elevenLabs';
import { loadElevenLabsVoices } from '../elevenLabsVoices';
import type { Language } from '../i18n/languages';
import { mapLimited, telemetryStore } from '../telemetryStorage';
import { narrationObjectKey } from '../telemetryStorageRules';
import { PENDING_GRACE_SQL } from '../telemetryStorageSchema';
import { ensureUserSchema } from '../users';
import { lessonChannels, validateLesson, type LessonDefinition, type ValidationContext } from './lessonSchema';
import {
  estimatedWords, mp3DurationMs, narrationCacheParts, retimeLesson, wordsFromAlignment, type AlignmentKind, type NarrationClip, type WordTiming,
} from './narration';
import { unpackSegment, type LessonPayload } from './payload';

// The largest clip kept (a 400-character segment is well under 1 MB at 128 kbps)
export const MAX_CLIP_BYTES = 2 * 1024 * 1024;
// Clips made at once for one lesson
const CONCURRENCY = 3;

type Provider = 'elevenlabs' | 'chirp' | 'openai';

type Row = {
  id: number;
  storage_provider: 'postgres' | 'r2';
  audio_duration_ms: number;
  words: WordTiming[];
  alignment: AlignmentKind;
};

export type PlannedSegment = { segmentId: string; text: string; spoken: string; hash: string; existing: Row | null };
export type NarrationPlan = {
  userId: number;
  lapId: number;
  language: Language;
  provider: Provider;
  // The ElevenLabs Voice ID, or the Chirp voice's name (the OpenAI fallback's voice is fixed)
  voiceId: string;
  voice: CoachVoice;
  spanishAccent: 'latinAmerica' | 'spain';
  model: string | null;
  segments: PlannedSegment[];
};

const hashOf = (parts: string) => createHash('sha256').update(parts).digest('hex');

// Which clips the lesson needs and which are already made. No call to any provider.
export async function planNarration(userId: number, payload: LessonPayload, language: Language): Promise<NarrationPlan> {
  await ensureUserSchema();
  await loadElevenLabsVoices();
  const { voice, spanishAccent, pronunciations } = await getCoachVoice(userId);
  const eleven = speaksElevenLabs(voice, 'raceCoach', language, spanishAccent);
  const provider: Provider = eleven ? 'elevenlabs' : process.env.GOOGLE_TTS_API_KEY ? 'chirp' : 'openai';
  // synthesizeSpeech speaks an ElevenLabs choice that isn't set up as Charon (its default)
  const effectiveVoice: CoachVoice = voice === 'ElevenLabs' && !eleven ? 'Charon' : voice;
  const voiceId = eleven ? (elevenLabsVoiceId('raceCoach', language, spanishAccent) as string) : provider === 'openai' ? 'openai' : effectiveVoice;
  const model = eleven ? elevenLabsModel() : null;
  const lapId = payload.definition.telemetry.driverLapId;
  const segments = payload.definition.narration.map((n) => {
    const pronounced = withPronunciations(n.text, pronunciations);
    const spoken = spokenText(pronounced, language);
    const hash = hashOf(narrationCacheParts({ spoken, provider, voice: voiceId, model: model ?? '', language, accent: spanishAccent }));
    return { segmentId: n.id, text: n.text, spoken: pronounced, hash, existing: null as Row | null };
  });
  const hashes = segments.map((s) => s.hash);
  if (hashes.length > 0) {
    const rows = await query<Row & { content_hash: string }>(
      `UPDATE racingcoach."VisualLessonNarration" SET last_used_at = now()
       WHERE user_id = $1 AND driver_lap_id = $2 AND content_hash = ANY($3::text[])
       RETURNING id, storage_provider, audio_duration_ms, words, alignment, content_hash`,
      [userId, lapId, hashes]
    );
    const byHash = new Map(rows.map((r) => [r.content_hash, r]));
    for (const s of segments) s.existing = byHash.get(s.hash) ?? null;
  }
  return { userId, lapId, language, provider, voiceId, voice: effectiveVoice, spanishAccent, model, segments };
}

export const missingSegments = (plan: NarrationPlan) => plan.segments.filter((s) => !s.existing);

type Made = { audio: Buffer; durationMs: number; words: WordTiming[]; alignment: AlignmentKind; characters: number };

async function synthesize(plan: NarrationPlan, segment: PlannedSegment): Promise<Made | null> {
  let audio: Buffer;
  let words: WordTiming[] | null = null;
  let characters = 0;
  if (plan.provider === 'elevenlabs') {
    const speech = await elevenLabsSpeechWithTimestamps(spokenText(segment.spoken, plan.language), plan.voiceId);
    audio = speech.audio;
    characters = speech.characters;
    if (speech.alignment) words = wordsFromAlignment(speech.alignment);
  } else {
    audio = await synthesizeSpeech(segment.spoken, plan.voice, plan.language, plan.spanishAccent, 'raceCoach', 'mp3');
    characters = spokenText(segment.spoken, plan.language).length;
  }
  if (audio.length === 0 || audio.length > MAX_CLIP_BYTES) return null;
  const durationMs = mp3DurationMs(audio);
  if (durationMs == null) {
    console.error(`Visual Coaching narration: a ${plan.provider} clip couldn't be measured; that segment plays as captions only`);
    return null;
  }
  const measured = words !== null && words.length > 0;
  return {
    audio,
    durationMs,
    words: measured ? (words as WordTiming[]) : estimatedWords(spokenText(segment.spoken, plan.language), durationMs),
    alignment: measured ? 'measured' : 'estimated',
    characters,
  };
}

// Stores a made clip: in the private bucket when it's configured (a 'pending' cleanup entry first, so an object
// whose row never commits is deleted later), else in the row
async function store(plan: NarrationPlan, segment: PlannedSegment, made: Made, generationMs: number): Promise<Row> {
  const bucket = telemetryStore();
  let location: { provider: 'r2'; bucket: string; key: string } | { provider: 'postgres' } = { provider: 'postgres' };
  if (bucket) {
    const key = narrationObjectKey(plan.userId, segment.hash);
    await query(
      `INSERT INTO racingcoach."TelemetryObjectCleanup" (storage_provider, storage_bucket, storage_key, user_id, reason, not_before)
       VALUES ($1, $2, $3, $4, 'pending', now() + ${PENDING_GRACE_SQL})
       ON CONFLICT (storage_bucket, storage_key) DO UPDATE
         SET not_before = GREATEST(racingcoach."TelemetryObjectCleanup".not_before, now() + ${PENDING_GRACE_SQL})`,
      [bucket.provider, bucket.bucket, key, plan.userId]
    );
    await bucket.putObject(key, made.audio, {
      contentType: 'audio/mpeg',
      metadata: { kind: 'visual-coaching-narration', 'user-id': String(plan.userId) },
    });
    location = { provider: 'r2', bucket: bucket.bucket, key };
  }
  return transaction(async (client) => {
    const { rows } = await client.query<Row>(
      `INSERT INTO racingcoach."VisualLessonNarration"
         (user_id, driver_lap_id, content_hash, narration_text, spoken_text, provider, voice_id, model, language, storage_provider,
          storage_bucket, storage_key, audio, audio_bytes, audio_duration_ms, alignment, words, characters, generation_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18, $19)
       ON CONFLICT (driver_lap_id, content_hash) DO UPDATE SET last_used_at = now()
       RETURNING id, storage_provider, audio_duration_ms, words, alignment`,
      [
        plan.userId, plan.lapId, segment.hash, segment.text, spokenText(segment.spoken, plan.language), plan.provider, plan.voiceId, plan.model,
        plan.language, location.provider, location.provider === 'r2' ? location.bucket : null, location.provider === 'r2' ? location.key : null,
        location.provider === 'postgres' ? made.audio : null, made.audio.length, made.durationMs, made.alignment, JSON.stringify(made.words),
        made.characters, generationMs,
      ]
    );
    if (location.provider === 'r2') {
      await client.query(
        `DELETE FROM racingcoach."TelemetryObjectCleanup" WHERE storage_bucket = $1 AND storage_key = $2 AND reason = 'pending'`,
        [location.bucket, location.key]
      );
    }
    return rows[0];
  });
}

// Makes the clips the plan is missing (CONCURRENCY at a time). A segment whose clip fails is left without one and
// plays as captions only; the count of clips made is returned so the route can refund the rest.
export async function makeMissingClips(plan: NarrationPlan): Promise<{ made: number; failed: number }> {
  let made = 0;
  let failed = 0;
  await mapLimited(missingSegments(plan), CONCURRENCY, async (segment) => {
    const started = Date.now();
    try {
      const clip = await synthesize(plan, segment);
      if (!clip) {
        failed++;
        return;
      }
      segment.existing = await store(plan, segment, clip, Date.now() - started);
      made++;
    } catch (error) {
      failed++;
      console.error('Visual Coaching narration clip failed:', error instanceof Error ? error.message : error);
    }
  });
  return { made, failed };
}

// The validation context of a payload's own laps and evidence (the same lessonSource.ts builds), for checking the
// retimed lesson
export function payloadValidationContext(payload: LessonPayload): ValidationContext {
  const driver = unpackSegment(payload.segments.driver);
  const reference = unpackSegment(payload.segments.reference);
  return {
    evidenceIds: new Set(payload.evidence.map((e) => e.id)),
    channels: { driver: lessonChannels(driver), reference: lessonChannels(reference) },
    maxSeconds: Math.max(driver.seconds, reference.seconds),
  };
}

export type NarratedLesson = {
  definition: LessonDefinition;
  clips: NarrationClip[];
  // Segments with no clip (they play as captions only)
  missing: string[];
  provider: Provider;
  validation: string[];
};

// The lesson retimed to its clips' real durations, with each clip's place on the new timeline. When the retimed lesson
// doesn't validate (it would run past MAX_DURATION_MS), the original plays without narration.
export function narratedLesson(payload: LessonPayload, plan: NarrationPlan): NarratedLesson {
  const durations = new Map<string, number>();
  for (const s of plan.segments) if (s.existing) durations.set(s.segmentId, s.existing.audio_duration_ms);
  const definition = retimeLesson(payload.definition, durations);
  const validation = validateLesson(definition, payloadValidationContext(payload));
  if (validation.length > 0) {
    return { definition: payload.definition, clips: [], missing: plan.segments.map((s) => s.segmentId), provider: plan.provider, validation };
  }
  const clips: NarrationClip[] = [];
  for (const n of definition.narration) {
    const s = plan.segments.find((p) => p.segmentId === n.id);
    if (!s?.existing) continue;
    clips.push({
      segmentId: n.id,
      url: `/api/visual-coaching/narration/audio/${s.existing.id}`,
      startMs: n.startMs,
      durationMs: s.existing.audio_duration_ms,
      words: s.existing.words,
      alignment: s.existing.alignment,
    });
  }
  return { definition, clips, missing: plan.segments.filter((s) => !s.existing).map((s) => s.segmentId), provider: plan.provider, validation };
}

// A clip's audio for its owner only, while the lap it narrates is still kept (lap retention); null otherwise
export async function readNarrationAudio(userId: number, id: number): Promise<Buffer | null> {
  await ensureUserSchema();
  const rows = await query<{ storage_provider: string; storage_bucket: string | null; storage_key: string | null; audio: Buffer | null }>(
    `SELECT n.storage_provider, n.storage_bucket, n.storage_key, n.audio
     FROM racingcoach."VisualLessonNarration" n
     JOIN racingcoach."CollectorLaps" l ON l.id = n.driver_lap_id
     WHERE n.id = $1 AND n.user_id = $2 AND l.user_id = $2 AND l.expires_at > now()`,
    [id, userId]
  );
  const row = rows[0];
  if (!row) return null;
  if (row.storage_provider === 'postgres') return row.audio;
  const bucket = telemetryStore();
  if (!bucket || bucket.bucket !== row.storage_bucket || !row.storage_key) return null;
  return bucket.getObject(row.storage_key, MAX_CLIP_BYTES);
}
