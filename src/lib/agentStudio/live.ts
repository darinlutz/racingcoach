import type { Priority } from './types.ts';

// The live workflow's deterministic parts (docs/agent-studio.md, Live Radio): urgency by rules, no model, and the
// communication policy that keeps the engineer from repeating itself or talking for the sake of it. Live Radio's own
// decision engine (src/lib/liveRadio/radioEngine.ts) still decides every unsolicited call on the radio; this only
// governs replies produced through Agent Studio. No imports but types.

export type Classification = { priority: Priority; kind: 'critical' | 'driverQuestion' | 'observation'; reason: string };

const CRITICAL = /\b(black flag|red flag|fire|crash|wreck|stopped on track|meatball|repair flag|disqualif\w*|puncture|damage)\b/i;
const QUESTION = /\?|\b(box|pit|fuel|gap|how many|what|when|where|should i|can i|tell me)\b/i;

export function classifyUrgency(text: string): Classification {
  const t = String(text ?? '');
  if (CRITICAL.test(t)) return { priority: 0, kind: 'critical', reason: 'Safety or race-control words' };
  if (QUESTION.test(t)) return { priority: 1, kind: 'driverQuestion', reason: 'The driver asked something' };
  return { priority: 2, kind: 'observation', reason: 'No question or critical event' };
}

export const MAX_RADIO_WORDS = 60;

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();

// Pass a reply that exists, is short enough for the radio and isn't a repeat of a recent one (a driver's own question
// is always answered once, even when the answer repeats; observations are held back)
export function commsVerdict(reply: { reply: string | null; engineer: string }, classification: { priority: number }, recent: string[]): { pass: boolean; reason: string; words: number } {
  if (!reply?.reply) return { pass: false, reason: `No reply (${reply?.engineer ?? 'none'})`, words: 0 };
  const words = reply.reply.split(/\s+/).filter(Boolean).length;
  if (words > MAX_RADIO_WORDS) return { pass: false, reason: `Too long for the radio (${words} words)`, words };
  if (classification.priority >= 2 && recent.some((r) => norm(r) === norm(reply.reply!))) return { pass: false, reason: 'Repeats a recent call', words };
  return { pass: true, reason: 'Fresh and short', words };
}
