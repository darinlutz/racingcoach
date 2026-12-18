// The Intelligent Radio Decision Engine (docs/live-radio.md): every unsolicited coaching or engineering message
// passes through decide() before the unified Race Engineer says it. Analysis runs all the time (insights.ts,
// coaching.ts); speaking is rare. Each proposed message (an Insight) is checked, in order, for expiry, stale data,
// confidence, duplicates (its structured key and the words of what was said), the profile, its score, cooldowns, the
// conversation and the driver's workload, and the result recorded with the reason (the Communication Decision Log).
// Critical warnings skip the score, cooldowns and workload; the driver's own questions never come here at all.
// Deterministic and pure: no AI call decides whether to speak, and the same state and inputs give the same decision.

import {
  COMM_PRIORITY,
  type CommCategory,
  type CommProfile,
  type CommsSettings,
} from './comms.ts';
import { workloadAllows, type WorkloadLevel } from './workload.ts';

export type Insight = {
  // Unique per proposal
  id: string;
  // What it's about, for structured duplicates and hysteresis: e.g. fuel.short, gaps.behind.closing, coach.T5.braking
  key: string;
  category: CommCategory;
  priority: number;
  // What the engineer is asked to tell the driver: verified facts in plain English (the engineer says it in the
  // driver's language and words)
  message: string;
  // The telemetry behind it, for the log and the dashboard
  facts: Record<string, number | string | boolean | null>;
  // Scoring factors: severity 0-30, actionability 0-25, time sensitivity 0-10; confidence 0-1
  severity: number;
  actionability: number;
  timeSensitivity: number;
  confidence: number;
  // A critical warning's level: said again before its reminder time only when this goes up
  level?: number;
  corner?: string | null;
  lap: number | null;
  createdAt: number;
  // Until when it's worth saying (ms since epoch)
  expiresAt: number;
  // How old the live data behind it was when it was found (ms); null when it isn't live data (measured laps)
  dataAgeMs: number | null;
};

export const DECISIONS = [
  'transmitted',
  'suppressedLowSignificance',
  'suppressedDuplicate',
  'suppressedCooldown',
  'suppressedConfidence',
  'suppressedStale',
  'deferredWorkload',
  'deferredConversation',
  'expired',
  'aggregated',
] as const;
export type DecisionOutcome = (typeof DECISIONS)[number];

export type ScoreBreakdown = {
  severity: number;
  actionability: number;
  novelty: number;
  confidence: number;
  timeSensitivity: number;
  penalties: Record<string, number>;
  total: number;
};

export type Decision = {
  insight: Insight;
  outcome: DecisionOutcome;
  reason: string;
  score: ScoreBreakdown | null;
  workload: WorkloadLevel;
  profile: CommProfile;
  at: number;
};

export type SentRecord = {
  key: string;
  category: CommCategory;
  message: string;
  corner: string | null;
  priority: number;
  level: number | null;
  facts: Insight['facts'];
  at: number;
  lap: number | null;
  // The driver spoke within a little while after it (acknowledged or discussed it)
  acknowledged: boolean;
};

export type EngineMemory = {
  sent: SentRecord[];
  // Waiting for a moment to be said (deferred), oldest first
  pending: (Insight & { deferredSince: number | null })[];
  lastUnsolicitedAt: number | null;
  lastByCategory: Partial<Record<CommCategory, number>>;
  // Coaching messages said on each lap
  coachingByLap: Record<string, number>;
};

export const emptyMemory = (): EngineMemory => ({ sent: [], pending: [], lastUnsolicitedAt: null, lastByCategory: {}, coachingByLap: {} });

export type ConversationState = {
  // The driver is talking (push to talk held, or the open mic hears them)
  driverTransmitting: boolean;
  engineerSpeaking: boolean;
  // A question of the driver's is waiting for its answer
  awaitingReply: boolean;
  // When the driver last spoke or asked, and when the engineer last finished talking (ms since epoch)
  lastDriverAt: number | null;
  lastEngineerAt: number | null;
};

export type DecideContext = {
  now: number;
  profile: CommProfile;
  settings: CommsSettings;
  workload: WorkloadLevel;
  conversation: ConversationState;
  lap: number | null;
};

export type Transmission = {
  id: string;
  // The one radio call: the chosen message, with any related ones folded in
  message: string;
  priority: number;
  category: CommCategory;
  keys: string[];
  insightIds: string[];
};

