// Narrated lessons (docs/visual-coaching.md, Phase 4). Pure, no I/O: the MP3 duration a clip really has, the lesson
// retimed so every narration segment fits its audio, the words' timing for captions, and what the player's one
// <audio> element should be doing at each instant of the lesson's master clock. The server (narrationStore.ts) makes
// and stores the clips; the player (VisualLessonPlayer.tsx) follows narrationAt every frame.

import type { LessonAction, LessonDefinition, NarrationSegment } from './lessonSchema.ts';

// --- MP3 duration -------------------------------------------------------------------------------------------------

// Bit rates (kbps) by MPEG version and layer III, and sample rates by version
const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLE_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

// The duration of an MP3 (MPEG layer III, constant or variable bit rate) in ms, measured by walking its frames: the
// exact length the browser will play, never an estimate from the file size. null when it isn't an MP3 this reads
// (no frames, another layer, or junk between frames), so a clip that can't be measured is never used.
export function mp3DurationMs(bytes: Uint8Array): number | null {
  let i = 0;
  // An ID3v2 tag first: its size is four 7-bit bytes
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    i = 10 + ((bytes[6] & 0x7f) << 21 | (bytes[7] & 0x7f) << 14 | (bytes[8] & 0x7f) << 7 | (bytes[9] & 0x7f));
  }
  let samples = 0;
  let rate = 0;
  let frames = 0;
  while (i + 4 <= bytes.length) {
    // An ID3v1 tag at the end
    if (bytes[i] === 0x54 && bytes[i + 1] === 0x41 && bytes[i + 2] === 0x47 && bytes.length - i === 128) break;
    if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe0) !== 0xe0) return null;
    const version = (bytes[i + 1] >> 3) & 0x03; // 3 MPEG1, 2 MPEG2, 0 MPEG2.5
    const layer = (bytes[i + 1] >> 1) & 0x03; // 1 is layer III
    const bitrateIndex = bytes[i + 2] >> 4;
    const rateIndex = (bytes[i + 2] >> 2) & 0x03;
    const padding = (bytes[i + 2] >> 1) & 0x01;
    if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
    const sampleRate = SAMPLE_RATES[version][rateIndex];
    const bitrate = (version === 3 ? BITRATES_V1 : BITRATES_V2)[bitrateIndex] * 1000;
    const perFrame = version === 3 ? 1152 : 576;
    const length = Math.floor(((perFrame / 8) * bitrate) / sampleRate) + padding;
    if (length < 4) return null;
    if (rate && rate !== sampleRate) return null;
    rate = sampleRate;
    // A Xing or Info frame (LAME's header) carries no audio
    if (!(frames === 0 && isInfoFrame(bytes, i, version, (bytes[i + 3] >> 6) === 3))) samples += perFrame;
    frames++;
    i += length;
  }
  if (!rate || samples === 0) return null;
  return Math.round((samples / rate) * 1000);
}

function isInfoFrame(bytes: Uint8Array, at: number, version: number, mono: boolean): boolean {
  const offset = at + 4 + (version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17);
  const tag = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  return tag === 'Xing' || tag === 'Info';
}

// --- Words --------------------------------------------------------------------------------------------------------

export type WordTiming = { text: string; startMs: number; endMs: number };
// measured: from the voice's own character alignment (ElevenLabs); estimated: spread over the clip by length
export type AlignmentKind = 'measured' | 'estimated';

const WORD = /\S+/g;

// Words from a character alignment (ElevenLabs' characters with start and end times in seconds)
export function wordsFromAlignment(alignment: { characters: string[]; startSeconds: number[]; endSeconds: number[] }): WordTiming[] {
  const words: WordTiming[] = [];
  let current: WordTiming | null = null;
  alignment.characters.forEach((ch, k) => {
    const start = Math.round((alignment.startSeconds[k] ?? 0) * 1000);
    const end = Math.round((alignment.endSeconds[k] ?? 0) * 1000);
    if (/\s/.test(ch)) {
      if (current) words.push(current);
      current = null;
      return;
    }
    if (!current) current = { text: ch, startMs: start, endMs: end };
    else {
      current.text += ch;
      current.endMs = Math.max(current.endMs, end);
    }
  });
  if (current) words.push(current);
  return words;
}

// Words spread over the clip by their length, for voices that give no alignment (labelled estimated)
export function estimatedWords(text: string, durationMs: number): WordTiming[] {
  const words = text.match(WORD) ?? [];
  const weights = words.map((w) => w.length + 1);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let at = 0;
  return words.map((w, k) => {
    const start = (at / total) * durationMs;
    at += weights[k];
    return { text: w, startMs: Math.round(start), endMs: Math.round((at / total) * durationMs) };
  });
}

// Which caption word is being said, ms into its clip: the caption's words are the written text, the clip's the
// spoken text (pronunciations and units written out), so the k-th of n spoken words lights the matching share of the
// caption. -1 before the first word.
export function captionWordAt(captionWordCount: number, words: WordTiming[], msIntoClip: number): number {
  if (captionWordCount <= 0 || words.length === 0 || msIntoClip < words[0].startMs) return -1;
  let k = 0;
  while (k + 1 < words.length && words[k + 1].startMs <= msIntoClip) k++;
  return Math.min(captionWordCount - 1, Math.floor((k * captionWordCount) / words.length));
}

