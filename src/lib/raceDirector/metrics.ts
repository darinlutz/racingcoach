// What AI Race Director did over the last 30 days, for the Admin page (docs/ai-race-director.md, Administration). Each
// figure is counted from what's stored; nothing is estimated but the AI's cost, which is its tokens at list prices.

import { query } from '../db';
import { aiCostUsd } from '../spendRules';
import { ensureUserSchema } from '../users';

export const METRIC_DAYS = 30;
// Answers that turn nobody's upload away for good: a deleted race, one an Admin has turned recording off for, and the
// chunks a race still lacks, which the collector then sends
const EXPECTED = ['deleted', 'recordingOff', 'chunksMissing'];
const AI_FEATURES = ['raceDirectorCommentary', 'raceDirectorReview'] as const;

// Counts something that leaves no row of its own. It never holds up or fails what it counts
export function count(metric: string): void {
  query(
    `INSERT INTO racingcoach."RaceDirectorDaily" AS d (metric, n) VALUES ($1, 1) ON CONFLICT (day, metric) DO UPDATE SET n = d.n + 1`,
    [metric.slice(0, 60)]
  ).catch((error) => console.warn('AI Race Director count failed:', error instanceof Error ? error.message : error));
}

export type Counted = { name: string; n: number };
export type RaceDirectorMetrics = {
  days: number;
  races: number; racesFailed: number; events: number; timelineBytes: number;
  refusals: Counted[];
  matched: number; unmatched: number;
  videos: {
    started: number; done: number; failed: number; unfilmed: number; filming: number; seconds: number; averageFilmMs: number | null; averageEditMs: number | null; unbranded: number; problems: Counted[];
  };
  ai: { feature: (typeof AI_FEATURES)[number]; calls: number; failed: number; refused: number; inputTokens: number; outputTokens: number; usd: number }[];
  voices: { provider: string; clips: number; seconds: number; bytes: number }[];
  uploaded: { videos: number; bytes: number };
};

const byCount = (rows: { name: string; n: string }[]): Counted[] => rows.map((r) => ({ name: r.name, n: Number(r.n) }));

