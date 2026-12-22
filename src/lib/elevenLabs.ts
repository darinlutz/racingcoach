// ElevenLabs text to speech: the RaceCoach voice (the In-Car AI Coach's ElevenLabs option and Live Racing's lap time
// announcements, POST /api/live/lap-speech) and the Race Announcers' Lead and Color voices (POST /api/live/announcer).
// Each is a voice set up in the ElevenLabs account (Voice Library, Voice Design or a cloned voice), one per language
// and accent (Spanish by its accent: Latin America's or Spain's), whose Voice ID the Admin page's Eleven Labs Voice
// Management keeps in racingcoach."ElevenLabsVoices" (src/lib/elevenLabsVoices.ts; they used to be the
// ELEVENLABS_<LANGUAGE>_<ROLE>_VOICE_ID variables, imported once). They're for Gold members and Admins only, in
// every language (GOLD_VOICE_LANGUAGES; coachVoice.ts offers and speaks them only to those). The owner's Driver Radio voice (role
// ownerRadio, formerly ELEVENLABS_MY_VOICE_ID) is the site owner's own, the same in every language
// (GET /api/live/radio-speech); other drivers' radio is in their RaceCoach voice. ELEVENLABS_MODEL_ID picks the model
// (ElevenLabs' default, eleven_multilingual_v2, without it). The API key is ELEVENLABS_API_KEY, or ELEVEN_LABS_API_KEY.

import type { Language } from './i18n/languages';
import { cachedVoiceId } from './elevenLabsVoices';
import { voiceLanguageOf } from './elevenLabsVoiceRules';
import { assertMeteredServicesOn } from './meteredServices';

const API_URL = 'https://api.elevenlabs.io/v1/text-to-speech';
const DEFAULT_MODEL = 'eleven_multilingual_v2';
// MP3 for the browser; raw PCM (24 kHz, 16-bit, mono) for the In-Car AI Coach, which coachVoice.ts makes a WAV file
const OUTPUT_FORMATS = { mp3: 'mp3_44100_128', pcm: 'pcm_24000' } as const;
const TIMEOUT_MS = 15_000;
// Recent speech, so the same words play again without another call
const CACHE_SIZE = 64;
const cache = new Map<string, Buffer>();

// Who's speaking: the In-Car AI Coach's RaceCoach voice, one of the Race Announcers, or the Setup Engineer or Race
// Strategist answering over Driver Radio (engineer voices in coachVoice.ts)
export const ELEVENLABS_ROLES = ['raceCoach', 'leadAnnouncer', 'colorAnnouncer', 'setupEngineer', 'raceStrategist', 'pitReporter'] as const;
export type ElevenLabsRole = (typeof ELEVENLABS_ROLES)[number];

// The accent Spanish is spoken with (SPANISH_ACCENTS in coachVoice.ts), written out to keep this file's imports light
type Accent = 'latinAmerica' | 'spain';

// The languages whose ElevenLabs voices are for Gold members and Admins only (canUseGoldVoices in roles.ts): every
// one (French and Italian's were first, then every language's from 2026-11-24, as the Pricing page sells them with Gold)
export const GOLD_VOICE_LANGUAGES: readonly Language[] = ['en', 'pt', 'es', 'de', 'fr', 'it'];

const apiKey = () => process.env.ELEVENLABS_API_KEY || process.env.ELEVEN_LABS_API_KEY;
// The same key for the Live Radio agent's server calls (src/lib/liveRadio/elevenLabsAgent.ts); never sent to a browser
export const elevenLabsApiKey = (): string | undefined => apiKey() || undefined;

// The Voice ID of the role's enabled voice in this language and accent, or null when there's none (elevenLabsVoices.ts)
export function elevenLabsVoiceId(role: ElevenLabsRole, language: Language, spanishAccent: Accent = 'latinAmerica'): string | null {
  if (!apiKey()) return null;
  return cachedVoiceId(role, voiceLanguageOf(language, spanishAccent));
}

// The site owner's own Driver Radio voice (src/lib/driverRadio.ts, only for their accounts): one voice for every
// language, or null
export function elevenLabsRadioVoiceId(): string | null {
  if (!apiKey()) return null;
  return cachedVoiceId('ownerRadio', 'all');
}

export function elevenLabsConfigured(role: ElevenLabsRole, language: Language, spanishAccent: Accent = 'latinAmerica'): boolean {
  return elevenLabsVoiceId(role, language, spanishAccent) !== null;
}

type VoiceSettings = { stability: number; similarity_boost: number; style: number; use_speaker_boost: boolean; speed: number };
const FALLBACK_SETTINGS: VoiceSettings = { stability: 0.5, similarity_boost: 0.75, style: 0, use_speaker_boost: true, speed: 1 };
// Each voice's own settings, as saved in the ElevenLabs account, fetched once per server start
const voiceSettings = new Map<string, Promise<VoiceSettings>>();

function savedSettings(voiceId: string, key: string): Promise<VoiceSettings> {
  let settings = voiceSettings.get(voiceId);
  if (!settings) {
    settings = fetch(`https://api.elevenlabs.io/v1/voices/${encodeURIComponent(voiceId)}/settings`, {
      headers: { 'xi-api-key': key },
      signal: AbortSignal.timeout(5000),
    })
      .then(async (r) => (r.ok ? { ...FALLBACK_SETTINGS, ...((await r.json()) as Partial<VoiceSettings>) } : FALLBACK_SETTINGS))
      .catch(() => FALLBACK_SETTINGS);
    voiceSettings.set(voiceId, settings);
  }
  return settings;
}

