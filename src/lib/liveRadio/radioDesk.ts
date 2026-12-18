import { measureCollectorSession } from '../collectorSession';
import { readDriverInputs } from '../liveRacing';
import type { Units } from '../units';
import { activeProfile, profileIntensity, type CommProfile, type SessionKind } from './comms';
import { markCommunicated, emptyCoaching, updateCoaching, type CoachingState, type MeasuredArea, type ObjectiveStatus } from './coaching';
import { getCommsSettings, getProfileChoice, logDecisions } from './commsStore';
import { detectInsights, emptyDetectors, type DetectorState } from './insights';
import { clearRadioActive, markRadioActive, radioActive } from './presence';
import { decide, emptyMemory, radioCallText, type ConversationState, type DecisionOutcome, type EngineMemory, type Insight } from './radioEngine';
import { readRadioSnapshot, type RadioSnapshot } from './snapshot';
import { classifyWorkload, type WorkloadLevel } from './workload';

// The radio desk (docs/live-radio.md, Intelligent Radio Decision Engine): one per driver whose Live Radio is
// connected, in this server's memory. The Live Radio tab polls it every 1.5 s with the conversation's state; each poll
// runs the separated stages:
//   1. telemetry: the driver's live session (snapshot.ts) and last second of inputs, from memory
//   2. analysis: the live detectors (insights.ts) and, after each uploaded lap, the coaching patterns (coaching.ts)
//   3. insights: proposed messages, each with its priority, facts and scoring factors
//   4-6. eligibility, priority and scheduling: the decision engine (radioEngine.ts) with the profile, workload
//        (workload.ts) and conversation
//   7. transmission: the one approved call goes back to the tab, which says it through the unified Race Engineer
// Every decision is logged (commsStore.ts). Nothing here calls an AI model: the engineer's own LLM phrases the call
// only once it's been approved, so a suppressed message costs nothing.

export type DeskCall = { id: string; text: string; priority: number; category: string; keys: string[] };

export type DeskStats = {
  proposed: number;
  transmitted: number;
  critical: number;
  suppressed: number;
  duplicates: number;
  deferred: number;
  expired: number;
  aggregated: number;
  // Distinct laps seen while the radio was on
  laps: number;
  startedAt: number;
};

export type ObjectiveView = {
  area: string;
  cause: string;
  recommendation: string;
  evidence: string;
  lossPerLap: number;
  lapsObserved: number;
  // Time lost on each lap since it was said (s), oldest first
  trend: number[];
  status: ObjectiveStatus;
};

export type DeskStatus = {
  live: boolean;
  session: SessionKind;
  profile: CommProfile;
  automatic: boolean;
  intensity: number;
  workload: WorkloadLevel;
  // Messages waiting for a moment to be said
  waiting: number;
  // Laps being measured for coaching right now
  analyzing: boolean;
};

export type DeskAnswer = {
  calls: DeskCall[];
  // What the driver said on the collector's radio button, for the tab to pass to the engineer as the driver's words
  driverMessages: { id: string; text: string }[];
  status: DeskStatus;
  objective: ObjectiveView | null;
  stats: DeskStats;
  recent: { at: number; key: string; category: string; decision: DecisionOutcome; reason: string }[];
};

type Desk = {
  userId: number;
  role: string;
  units: Units;
  radioSessionId: string | null;
  detectors: DetectorState;
  memory: EngineMemory;
  coaching: CoachingState;
  areas: MeasuredArea[] | null;
  // Proposals found between polls (coaching after a lap upload)
  incoming: Insight[];
  forwarded: { id: string; text: string }[];
  // The current session's uploaded laps (clientLapIds, oldest first), for coaching and the engineering team
  laps: { key: string; ids: string[] };
  measuring: boolean;
  override: CommProfile | null;
  overrideLoaded: boolean;
  stats: DeskStats;
  lapsSeen: Set<number>;
  recent: DeskAnswer['recent'];
  lastPollAt: number;
};

// A desk not polled for this long starts over (a new day, a new car)
const DESK_IDLE_MS = 15 * 60_000;
// Laps measured for coaching, the newest
const COACHING_LAPS = 12;

const g = globalThis as unknown as { liveRadioDesks?: Map<number, Desk> };
const desks = (g.liveRadioDesks ??= new Map());

function newDesk(userId: number, role: string, units: Units, now: number): Desk {
  return {
    userId,
    role,
    units,
    radioSessionId: null,
    detectors: emptyDetectors(),
    memory: emptyMemory(),
    coaching: emptyCoaching(),
    areas: null,
    incoming: [],
    forwarded: [],
    laps: { key: '', ids: [] },
    measuring: false,
    override: null,
    overrideLoaded: false,
    stats: { proposed: 0, transmitted: 0, critical: 0, suppressed: 0, duplicates: 0, deferred: 0, expired: 0, aggregated: 0, laps: 0, startedAt: now },
    lapsSeen: new Set(),
    recent: [],
    lastPollAt: now,
  };
}