const SENT_KEPT_MS = 30 * 60_000;
const FIVE_MINUTES = 5 * 60_000;
// The driver speaking this soon after a message counts as acknowledging it
const ACK_WINDOW_MS = 20_000;

// ---- Words: semantic duplicates without an AI call ----

const STOP = new Set(
  'the a an to of in on at and or is are was be your you we it its this that for with from by as into out up down there here than then now so just more less little bit some any'.split(' ')
);
// Ways of saying the same thing that should count as one word
const SYNONYMS: Record<string, string> = {
  losing: 'lose', lost: 'lose', loses: 'lose', loss: 'lose', slower: 'lose', slow: 'lose', weakest: 'lose', worst: 'lose',
  gaining: 'gain', gained: 'gain', gains: 'gain', faster: 'gain', quicker: 'gain', picked: 'gain',
  turn: 'corner', corners: 'corner', t: 'corner', fifth: '5', five: '5', seventh: '7', seven: '7', third: '3', three: '3',
  braking: 'brake', brakes: 'brake', braked: 'brake', brakepoint: 'brake',
  throttle: 'throttle', accelerator: 'throttle', power: 'throttle',
  tenths: 'tenth', seconds: 'second', secs: 'second',
  coming: 'from', most: 'from', time: 'time',
};

export function wordsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    // "T5" -> corner 5
    const m = /^t(\d+)$/.exec(raw);
    if (m) {
      out.add('corner');
      out.add(m[1]);
      continue;
    }
    const w = SYNONYMS[raw] ?? raw;
    if (!STOP.has(w) && w.length > 0) out.add(w);
  }
  return out;
}

// Overlap of two texts' words (0-1): the share of the smaller one's words the other has
export function similarity(a: string, b: string): number {
  const x = wordsOf(a);
  const y = wordsOf(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / Math.min(x.size, y.size);
}

// The topic of a key without its detail: coach.T5.braking -> coach.T5
const topicOf = (key: string) => key.split('.').slice(0, 2).join('.');

// ---- Scoring ----

export function scoreInsight(insight: Insight, memory: EngineMemory, ctx: DecideContext): ScoreBreakdown {
  const { now, settings } = ctx;
  const window = settings.duplicateWindowSeconds * 1000;
  const recent = memory.sent.filter((s) => now - s.at <= window);
  const maxSim = recent.reduce((m, s) => Math.max(m, similarity(s.message, insight.message)), 0);
  const sameTopic = recent.filter((s) => topicOf(s.key) === topicOf(insight.key));
  // Novelty 0-20: nothing like it said lately is fully new
  const novelty = Math.round(20 * (1 - maxSim) * (sameTopic.length ? 0.5 : 1));
  const confidence = Math.round(15 * Math.max(0, Math.min(1, insight.confidence)));
  const penalties: Record<string, number> = {};
  const cooldown = settings.categoryCooldownSeconds[insight.category] * 1000;
  const lastCat = memory.lastByCategory[insight.category];
  if (lastCat != null && now - lastCat < cooldown * 2) penalties.recentlyCommunicated = 10;
  if (insight.confidence < 0.8) penalties.lowConfidence = Math.round((0.8 - insight.confidence) * 25);
  if (insight.dataAgeMs != null && insight.dataAgeMs > 2_000) penalties.staleTelemetry = 10;
  const budget = settings.profiles[ctx.profile].budgetPerFiveMinutes;
  const lastFive = memory.sent.filter((s) => now - s.at <= FIVE_MINUTES && s.priority < COMM_PRIORITY.critical).length;
  if (lastFive >= budget) penalties.excessiveCommunication = 15 + 5 * (lastFive - budget);
  if (ctx.workload === 'moderate') penalties.driverWorkload = 5;
  const sameAdvice = recent.filter((s) => s.key === insight.key).length;
  if (sameAdvice > 0) penalties.repeatedAdvice = 15 * sameAdvice;
  // Routine information is never worth saying unasked; feedback (a personal best, an improvement) only a little less
  if (insight.priority <= COMM_PRIORITY.feedback) penalties.lowValue = insight.priority <= COMM_PRIORITY.routine ? 40 : 5;
  const base = clamp(insight.severity, 0, 30) + clamp(insight.actionability, 0, 25) + novelty + confidence + clamp(insight.timeSensitivity, 0, 10);
  const total = Math.max(0, base - Object.values(penalties).reduce((a, b) => a + b, 0));
  return {
    severity: clamp(insight.severity, 0, 30),
    actionability: clamp(insight.actionability, 0, 25),
    novelty,
    confidence,
    timeSensitivity: clamp(insight.timeSensitivity, 0, 10),
    penalties,
    total,
  };
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)));