export async function readMetrics(): Promise<RaceDirectorMetrics> {
  await ensureUserSchema();
  const since = `now() - make_interval(days => ${METRIC_DAYS})`;
  const [[race], daily, [video], problems, ai, voices, [uploaded]] = await Promise.all([
    query<Record<'races' | 'failed' | 'events' | 'bytes', string>>(
      `SELECT count(*) AS races, count(*) FILTER (WHERE status = 'failed') AS failed,
              (SELECT count(*) FROM racingcoach."RaceDirectorEvents" e JOIN racingcoach."RaceDirectorRaces" r ON r.id = e.race_id WHERE r.created_at > ${since} AND e.detected IS NOT NULL) AS events,
              (SELECT COALESCE(sum(bytes), 0) FROM racingcoach."RaceDirectorChunks" WHERE uploaded_at > ${since}) AS bytes
       FROM racingcoach."RaceDirectorRaces" WHERE created_at > ${since}`
    ),
    query<{ name: string; n: string }>(`SELECT metric AS name, sum(n) AS n FROM racingcoach."RaceDirectorDaily" WHERE day > (now() AT TIME ZONE 'UTC')::date - ${METRIC_DAYS} GROUP BY metric ORDER BY sum(n) DESC, metric`),
    query<Record<'started' | 'done' | 'failed' | 'unfilmed' | 'filming' | 'seconds' | 'unbranded', string> & Record<'film' | 'edit', string | null>>(
      `SELECT count(*) AS started, count(*) FILTER (WHERE state = 'done') AS done, count(*) FILTER (WHERE state = 'failed') AS failed, count(*) FILTER (WHERE state = 'unfilmed') AS unfilmed,
              count(*) FILTER (WHERE state = 'filming') AS filming, COALESCE(sum(seconds) FILTER (WHERE state = 'done'), 0) AS seconds,
              round(avg(film_ms) FILTER (WHERE state = 'done')) AS film, round(avg(edit_ms) FILTER (WHERE state = 'done')) AS edit, count(*) FILTER (WHERE state = 'done' AND branded = false) AS unbranded
       FROM racingcoach."RaceDirectorRenders" WHERE created_at > ${since}`
    ),
    query<{ name: string; n: string }>(
      `SELECT problem AS name, count(*) AS n FROM racingcoach."RaceDirectorRenders" WHERE created_at > ${since} AND problem IS NOT NULL AND state IN ('unfilmed', 'failed') GROUP BY problem ORDER BY count(*) DESC, problem`
    ),
    query<{ feature: string; model: string | null } & Record<'calls' | 'failed' | 'refused' | 'input' | 'cached' | 'output', string>>(
      `SELECT feature, model, count(*) FILTER (WHERE allowed) AS calls, count(*) FILTER (WHERE failed) AS failed, count(*) FILTER (WHERE NOT allowed) AS refused,
              COALESCE(sum(input_tokens), 0) AS input, COALESCE(sum(cached_input_tokens), 0) AS cached, COALESCE(sum(output_tokens), 0) AS output
       FROM racingcoach."AiUsage" WHERE occurred_at > ${since} AND feature = ANY($1::text[]) GROUP BY feature, model`,
      [AI_FEATURES]
    ),
    query<Record<'provider' | 'clips' | 'seconds' | 'bytes', string>>(
      `SELECT provider, count(*) AS clips, sum(duration_ms) / 1000.0 AS seconds, sum(bytes) AS bytes FROM racingcoach."RaceDirectorSpeech" WHERE created_at > ${since} GROUP BY provider ORDER BY provider`
    ),
    query<Record<'videos' | 'bytes', string>>(`SELECT count(*) AS videos, COALESCE(sum(bytes), 0) AS bytes FROM racingcoach."RaceDirectorVideos" WHERE status = 'ready' AND uploaded_at > ${since}`),
  ]);
  const counts = byCount(daily);
  const of = (name: string) => counts.find((c) => c.name === name)?.n ?? 0;
  const n = (value: string | null) => (value === null ? null : Number(value));
  return {
    days: METRIC_DAYS,
    races: Number(race.races), racesFailed: Number(race.failed), events: Number(race.events), timelineBytes: Number(race.bytes),
    refusals: counts.filter((c) => c.name.startsWith('refused:')).map((c) => ({ ...c, name: c.name.slice(8) })).filter((c) => !EXPECTED.includes(c.name)),
    matched: of('match:ok'), unmatched: of('match:failed'),
    videos: {
      started: Number(video.started), done: Number(video.done), failed: Number(video.failed), unfilmed: Number(video.unfilmed), filming: Number(video.filming), seconds: Number(video.seconds),
      averageFilmMs: n(video.film), averageEditMs: n(video.edit), unbranded: Number(video.unbranded), problems: byCount(problems),
    },
    ai: AI_FEATURES.map((feature) => {
      const rows = ai.filter((r) => r.feature === feature);
      const sum = (key: 'calls' | 'failed' | 'refused' | 'input' | 'output') => rows.reduce((total, r) => total + Number(r[key]), 0);
      return {
        feature, calls: sum('calls'), failed: sum('failed'), refused: sum('refused'), inputTokens: sum('input'), outputTokens: sum('output'),
        usd: aiCostUsd(rows.map((r) => ({ model: r.model, inputTokens: Number(r.input), cachedInputTokens: Number(r.cached), outputTokens: Number(r.output) }))),
      };
    }),
    voices: voices.map((v) => ({ provider: v.provider, clips: Number(v.clips), seconds: Number(v.seconds), bytes: Number(v.bytes) })),
    uploaded: { videos: Number(uploaded.videos), bytes: Number(uploaded.bytes) },
  };
}