function deskFor(userId: number, role: string, units: Units, now: number): Desk {
  let desk = desks.get(userId);
  if (!desk || now - desk.lastPollAt > DESK_IDLE_MS) {
    desk = newDesk(userId, role, units, now);
    desks.set(userId, desk);
  }
  desk.role = role;
  desk.units = units;
  return desk;
}

const sessionKind = (snap: RadioSnapshot): SessionKind => snap.profile;

// The browser's view of the conversation, in ms ago (so the two clocks never have to agree)
export type ConversationReport = {
  driverTransmitting: boolean;
  engineerSpeaking: boolean;
  awaitingReply: boolean;
  driverAgoMs: number | null;
  engineerAgoMs: number | null;
};

export async function runDesk(user: { id: number; role: string }, units: Units, radioSessionId: string | null, report: ConversationReport): Promise<DeskAnswer & { snapshot: RadioSnapshot; engineer: Awaited<ReturnType<typeof readRadioSnapshot>>['engineer'] }> {
  const now = Date.now();
  markRadioActive(user.id, now);
  const desk = deskFor(user.id, user.role, units, now);
  desk.lastPollAt = now;
  if (radioSessionId) desk.radioSessionId = radioSessionId;
  if (!desk.overrideLoaded) {
    desk.override = await getProfileChoice(user.id).catch(() => null);
    desk.overrideLoaded = true;
  }
  const settings = await getCommsSettings();
  const { snapshot, engineer } = await readRadioSnapshot(user.id, units);
  const session = sessionKind(snapshot);
  const { profile, automatic } = activeProfile(settings, session, desk.override);

  // Analysis: the live detectors on this snapshot, and the coaching found since the last poll
  const detected = detectInsights(desk.detectors, snapshot, settings, now);
  desk.detectors = detected.state;
  const proposals = [...detected.insights, ...desk.incoming];
  desk.incoming = [];
  if (snapshot.lap !== null && snapshot.live) desk.lapsSeen.add(snapshot.lap);

  // Workload from the last second of inputs, the corner, the cars around and the race start
  const inputs = readDriverInputs(user.id);
  const liveGap = (n: RadioSnapshot['ahead']) => (n && n.gapFrom === 'liveTiming' && n.gapSeconds !== null ? Math.abs(n.gapSeconds) : null);
  const gaps = [liveGap(snapshot.ahead), liveGap(snapshot.behind)].filter((x): x is number => x !== null);
  const workload = snapshot.live
    ? classifyWorkload(
        {
          samples: inputs?.samples ?? [],
          ageMs: inputs?.ageMs ?? null,
          onTrack: snapshot.onTrack,
          onPitRoad: snapshot.onPitRoad,
          inCorner: snapshot.corner === null ? null : snapshot.corner.startsWith('in '),
          nearestCarSeconds: gaps.length ? Math.min(...gaps) : null,
          raceStart: snapshot.profile === 'race' && (snapshot.lap ?? 0) <= 1,
        },
        settings.workloadSensitivity
      )
    : { level: 'low' as WorkloadLevel, reasons: ['no live session'] };

  const conversation: ConversationState = {
    driverTransmitting: report.driverTransmitting,
    engineerSpeaking: report.engineerSpeaking,
    awaitingReply: report.awaitingReply,
    lastDriverAt: report.driverAgoMs === null ? null : now - report.driverAgoMs,
    lastEngineerAt: report.engineerAgoMs === null ? null : now - report.engineerAgoMs,
  };
  const result = decide(desk.memory, proposals, { now, profile, settings, workload: workload.level, conversation, lap: snapshot.lap });
  desk.memory = result.memory;
  logDecisions(user.id, desk.radioSessionId, result.decisions);

  const s = desk.stats;
  s.proposed += proposals.length;
  s.laps = desk.lapsSeen.size;
  for (const d of result.decisions) {
    if (d.outcome === 'transmitted') {
      s.transmitted += 1;
      if (d.insight.priority >= 100) s.critical += 1;
    } else if (d.outcome === 'suppressedDuplicate') {
      s.duplicates += 1;
      s.suppressed += 1;
    } else if (d.outcome.startsWith('suppressed')) s.suppressed += 1;
    else if (d.outcome.startsWith('deferred')) s.deferred += 1;
    else if (d.outcome === 'expired') s.expired += 1;
    else if (d.outcome === 'aggregated') s.aggregated += 1;
    desk.recent.push({ at: d.at, key: d.insight.key, category: d.insight.category, decision: d.outcome, reason: d.reason });
  }
  desk.recent = desk.recent.slice(-30);

  const calls: DeskCall[] = [];
  if (result.transmission) {
    const t = result.transmission;
    calls.push({ id: t.id, text: radioCallText(t), priority: t.priority, category: t.category, keys: t.keys });
    desk.coaching = markCommunicated(desk.coaching, t.keys, desk.areas);
  }
  const driverMessages = desk.forwarded;
  desk.forwarded = [];

  const o = desk.coaching.objective;
  return {
    snapshot,
    engineer,
    calls,
    driverMessages,
    status: {
      live: snapshot.live,
      session,
      profile,
      automatic,
      intensity: profileIntensity(profile),
      workload: workload.level,
      waiting: desk.memory.pending.length,
      analyzing: desk.measuring,
    },
    objective: o
      ? {
          area: o.area,
          cause: o.cause,
          recommendation: o.recommendation,
          evidence: o.evidence,
          lossPerLap: Math.round(o.lossPerLap * 100) / 100,
          lapsObserved: o.runsAtCommunicated === null ? o.laps : o.lossesAfter.length,
          trend: o.lossesAfter.map((x) => Math.round(x * 100) / 100),
          status: o.status,
        }
      : null,
    stats: { ...s },
    recent: desk.recent.slice(-12),
  };
}

