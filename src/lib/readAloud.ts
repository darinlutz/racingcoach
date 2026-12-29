// Read aloud (Debrief Coach's and Lap Compare's buttons, src/app/api/read-aloud/route.ts): the text cut into parts
// the voices take at once. No imports, so the browser and Node's tests can use it.

// The most text one request may ask for (a debrief or a lap summary is well under it)
export const READ_ALOUD_MAX_CHARS = 6000;
// The longest part spoken at once (Chirp takes 5000 bytes; ElevenLabs is happier with shorter ones)
export const READ_ALOUD_CHUNK_CHARS = 1200;

// The text as it should be said: Markdown's marks taken out, each paragraph on one line ending in a full stop, so the
// voice pauses between them
export function readAloudText(text: string): string {
  return text
    .replace(/\r/g, '')
    .split(/\n\s*\n|\n(?=\s*(?:[-*•]|\d+[.)])\s)/)
    .map((p) =>
      p
        .replace(/^\s*(?:#{1,6}|>|[-*•])\s+/gm, '')
        .replace(/[*_`#]+/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean)
    .map((p) => (/[.!?…:;]$/.test(p) ? p : `${p}.`))
    .join('\n');
}

// The parts, cut between sentences (or, for a sentence longer than a part, between words)
export function readAloudParts(text: string, max = READ_ALOUD_CHUNK_CHARS): string[] {
  const clean = readAloudText(text);
  if (!clean) return [];
  const pieces: string[] = [];
  // A sentence ends at . ! ? … followed by a space or a new line, so "1.23 s" stays whole
  for (const sentence of clean.split(/(?<=[.!?…])\s+|\n/)) {
    const s = sentence.trim();
    if (!s) continue;
    if (s.length <= max) {
      pieces.push(s);
      continue;
    }
    let line = '';
    for (const word of s.split(' ')) {
      if (line && line.length + word.length + 1 > max) {
        pieces.push(line);
        line = '';
      }
      line = line ? `${line} ${word}` : word.slice(0, max);
    }
    if (line) pieces.push(line);
  }
  const parts: string[] = [];
  for (const piece of pieces) {
    const last = parts.at(-1);
    if (last !== undefined && last.length + piece.length + 1 <= max) parts[parts.length - 1] = `${last} ${piece}`;
    else parts.push(piece);
  }
  return parts;
}

// A conversation's answer: its first sentence or two on their own, so they're spoken in about a second, then the rest,
// made while they play
export const CONVERSATION_FIRST_CHARS = 180;
export function conversationParts(text: string): string[] {
  const [first, ...rest] = readAloudParts(text, CONVERSATION_FIRST_CHARS);
  return first === undefined ? [] : [first, ...readAloudParts(rest.join(' '))];
}