// ---- Duplicates and hysteresis ----

// A message already said that this one repeats: the same key (not meaningfully changed: the detectors only propose a
// key again past their thresholds), or the same words about the same topic, within the duplicate window
function duplicateOf(insight: Insight, memory: EngineMemory, ctx: DecideContext): SentRecord | null {
  const window = ctx.settings.duplicateWindowSeconds * 1000;
  for (let i = memory.sent.length - 1; i >= 0; i--) {
    const s = memory.sent[i];
    if (ctx.now - s.at > window) break;
    if (insight.priority >= COMM_PRIORITY.critical) continue;
    const cooldown = ctx.settings.categoryCooldownSeconds[insight.category] * 1000;
    if (s.key === insight.key && ctx.now - s.at < Math.max(cooldown, 60_000) && !changedFacts(s.facts, insight.facts)) return s;
    if (similarity(s.message, insight.message) >= ctx.settings.duplicateSimilarity && (s.corner ?? null) === (insight.corner ?? null)) return s;
  }
  return null;
}

// Whether the numbers behind a message moved enough to be news: any number changed by over a quarter (and over 0.3
// of its unit), or any other value changed
export function changedFacts(before: Insight['facts'], after: Insight['facts']): boolean {
  for (const [k, v] of Object.entries(after)) {
    const b = before[k];
    if (typeof v === 'number' && typeof b === 'number') {
      const diff = Math.abs(v - b);
      if (diff > 0.3 && diff > Math.abs(b) * 0.25) return true;
    } else if (v !== b && v !== undefined) return true;
  }
  return false;
}

// A critical warning already given that this one repeats: same key, inside its reminder time, not worse
function repeatedWarning(insight: Insight, memory: EngineMemory, ctx: DecideContext): SentRecord | null {
  const reminder = ctx.settings.critical.reminderSeconds * 1000;
  for (let i = memory.sent.length - 1; i >= 0; i--) {
    const s = memory.sent[i];
    if (s.key !== insight.key) continue;
    if (ctx.now - s.at >= reminder) return null;
    if ((insight.level ?? 0) > (s.level ?? 0)) return null;
    return s;
  }
  return null;
}

// ---- The decision ----

const conversationBusy = (c: ConversationState, now: number, quietMs: number) =>
  c.driverTransmitting ||
  c.awaitingReply ||
  c.engineerSpeaking ||
  (c.lastDriverAt !== null && now - c.lastDriverAt < quietMs) ||
  (c.lastEngineerAt !== null && now - c.lastEngineerAt < quietMs / 2);

const lapKey = (lap: number | null) => String(lap ?? 'none');

// Related messages that can go out as one: the same corner, or the same topic, or fuel with strategy
function related(a: Insight, b: Insight): boolean {
  if (a.corner && b.corner && a.corner === b.corner) return true;
  if (topicOf(a.key) === topicOf(b.key)) return true;
  const pair = new Set([a.category, b.category]);
  return pair.has('fuel') && pair.has('strategy');
}