// The driver picked a profile (null: automatic) on the Live Radio tab
export function setDeskProfile(userId: number, profile: CommProfile | null): void {
  const desk = desks.get(userId);
  if (desk) {
    desk.override = profile;
    desk.overrideLoaded = true;
  }
}

export function endDesk(userId: number): void {
  clearRadioActive(userId);
}

// What the driver said on the collector's radio button while Live Radio is connected: handed to the tab on its next
// poll, which passes it to the unified Race Engineer as the driver's own words
export function forwardDriverRadio(userId: number, text: string): void {
  const desk = desks.get(userId);
  if (!desk || !radioActive(userId)) return;
  desk.forwarded.push({ id: `d${Date.now().toString(36)}`, text: text.slice(0, 500) });
  if (desk.forwarded.length > 5) desk.forwarded.shift();
}

// The session's uploaded laps, oldest first: the engineering team looks at them when the driver asks (tools.ts)
export function sessionLapIds(userId: number): string[] {
  return desks.get(userId)?.laps.ids ?? [];
}

// A lap was uploaded (POST /api/collector/laps): while Live Radio is connected, the session's laps are measured again
// through the track's focus areas and the coaching patterns brought up to date. Never throws, never waits the upload
export function radioLapUploaded(
  userId: number,
  lap: { clientLapId: string; subSessionId: number; sessionNum: number; trackKey?: string | null; track: string; pitRoad: boolean }
): void {
  const desk = desks.get(userId);
  if (!desk || !radioActive(userId)) return;
  const key = `${lap.subSessionId}|${lap.sessionNum}|${lap.trackKey ?? lap.track}`;
  if (desk.laps.key !== key) desk.laps = { key, ids: [] };
  if (!desk.laps.ids.includes(lap.clientLapId)) desk.laps.ids = [...desk.laps.ids, lap.clientLapId].slice(-30);
  if (lap.pitRoad || desk.measuring) return;
  desk.measuring = true;
  void (async () => {
    try {
      const ids = desk.laps.ids.slice(-COACHING_LAPS);
      if (ids.length < 3) return;
      const measured = await measureCollectorSession(userId, ids, desk.role);
      const areas: MeasuredArea[] =
        measured?.session?.areas.map((a) => ({
          name: a.name,
          runs: a.runs.map((r) => ({
            lap: r.lap,
            seconds: r.seconds,
            brakeFeet: r.brakeFeet,
            maxBrakePct: r.maxBrakePct,
            minSpeedMph: r.minSpeedMph,
            exitSpeedMph: r.exitSpeedMph,
            throttle: r.throttle ? { pickupFeet: r.throttle.pickupFeet } : null,
          })),
        })) ?? [];
      if (!areas.length) return;
      const settings = await getCommsSettings();
      const { snapshot } = await readRadioSnapshot(userId, desk.units);
      const { profile } = activeProfile(settings, sessionKind(snapshot), desk.override);
      const now = Date.now();
      const update = updateCoaching(desk.coaching, key, areas, settings.profiles[profile], settings, desk.units, now, snapshot.lap);
      desk.coaching = update.state;
      desk.areas = areas;
      desk.incoming.push(...update.insights);
    } catch (error) {
      console.error('Live Radio coaching analysis failed:', error instanceof Error ? error.message : error);
    } finally {
      desk.measuring = false;
    }
  })();
}
