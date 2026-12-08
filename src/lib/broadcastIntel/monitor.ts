// The Broadcast Intelligence Engine's live monitor and counters (Admin > Broadcast Intelligence: Overview and Live
// Broadcast Monitor): each broadcast's latest decisions with their topic, storylines, retrieved vocabulary, lines,
// suppressions and similarity scores, and the totals since the server started. Server memory only, like the Race
// Broadcast's own metrics (src/lib/broadcastMetrics.ts); nothing personal beyond the drivers' names in the session,
// which are already shown to the Admin on Live Racing. No imports.

export type MonitorEntry = {
  at: number;
  broadcast: string;
  session: string;
  eventSeq: number | null;
  eventType: string | null;
  priority: number | null;
  intensity10: number | null;
  topic: string;
  route: 'ai' | 'fixed' | 'suppressed';
  speakers: string[];
  storylines: { id: string; kind: string; state: string; importance: number }[];
  insights: string[];
  vocabulary: string[];
  transitions: string[];
  lines: { speaker: string; text: string; similarity: number }[];
  suppressed: { text: string; reasons: string[] }[];
  reason: string | null;
  regenerated: boolean;
  model: string | null;
  generationMs: number | null;
  speechMs: number | null;
  eventToAudioMs: number | null;
  estimatedCostUsd: number | null;
};

type Live = {
  broadcast: string;
  session: string;
  track: string;
  phase: string;
  lastAt: number;
  entries: MonitorEntry[];
  storylines: { id: string; kind: string; state: string; drivers: string[]; importance: number }[];
  queue: { speaker: string; text: string; priority: number; expiresInMs: number }[];
};

type Totals = {
  since: number;
  generated: number;
  fixed: number;
  suppressed: Record<string, number>;
  repetitionRejected: number;
  regenerations: number;
  regenerationSaved: number;
  linesChecked: number;
  similarity: number[];
  generationMs: number[];
  speechMs: number[];
  eventToAudioMs: number[];
  costUsd: number;
  elevenLabsCharacters: number;
};

const SAMPLES = 300;
const ENTRIES = 40;

const g = globalThis as unknown as { broadcastIntelMonitor?: { live: Map<string, Live>; totals: Totals } };
const m = (g.broadcastIntelMonitor ??= {
  live: new Map(),
  totals: {
    since: Date.now(),
    generated: 0,
    fixed: 0,
    suppressed: {} as Record<string, number>,
    repetitionRejected: 0,
    regenerations: 0,
    regenerationSaved: 0,
    linesChecked: 0,
    similarity: [],
    generationMs: [],
    speechMs: [],
    eventToAudioMs: [],
    costUsd: 0,
    elevenLabsCharacters: 0,
  },
});

const push = (list: number[], v: number | null | undefined) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return;
  list.push(v);
  if (list.length > SAMPLES) list.splice(0, list.length - SAMPLES);
};

export function recordIntel(entry: MonitorEntry, live: Pick<Live, 'track' | 'phase' | 'storylines'>): void {
  const now = entry.at;
  for (const [k, l] of m.live) if (now - l.lastAt > 15 * 60_000) m.live.delete(k);
  const l = m.live.get(entry.broadcast) ?? { broadcast: entry.broadcast, session: entry.session, track: live.track, phase: live.phase, lastAt: now, entries: [], storylines: [], queue: [] };
  l.lastAt = now;
  l.phase = live.phase;
  l.track = live.track;
  l.storylines = live.storylines;
  l.entries = [...l.entries, entry].slice(-ENTRIES);
  m.live.set(entry.broadcast, l);
  const t = m.totals;
  if (entry.route === 'ai') t.generated++;
  else if (entry.route === 'fixed') t.fixed++;
  else if (entry.reason) t.suppressed[entry.reason] = (t.suppressed[entry.reason] ?? 0) + 1;
  if (entry.regenerated) t.regenerations++;
  if (entry.regenerated && entry.route !== 'suppressed') t.regenerationSaved++;
  t.repetitionRejected += entry.suppressed.length;
  t.linesChecked += entry.lines.length + entry.suppressed.length;
  for (const line of entry.lines) push(t.similarity, line.similarity);
  push(t.generationMs, entry.generationMs);
  push(t.speechMs, entry.speechMs);
  push(t.eventToAudioMs, entry.eventToAudioMs);
  t.costUsd += entry.estimatedCostUsd ?? 0;
  t.elevenLabsCharacters += entry.lines.reduce((s, x) => s + x.text.length, 0);
}

export function recordQueue(broadcast: string, queue: Live['queue']): void {
  const l = m.live.get(broadcast);
  if (l) l.queue = queue;
}

const avg = (list: number[]) => (list.length ? Math.round(list.reduce((s, x) => s + x, 0) / list.length) : null);
const pctile = (list: number[], p: number) => (list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(p * list.length))] : null);

export function monitorSnapshot() {
  const t = m.totals;
  const suppressedTotal = Object.values(t.suppressed).reduce((s, n) => s + n, 0);
  const buckets = [0, 0, 0, 0, 0];
  for (const s of t.similarity) buckets[Math.min(4, Math.floor(s * 5))]++;
  return {
    since: t.since,
    totals: {
      generated: t.generated,
      fixed: t.fixed,
      suppressed: suppressedTotal,
      suppressedByReason: t.suppressed,
      repetitionRejectionRate: t.linesChecked ? t.repetitionRejected / t.linesChecked : 0,
      regenerations: t.regenerations,
      regenerationSaved: t.regenerationSaved,
      similarity: { average: t.similarity.length ? t.similarity.reduce((s, x) => s + x, 0) / t.similarity.length : null, p95: pctile(t.similarity, 0.95), histogram: buckets },
      generationMs: { average: avg(t.generationMs), p95: pctile(t.generationMs, 0.95) },
      speechMs: { average: avg(t.speechMs), p95: pctile(t.speechMs, 0.95) },
      eventToAudioMs: { average: avg(t.eventToAudioMs), p95: pctile(t.eventToAudioMs, 0.95) },
      estimatedLlmCostUsd: t.costUsd,
      elevenLabsCharacters: t.elevenLabsCharacters,
    },
    broadcasts: [...m.live.values()].sort((a, b) => b.lastAt - a.lastAt),
  };
}