export function decide(
  memoryIn: EngineMemory,
  proposals: readonly Insight[],
  ctx: DecideContext
): { memory: EngineMemory; decisions: Decision[]; transmission: Transmission | null } {
  const { now, settings, profile } = ctx;
  const p = settings.profiles[profile];
  const memory: EngineMemory = {
    sent: memoryIn.sent.filter((s) => now - s.at <= SENT_KEPT_MS),
    pending: [...memoryIn.pending],
    lastUnsolicitedAt: memoryIn.lastUnsolicitedAt,
    lastByCategory: { ...memoryIn.lastByCategory },
    coachingByLap: Object.fromEntries(Object.entries(memoryIn.coachingByLap).filter(([lap]) => lap === lapKey(ctx.lap))),
  };
  // The driver speaking soon after a message acknowledges it
  if (ctx.conversation.lastDriverAt !== null) {
    for (const s of memory.sent) {
      if (!s.acknowledged && ctx.conversation.lastDriverAt > s.at && ctx.conversation.lastDriverAt - s.at <= ACK_WINDOW_MS) s.acknowledged = true;
    }
  }
  const decisions: Decision[] = [];
  const record = (insight: Insight, outcome: DecisionOutcome, reason: string, score: ScoreBreakdown | null = null) =>
    decisions.push({ insight, outcome, reason, score, workload: ctx.workload, profile, at: now });

  // New proposals replace a waiting one of the same key (the newer facts win)
  for (const insight of proposals) {
    const i = memory.pending.findIndex((q) => q.key === insight.key);
    if (i >= 0) memory.pending.splice(i, 1);
    memory.pending.push({ ...insight, deferredSince: null });
  }

  const quietMs = settings.conversationQuietSeconds * 1000;
  const busy = conversationBusy(ctx.conversation, now, quietMs);
  const eligible: { insight: Insight & { deferredSince: number | null }; score: ScoreBreakdown | null }[] = [];
  const keep: (Insight & { deferredSince: number | null })[] = [];

  for (const insight of memory.pending) {
    const critical = insight.priority >= COMM_PRIORITY.critical;
    if (now > insight.expiresAt) {
      record(insight, 'expired', 'No longer relevant: its moment passed before it could be said');
      continue;
    }
    // A message that has waited past the most it may wait is given up
    if (!critical && insight.deferredSince !== null && now - insight.deferredSince > settings.maxDeferSeconds * 1000) {
      record(insight, 'expired', `Waited ${Math.round((now - insight.deferredSince) / 1000)} s for a moment to say it`);
      continue;
    }
    if (critical) {
      const repeat = repeatedWarning(insight, memory, ctx);
      if (repeat) {
        record(insight, 'suppressedDuplicate', `Already warned ${Math.round((now - repeat.at) / 1000)} s ago and it hasn't got worse`);
        continue;
      }
      if (settings.critical.waitForDriver && ctx.conversation.driverTransmitting) {
        if (insight.deferredSince === null) record(insight, 'deferredConversation', 'Critical: waiting for the driver to finish transmitting');
        keep.push({ ...insight, deferredSince: insight.deferredSince ?? now });
        continue;
      }
      eligible.push({ insight, score: null });
      continue;
    }
    if (insight.dataAgeMs != null && insight.dataAgeMs > settings.staleDataSeconds * 1000) {
      record(insight, 'suppressedStale', `Live data ${Math.round(insight.dataAgeMs / 1000)} s old`);
      continue;
    }
    if (insight.confidence < settings.minConfidence) {
      record(insight, 'suppressedConfidence', `Confidence ${Math.round(insight.confidence * 100)}% is under ${Math.round(settings.minConfidence * 100)}%`);
      continue;
    }
    if (insight.priority <= COMM_PRIORITY.routine) {
      record(insight, 'suppressedLowSignificance', 'Routine information: only said when the driver asks');
      continue;
    }
    if (p.threshold === null || p.routineCooldownSeconds === null) {
      record(insight, 'suppressedLowSignificance', 'On Demand profile: the engineer speaks only when asked');
      continue;
    }
    const dup = duplicateOf(insight, memory, ctx);
    if (dup) {
      record(insight, 'suppressedDuplicate', `Repeats what was said ${Math.round((now - dup.at) / 1000)} s ago: "${dup.message.slice(0, 80)}"`);
      continue;
    }
    if (insight.category === 'coaching' && (memory.coachingByLap[lapKey(ctx.lap)] ?? 0) >= p.maxCoachingPerLap) {
      record(insight, 'suppressedCooldown', `Coaching already given ${p.maxCoachingPerLap}x this lap (profile's most)`);
      continue;
    }
    const score = scoreInsight(insight, memory, ctx);
    if (score.total < p.threshold) {
      record(insight, 'suppressedLowSignificance', `Score ${score.total} is under the profile's ${p.threshold}`, score);
      continue;
    }
    const lastCat = memory.lastByCategory[insight.category];
    const catCooldown = settings.categoryCooldownSeconds[insight.category] * 1000;
    const globalCooldown = p.routineCooldownSeconds * 1000;
    const urgent = insight.priority >= COMM_PRIORITY.strategy && insight.timeSensitivity >= 7;
    if (lastCat != null && now - lastCat < catCooldown) {
      // An urgent strategy call waits the cooldown out while it's still worth saying; anything else is dropped
      if (urgent && insight.expiresAt > lastCat + catCooldown) {
        keep.push(insight);
        continue;
      }
      record(insight, 'suppressedCooldown', `${insight.category} cooldown: ${Math.ceil((catCooldown - (now - lastCat)) / 1000)} s left`, score);
      continue;
    }
    if (memory.lastUnsolicitedAt != null && now - memory.lastUnsolicitedAt < globalCooldown) {
      if (urgent && insight.expiresAt > memory.lastUnsolicitedAt + globalCooldown) {
        keep.push(insight);
        continue;
      }
      record(insight, 'suppressedCooldown', `Profile cooldown: ${Math.ceil((globalCooldown - (now - memory.lastUnsolicitedAt)) / 1000)} s left`, score);
      continue;
    }
    if (busy) {
      if (insight.deferredSince === null) record(insight, 'deferredConversation', 'Waiting for the conversation to finish', score);
      keep.push({ ...insight, deferredSince: insight.deferredSince ?? now });
      continue;
    }
    if (!workloadAllows(ctx.workload, urgent)) {
      if (insight.deferredSince === null) record(insight, 'deferredWorkload', `Driver workload ${ctx.workload}: waiting for a straight`, score);
      keep.push({ ...insight, deferredSince: insight.deferredSince ?? now });
      continue;
    }
    eligible.push({ insight, score });
  }

  // The one call this moment: the most important eligible message (critical first), then the highest score
  eligible.sort((a, b) => b.insight.priority - a.insight.priority || (b.score?.total ?? 0) - (a.score?.total ?? 0) || a.insight.createdAt - b.insight.createdAt);
  const chosen = eligible[0];
  let transmission: Transmission | null = null;
  if (chosen) {
    const folded: (typeof eligible)[number][] = [];
    const critical = chosen.insight.priority >= COMM_PRIORITY.critical;
    if (settings.aggregation && !critical) {
      for (const other of eligible.slice(1)) {
        if (other.insight.priority >= COMM_PRIORITY.critical) continue;
        // Related, and found within the aggregation window of each other
        if (Math.abs(other.insight.createdAt - chosen.insight.createdAt) > settings.aggregationSeconds * 1000) continue;
        if (related(chosen.insight, other.insight) && folded.length < 2) folded.push(other);
      }
    }
    const parts = [chosen, ...folded];
    transmission = {
      id: chosen.insight.id,
      message: parts.map((x) => x.insight.message).join(' '),
      priority: chosen.insight.priority,
      category: chosen.insight.category,
      keys: parts.map((x) => x.insight.key),
      insightIds: parts.map((x) => x.insight.id),
    };
    record(chosen.insight, 'transmitted', critical ? 'Critical warning: bypasses cooldowns and workload' : folded.length ? `Sent with ${folded.length} related message(s)` : 'Eligible', chosen.score);
    for (const f of folded) record(f.insight, 'aggregated', `Folded into the call about ${chosen.insight.key}`, f.score);
    for (const x of parts) {
      memory.sent.push({
        key: x.insight.key,
        category: x.insight.category,
        message: x.insight.message,
        corner: x.insight.corner ?? null,
        priority: x.insight.priority,
        level: x.insight.level ?? null,
        facts: x.insight.facts,
        at: now,
        lap: ctx.lap,
        acknowledged: false,
      });
      memory.lastByCategory[x.insight.category] = now;
      if (x.insight.category === 'coaching') memory.coachingByLap[lapKey(ctx.lap)] = (memory.coachingByLap[lapKey(ctx.lap)] ?? 0) + 1;
    }
    if (!critical) memory.lastUnsolicitedAt = now;
    // Everything else eligible waits for the next moment (the cooldown then decides)
    const used = new Set(parts.map((x) => x.insight.id));
    for (const e of eligible) if (!used.has(e.insight.id)) keep.push(e.insight);
  }
  memory.pending = keep;
  return { memory, decisions, transmission };
}

// The words the engineer gets for an unsolicited call: marked as RacingCoach's, not the driver's, so the agent says
// it in its own voice and doesn't answer it as a question (docs/live-radio.md, Proactive calls)
export const RADIO_CALL_HEADER = '[RacingCoach radio call: not the driver speaking.';

export function radioCallText(t: Transmission): string {
  const how =
    t.priority >= COMM_PRIORITY.critical
      ? 'Urgent: tell the driver now in one short sentence.'
      : 'Tell the driver this now as their race engineer in one or two short sentences, in your own words, then stop. Do not ask a question.';
  return `${RADIO_CALL_HEADER} ${how}] ${t.message}`;
}