// How a Race Announcer's line is delivered at each intensity (1 calm to 5 race-deciding), relative to the voice's own
// settings so it stays the same voice: less stability and more style are more expressive, and the pace picks up
const INTENSITY_DELIVERY: Record<number, { stability: number; style: number; speed: number }> = {
  1: { stability: 0.1, style: 0, speed: 0.98 },
  2: { stability: 0, style: 0.1, speed: 1 },
  3: { stability: -0.1, style: 0.25, speed: 1.04 },
  4: { stability: -0.2, style: 0.4, speed: 1.08 },
  5: { stability: -0.28, style: 0.55, speed: 1.12 },
};
const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

// Eleven v3 takes audio tags in the text and only three stabilities (0 creative, 0.5 natural, 1 robust); the v2 and
// flash models take the voice settings above
async function delivery(text: string, voiceId: string, key: string, model: string, intensity: number) {
  const level = clamp(Math.round(intensity), 1, 5);
  const saved = await savedSettings(voiceId, key);
  if (model.startsWith('eleven_v3')) {
    return { text: level >= 4 ? `[excited] ${text}` : text, settings: { ...saved, stability: level >= 4 ? 0 : 0.5 } };
  }
  const d = INTENSITY_DELIVERY[level];
  return {
    text,
    settings: {
      ...saved,
      stability: clamp(saved.stability + d.stability, 0.15, 0.9),
      style: clamp((saved.style ?? 0) + d.style, 0, 1),
      speed: clamp((saved.speed ?? 1) * d.speed, 0.7, 1.2),
    },
  };
}

// Characters sent to ElevenLabs since the server started (cache hits not counted), for the broadcast's cost metrics
let charactersSent = 0;
export const elevenLabsCharacters = () => charactersSent;

// The text spoken in an ElevenLabs voice (a Voice ID from elevenLabsVoiceId), as an MP3 or raw PCM. intensity (1-5)
// delivers a Race Announcer's line more calmly or more excitedly; without it the voice's own settings are used.
export async function elevenLabsSpeech(
  text: string,
  voiceId: string,
  format: keyof typeof OUTPUT_FORMATS = 'mp3',
  intensity: number | null = null
): Promise<Buffer> {
  await assertMeteredServicesOn();
  const key = apiKey();
  if (!key) throw new Error('ELEVENLABS_API_KEY must be set');
  const model = process.env.ELEVENLABS_MODEL_ID || DEFAULT_MODEL;
  const cacheKey = `${voiceId}\n${model}\n${format}\n${intensity ?? ''}\n${text}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    cache.delete(cacheKey);
    cache.set(cacheKey, cached);
    return cached;
  }

  const spoken = intensity != null ? await delivery(text, voiceId, key, model, intensity) : { text, settings: null };
  charactersSent += spoken.text.length;
  const response = await fetch(`${API_URL}/${encodeURIComponent(voiceId)}?output_format=${OUTPUT_FORMATS[format]}`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: format === 'mp3' ? 'audio/mpeg' : '*/*' },
    body: JSON.stringify({ text: spoken.text, model_id: model, ...(spoken.settings ? { voice_settings: spoken.settings } : {}) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`ElevenLabs answered ${response.status}: ${(await response.text().catch(() => '')).slice(0, 300)}`);
  }
  const audio = Buffer.from(await response.arrayBuffer());
  cache.set(cacheKey, audio);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return audio;
}

// The model new speech uses, for caches that must change when it does (Visual Coaching's narration)
export const elevenLabsModel = (): string => process.env.ELEVENLABS_MODEL_ID || DEFAULT_MODEL;

export type ElevenLabsTimedSpeech = {
  audio: Buffer;
  // Each character spoken, with its start and end (s) in the audio; null when ElevenLabs gave none
  alignment: { characters: string[]; startSeconds: number[]; endSeconds: number[] } | null;
  characters: number;
};

// The text spoken in an ElevenLabs voice as an MP3, with ElevenLabs' character alignment (POST
// /v1/text-to-speech/{voice}/with-timestamps), for Visual Coaching's narrated lessons, whose captions follow the words.
// Server only: the key never leaves it. Not cached here: narrationStore.ts keeps each clip.
export async function elevenLabsSpeechWithTimestamps(text: string, voiceId: string): Promise<ElevenLabsTimedSpeech> {
  await assertMeteredServicesOn();
  const key = apiKey();
  if (!key) throw new Error('ELEVENLABS_API_KEY must be set');
  charactersSent += text.length;
  const response = await fetch(`${API_URL}/${encodeURIComponent(voiceId)}/with-timestamps?output_format=${OUTPUT_FORMATS.mp3}`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ text, model_id: elevenLabsModel() }),
    signal: AbortSignal.timeout(TIMEOUT_MS * 2),
  });
  if (!response.ok) {
    throw new Error(`ElevenLabs answered ${response.status}: ${(await response.text().catch(() => '')).slice(0, 300)}`);
  }
  const body = (await response.json()) as {
    audio_base64?: string;
    alignment?: { characters?: string[]; character_start_times_seconds?: number[]; character_end_times_seconds?: number[] } | null;
  };
  if (!body.audio_base64) throw new Error('ElevenLabs sent no audio');
  const a = body.alignment;
  const alignment =
    a && Array.isArray(a.characters) && Array.isArray(a.character_start_times_seconds) && Array.isArray(a.character_end_times_seconds)
      ? { characters: a.characters, startSeconds: a.character_start_times_seconds, endSeconds: a.character_end_times_seconds }
      : null;
  return { audio: Buffer.from(body.audio_base64, 'base64'), alignment, characters: text.length };
}
