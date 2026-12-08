import type { Classified } from '../broadcastDirector.ts';

// The engine's 1-10 commentary intensity (docs/broadcast-intelligence.md): the Commentary Director's 1-5 is spread
// over it and moved by what the moment really is, capped by the listener's Maximum Commentary Intensity. Speech and
// the existing delivery shaping still take 1-5 (toFive), so the ElevenLabs settings are unchanged. Pure.

export type IntensityBand = 'calm' | 'building' | 'intense' | 'peak';

export const bandOf = (i: number): IntensityBand => (i <= 3 ? 'calm' : i <= 6 ? 'building' : i <= 8 ? 'intense' : 'peak');

export const toFive = (i10: number) => Math.min(5, Math.max(1, Math.ceil(i10 / 2)));

const PEAK_TYPES = new Set(['raceStart', 'raceWon', 'leaderChange']);

// The moment's 1-10: decisive and critical moments reach 9-10, routine ones never pass 6, and nothing passes the
// listener's cap (their 1-5 doubled)
export function tenFrom(directorIntensity: number, c: Pick<Classified, 'priority' | 'decisive' | 'event' | 'gap' | 'kind'>, maxFive: number, finalLaps: boolean): number {
  let i = directorIntensity * 2 - 1;
  if (c.decisive || (c.priority === 0 && PEAK_TYPES.has(c.event.type))) i += 1;
  if (finalLaps && c.gap !== null && c.gap < 0.5) i += 1;
  if (c.kind === 'routine' || c.kind === 'stats' || c.kind === 'summary') i = Math.min(i, 6);
  if (c.kind === 'incident') i = Math.min(i, 8);
  if (!c.decisive && c.priority > 0) i = Math.min(i, 8);
  return Math.max(1, Math.min(i, maxFive * 2, 10));
}

// How a line of each band is written: sentence length and vocabulary, not punctuation
export const BAND_WRITING: Record<IntensityBand, string> = {
  calm: 'levels 1-3: calm analysis, strategy and context; longer, conversational sentences with natural pauses; no exclamation marks',
  building: 'levels 4-6: developing battles and pace changes; growing anticipation, medium sentences, vivid verbs; at most one exclamation mark',
  intense: 'levels 7-8: close attacks and important position changes; short energetic sentences, present tense, the key fact first',
  peak: 'levels 9-10: starts, major incidents, decisive lead changes, last-lap battles and wins; very short bursts, the moment itself, still clear and accurate',
};

// The longest a line of this intensity should run, seconds: short in action, longer when calm
export function secondsFor(i10: number, directorMax: number): number {
  const cap = i10 >= 9 ? 5 : i10 >= 7 ? 7 : i10 >= 4 ? 10 : 14;
  return Math.max(3, Math.min(directorMax, cap));
}
