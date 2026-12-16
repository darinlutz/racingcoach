// The Trackside & Pit Lane Reporter's activity log: every report it made or held back, with why, for Admin > Broadcast
// Intelligence > Trackside Reporter. Kept in this server's memory only, like the Race Broadcast's metrics
// (src/lib/broadcastMetrics.ts): the last LOG_SIZE entries, gone at a restart, never in the database, so it holds no
// personal data beyond the race's own driver names for as long as it's kept.

export type ReporterLogEntry = {
  at: number;
  session: string;
  category: string;
  trigger: string;
  drivers: string[];
  // The measurements the report was made from
  facts: Record<string, string | number | boolean | null>;
  confidence: string;
  priority: number;
  storyStage: string | null;
  // What was said (the reporter's lines and who else spoke), empty when held back
  commentary: { speaker: string; text: string }[];
  outcome: 'broadcast' | 'suppressed';
  reason: string | null;
  // joined: the reporter added to a moment the announcers called; report: its own segment
  mode: 'report' | 'joined';
  model: string | null;
  latencyMs: number | null;
  audioLatencyMs: number | null;
  costUsd: number | null;
  phrases: string[];
};

export const LOG_SIZE = 400;

const store = globalThis as unknown as { reporterLog?: ReporterLogEntry[] };
const log = (store.reporterLog ??= []);

export function recordReporter(entry: ReporterLogEntry): void {
  log.push(entry);
  if (log.length > LOG_SIZE) log.splice(0, log.length - LOG_SIZE);
}

export function readReporterLog(limit = 200): ReporterLogEntry[] {
  return log.slice(-limit).reverse();
}
