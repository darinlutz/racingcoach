import { NextResponse } from 'next/server';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { monitorSnapshot } from '@/lib/broadcastIntel/monitor';
import { getIntelSettings, recentQualityRuns, vocabularyStats } from '@/lib/broadcastIntel/store';
import { broadcastMetrics } from '@/lib/broadcastMetrics';
import { query } from '@/lib/db';
import { aiCostUsd } from '@/lib/spendRules';

// Admin > Broadcast Intelligence > Overview: the library's size by language and category, the engine's counters
// since this server started (src/lib/broadcastIntel/monitor.ts), the Race Broadcast's own (src/lib/broadcastMetrics.ts),
// and the last 24 hours' commentary model cost from AiUsage (raceAnnouncer, raceAnnouncerRoutine and the Testing
// Lab), with ElevenLabs at the Admin's price per thousand characters. Admin role only.
export async function GET() {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    const [settings, vocabulary, usage, runs] = await Promise.all([
      getIntelSettings(),
      vocabularyStats(),
      query<{ model: string | null; input: string; cached: string; output: string; calls: string }>(
        `SELECT model, COALESCE(sum(input_tokens), 0) AS input, COALESCE(sum(cached_input_tokens), 0) AS cached, COALESCE(sum(output_tokens), 0) AS output, count(*) AS calls
           FROM racingcoach."AiUsage"
          WHERE occurred_at > now() - interval '24 hours' AND feature IN ('raceAnnouncer', 'raceAnnouncerRoutine', 'broadcastLab') AND allowed
          GROUP BY model`
      ),
      recentQualityRuns(20),
    ]);
    const legacy = broadcastMetrics();
    const characters = (legacy as { elevenLabsCharacters?: number }).elevenLabsCharacters ?? 0;
    return NextResponse.json(
      {
        rollout: settings.rollout,
        vocabulary,
        engine: monitorSnapshot().totals,
        activeBroadcasts: monitorSnapshot().broadcasts.filter((b) => Date.now() - b.lastAt < 120_000).length,
        legacy,
        cost24h: {
          llmUsd: aiCostUsd(usage.map((u) => ({ model: u.model, inputTokens: Number(u.input), cachedInputTokens: Number(u.cached), outputTokens: Number(u.output) }))),
          calls: usage.reduce((s, u) => s + Number(u.calls), 0),
          elevenLabsCharactersSinceStart: characters,
          elevenLabsUsdSinceStart: (characters / 1000) * settings.elevenLabsUsdPer1k,
        },
        runs,
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    console.error('Broadcast Intelligence overview error:', error);
    return NextResponse.json({ error: a.t.failedRead }, { status: 500 });
  }
}