export const captionWords = (text: string): string[] => text.match(WORD) ?? [];

// --- Retiming -----------------------------------------------------------------------------------------------------

// A moment of quiet after each clip, so one segment's last word never runs into the next one's first
export const NARRATION_GAP_MS = 300;

type Insertion = { atMs: number; extraMs: number };

// The lesson with time added wherever a segment's audio is longer than its window, so nothing overlaps: the time goes
// in right after the segment's window, everything later moves on by it, and whatever was showing at that instant
// (the chapter, overlays, layout) stays for it, while the cars hold where they stopped (an animation ending there
// keeps its real pace). Each segment then ends when its audio does. durations: the segments' measured audio (ms);
// a segment with none keeps its window and plays as captions only. The result must pass validateLesson again.
export function retimeLesson(def: LessonDefinition, durations: ReadonlyMap<string, number>): LessonDefinition {
  const insertions: Insertion[] = [];
  for (const n of def.narration) {
    const audio = durations.get(n.id);
    if (audio == null) continue;
    const extra = audio + NARRATION_GAP_MS - (n.endMs - n.startMs);
    if (extra > 0) insertions.push({ atMs: n.endMs, extraMs: Math.ceil(extra) });
  }
  // A start at the point moves after the pause; an end at the point lasts through it
  const shiftStart = (t: number) => t + insertions.reduce((s, p) => s + (p.atMs <= t ? p.extraMs : 0), 0);
  const shiftEnd = (t: number) => t + insertions.reduce((s, p) => s + (p.atMs <= t ? p.extraMs : 0), 0);
  const spanIncludesInsertion = (a: { startMs: number; endMs: number }) => insertions.some((p) => p.atMs > a.startMs && p.atMs < a.endMs);

  const actions: LessonAction[] = def.actions.map((a) => {
    const startMs = shiftStart(a.startMs);
    // An animation keeps its own length unless a pause falls inside it (then it stretches with the lesson)
    const endMs = a.type === 'animateVehicles' && !spanIncludesInsertion(a) ? startMs + (a.endMs - a.startMs) : Math.max(startMs, shiftEnd(a.endMs));
    return { ...a, startMs, endMs };
  });
  const durationMs = shiftEnd(def.durationMs);
  const chapters = def.chapters.map((c) => ({ ...c, startMs: shiftStart(c.startMs), endMs: shiftEnd(c.endMs) }));
  const narration: NarrationSegment[] = def.narration.map((n, k) => {
    const startMs = shiftStart(n.startMs);
    const audio = durations.get(n.id);
    const nextStart = k + 1 < def.narration.length ? shiftStart(def.narration[k + 1].startMs) : durationMs;
    const endMs = audio == null ? Math.max(startMs, shiftEnd(n.endMs)) : Math.min(startMs + Math.ceil(audio), nextStart, durationMs);
    return { ...n, startMs, endMs };
  });
  return { ...def, durationMs, chapters, actions, narration };
}

// --- Playback -----------------------------------------------------------------------------------------------------

export type NarrationClip = { segmentId: string; url: string; startMs: number; durationMs: number; words: WordTiming[]; alignment: AlignmentKind };

// What the one <audio> element should play at this instant of the lesson: the clip whose time it is and how far into
// it, or nothing. Clips never overlap (retimeLesson), so there's never more than one.
export function narrationAt(clips: readonly NarrationClip[], ms: number): { clip: NarrationClip; offsetMs: number } | null {
  for (const clip of clips) {
    if (ms >= clip.startMs && ms < clip.startMs + clip.durationMs) return { clip, offsetMs: ms - clip.startMs };
  }
  return null;
}

// Audio drifts from the clock (decoder start-up, a rate change); past this it's put back where the clock says
export const RESYNC_MS = 150;
export const needsResync = (audioMs: number, clockMs: number, rate = 1) => Math.abs(audioMs - clockMs) > RESYNC_MS * Math.max(1, rate);

// Whether two narrations' timelines overlap anywhere (a check for tests and the server: never true after retiming)
export function clipsOverlap(clips: readonly { startMs: number; durationMs: number }[]): boolean {
  const sorted = [...clips].sort((a, b) => a.startMs - b.startMs);
  return sorted.some((c, k) => k > 0 && c.startMs < sorted[k - 1].startMs + sorted[k - 1].durationMs);
}

// The narration's identity for the cache: the same spoken text in the same voice, model, language and settings plays
// the same clip. Bumped when how a clip is made changes.
export const NARRATION_VERSION = 1;
export function narrationCacheParts(parts: { spoken: string; provider: string; voice: string; model: string; language: string; accent: string }): string {
  return JSON.stringify([NARRATION_VERSION, parts.provider, parts.voice, parts.model, parts.language, parts.accent, parts.spoken]);
}
