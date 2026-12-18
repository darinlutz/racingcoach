// Live Radio's coaching intelligence (docs/live-radio.md, Coaching intelligence): patterns across laps, not single
// mistakes. After each uploaded lap the session's laps are measured through the track's focus areas (the same
// measurement as Debrief Coach and the In-Car AI Coach, measureCollectorSession), and this module finds the corner
// that loses the most time against the driver's own best run there lap after lap, and why (braking, minimum speed,
// throttle pickup, exit speed), with the numbers. One primary objective at a time: it's proposed to the decision
// engine (radioEngine.ts), and once said the next laps are watched: better by enough is praised and the objective
// achieved; no change after a few laps is reassessed once with refined advice, then dropped for the next one.
// Brake figures are never hedged: to the nearest 5 ft or whole meters (AGENTS.md). Never a place on the track other
// than the focus area's name. Pure.

import { COMM_PRIORITY, type CommsSettings, type ProfileSettings } from './comms.ts';
import type { Insight } from './radioEngine.ts';

// One lap through one focus area: the subset of Debrief Coach's run the coach needs
export type AreaRun = {
  lap: string;
  seconds: number;
  brakeFeet: number | null;
  maxBrakePct?: number;
  minSpeedMph: number;
  exitSpeedMph: number;
  throttle?: { pickupFeet: number | null } | null;
};
export type MeasuredArea = { name: string; runs: AreaRun[] };

export const COACHING_CAUSES = ['brakingLate', 'brakingEarly', 'lowMinSpeed', 'lateThrottle', 'lowExit', 'consistency'] as const;
export type CoachingCause = (typeof COACHING_CAUSES)[number];

export const OBJECTIVE_STATUSES = ['identified', 'communicated', 'monitoring', 'improving', 'achieved', 'reassessment'] as const;
export type ObjectiveStatus = (typeof OBJECTIVE_STATUSES)[number];

export type Observation = {
  area: string;
  cause: CoachingCause;
  // Average time lost a lap through the area over the recent laps, to the best run there (s)
  lossPerLap: number;
  laps: number;
  recommendation: string;
  evidence: string;
  facts: Record<string, number | string | null>;
};

export type CoachingObjective = Observation & {
  status: ObjectiveStatus;
  // Runs through the area when it was found, and when it was said (null until then)
  runsAtIdentified: number;
  runsAtCommunicated: number | null;
  // Time lost on each run since it was said
  lossesAfter: number[];
  refined: boolean;
  praised: boolean;
};

export type CoachingState = {
  session: string | null;
  objective: CoachingObjective | null;
  // Objectives closed this session, newest last
  history: { area: string; cause: CoachingCause; status: ObjectiveStatus; lossBefore: number; lossAfter: number | null }[];
};

export const emptyCoaching = (): CoachingState => ({ session: null, objective: null, history: [] });

type Units = 'standard' | 'metric';

// Brake distances to the nearest 5 ft, or whole meters; speeds whole mph or km/h
const dist = (feet: number, units: Units) => (units === 'metric' ? `${Math.max(1, Math.round(Math.abs(feet) * 0.3048))} m` : `${Math.max(5, Math.round(Math.abs(feet) / 5) * 5)} ft`);
const speed = (mph: number, units: Units) => (units === 'metric' ? `${Math.round(Math.abs(mph) * 1.609344)} km/h` : `${Math.round(Math.abs(mph))} mph`);
const tenths = (s: number) => {
  const t = Math.round(s * 10);
  return t < 1 ? 'under a tenth' : t < 10 ? `${t} tenth${t === 1 ? '' : 's'}` : `${s.toFixed(1)} seconds`;
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const r2 = (n: number) => Math.round(n * 100) / 100;

// The pattern in each area over the last `laps` runs, against the best run there; the worst first
export function observe(areas: readonly MeasuredArea[], profile: Pick<ProfileSettings, 'coachingMinLossSeconds' | 'coachingMinLaps'>, units: Units): Observation[] {
  const laps = Math.max(2, profile.coachingMinLaps);
  const out: Observation[] = [];
  for (const area of areas) {
    const runs = area.runs.filter((r) => Number.isFinite(r.seconds) && r.seconds > 0);
    if (runs.length < laps + 1) continue;
    const best = runs.reduce((b, r) => (r.seconds < b.seconds ? r : b));
    const recent = runs.slice(-laps).filter((r) => r !== best);
    if (recent.length < laps) continue;
    const losses = recent.map((r) => r.seconds - best.seconds);
    const loss = mean(losses);
    // A pattern: lost on (nearly) every recent lap, by enough on average
    const lossyLaps = losses.filter((l) => l >= profile.coachingMinLossSeconds * 0.5).length;
    if (loss < profile.coachingMinLossSeconds || lossyLaps < Math.min(laps, recent.length)) continue;
    const avg = (f: (r: AreaRun) => number | null | undefined) => {
      const xs = recent.map(f).filter((x): x is number => x != null && Number.isFinite(x));
      return xs.length === recent.length ? mean(xs) : null;
    };
    const brakeDiff = best.brakeFeet != null ? (avg((r) => r.brakeFeet) ?? NaN) - best.brakeFeet : NaN;
    const minDiff = (avg((r) => r.minSpeedMph) ?? NaN) - best.minSpeedMph;
    const exitDiff = (avg((r) => r.exitSpeedMph) ?? NaN) - best.exitSpeedMph;
    const pickupBest = best.throttle?.pickupFeet ?? null;
    const pickupDiff = pickupBest != null ? (avg((r) => r.throttle?.pickupFeet) ?? NaN) - pickupBest : NaN;
    const facts: Observation['facts'] = {
      lossPerLap: r2(loss),
      laps: recent.length,
      bestLap: best.lap,
      brakeFeetDiff: Number.isFinite(brakeDiff) ? Math.round(brakeDiff) : null,
      minSpeedMphDiff: Number.isFinite(minDiff) ? Math.round(minDiff * 10) / 10 : null,
      exitSpeedMphDiff: Number.isFinite(exitDiff) ? Math.round(exitDiff * 10) / 10 : null,
      throttlePickupFeetDiff: Number.isFinite(pickupDiff) ? Math.round(pickupDiff) : null,
    };
    const where = `through ${area.name}`;
    const lossText = `${tenths(loss)} a lap ${where} against your best run there (measured over the last ${recent.length} laps)`;
    let cause: CoachingCause = 'consistency';
    let rec = `Repeat what you did on your best run ${where}; no single input explains the time.`;
    let evidence = `Losing ${lossText}.`;
    // Braking later than the best run and slower in the middle: overshooting; braking earlier: over-slowing the entry
    if (Number.isFinite(brakeDiff) && brakeDiff >= 15 && (Number.isNaN(minDiff) || minDiff <= 0)) {
      cause = 'brakingLate';
      rec = `Brake ${dist(brakeDiff, units)} earlier ${where} and carry the speed through the middle.`;
      evidence = `Losing ${lossText}: braking ${dist(brakeDiff, units)} later than your best run${Number.isFinite(minDiff) && minDiff <= -1 ? ` and ${speed(minDiff, units)} slower at the minimum` : ''}.`;
    } else if (Number.isFinite(brakeDiff) && brakeDiff <= -15) {
      cause = 'brakingEarly';
      rec = `Brake ${dist(brakeDiff, units)} later ${where}; your best run shows the car stops in time.`;
      evidence = `Losing ${lossText}: braking ${dist(brakeDiff, units)} earlier than your best run.`;
    } else if (Number.isFinite(pickupDiff) && pickupDiff >= 20) {
      cause = 'lateThrottle';
      rec = `Get back to throttle ${dist(pickupDiff, units)} sooner ${where}; rotate the car earlier so you can.`;
      evidence = `Losing ${lossText}: throttle back on ${dist(pickupDiff, units)} later than your best run.`;
    } else if (Number.isFinite(minDiff) && minDiff <= -2) {
      cause = 'lowMinSpeed';
      rec = `Release the brake a little earlier ${where} and carry more minimum speed.`;
      evidence = `Losing ${lossText}: minimum speed ${speed(minDiff, units)} lower than your best run.`;
    } else if (Number.isFinite(exitDiff) && exitDiff <= -2) {
      cause = 'lowExit';
      rec = `Prioritize the exit ${where}: straighten the wheel and commit to throttle earlier.`;
      evidence = `Losing ${lossText}: exit speed ${speed(exitDiff, units)} lower than your best run.`;
    }
    out.push({ area: area.name, cause, lossPerLap: loss, laps: recent.length, recommendation: rec, evidence, facts });
  }
  return out.sort((a, b) => b.lossPerLap - a.lossPerLap);
}

let seq = 0;

function insightFor(o: CoachingObjective, kind: 'coach' | 'refine' | 'praise', now: number, lap: number | null, settings: CommsSettings): Insight {
  const id = `c${now.toString(36)}${(seq++ % 1296).toString(36).padStart(2, '0')}`;
  if (kind === 'praise') {
    const after = mean(o.lossesAfter);
    const gained = Math.max(0, o.lossPerLap - after);
    return {
      id,
      key: `feedback.${o.area}.${o.cause}`,
      category: 'feedback',
      priority: COMM_PRIORITY.feedback,
      message: `Improvement ${'through ' + o.area}: since the advice, losing ${tenths(after)} a lap there instead of ${tenths(o.lossPerLap)}, about ${tenths(gained)} a lap gained (measured over ${o.lossesAfter.length} laps). Acknowledge it briefly.`,
      facts: { area: o.area, lossBefore: r2(o.lossPerLap), lossAfter: r2(after), laps: o.lossesAfter.length },
      // Closing the loop on advice the driver acted on is worth a word in practice; in a race it must be clear-cut
      severity: Math.min(24, 14 + Math.round(gained * 30)),
      actionability: 12,
      timeSensitivity: 6,
      confidence: 0.85,
      corner: o.area,
      lap,
      createdAt: now,
      expiresAt: now + settings.expirySeconds.feedback * 1000,
      dataAgeMs: null,
    };
  }
  const refine = kind === 'refine';
  return {
    id,
    key: `coach.${o.area}.${o.cause}${refine ? '.refine' : ''}`,
    category: 'coaching',
    priority: COMM_PRIORITY.coaching,
    message: refine
      ? `Coaching follow-up: still ${o.evidence.replace(/^Losing /, 'losing ')} The earlier advice hasn't changed it yet. Refine it: ${o.recommendation} Give one simple reference to aim for.`
      : `Coaching: ${o.evidence} ${o.recommendation}`,
    facts: { area: o.area, cause: o.cause, ...o.facts },
    severity: Math.min(30, 10 + Math.round(o.lossPerLap * 60)),
    actionability: 22,
    timeSensitivity: 3,
    confidence: o.laps >= 3 ? 0.85 : 0.7,
    corner: o.area,
    lap,
    createdAt: now,
    expiresAt: now + settings.expirySeconds.coaching * 1000,
    dataAgeMs: null,
  };
}

// After each measurement of the session's laps: the objective's progress and what (if anything) to propose
export function updateCoaching(
  stateIn: CoachingState,
  session: string,
  areas: readonly MeasuredArea[],
  profile: ProfileSettings,
  settings: CommsSettings,
  units: Units,
  now: number,
  lap: number | null
): { state: CoachingState; insights: Insight[] } {
  const state: CoachingState = stateIn.session === session ? { ...stateIn, history: [...stateIn.history] } : { ...emptyCoaching(), session };
  const insights: Insight[] = [];
  if (profile.maxCoachingPerLap <= 0) return { state, insights };
  const close = (o: CoachingObjective, status: ObjectiveStatus) => {
    state.history = [...state.history, { area: o.area, cause: o.cause, status, lossBefore: r2(o.lossPerLap), lossAfter: o.lossesAfter.length ? r2(mean(o.lossesAfter)) : null }].slice(-20);
    state.objective = null;
  };

  let o = state.objective ? { ...state.objective, lossesAfter: [...state.objective.lossesAfter] } : null;
  if (o) {
    const area = areas.find((a) => a.name === o!.area);
    const runs = area?.runs.filter((r) => r.seconds > 0) ?? [];
    if (!area) {
      close(o, 'reassessment');
      o = null;
    } else if (o.runsAtCommunicated === null) {
      // Not said yet: proposed again each lap for up to three laps, then given up for a fresher one
      if (runs.length - o.runsAtIdentified >= 3) {
        close(o, 'reassessment');
        o = null;
      } else {
        insights.push(insightFor(o, 'coach', now, lap, settings));
      }
    } else {
      const best = Math.min(...runs.map((r) => r.seconds));
      o.lossesAfter = runs.slice(o.runsAtCommunicated).map((r) => r.seconds - best);
      const n = o.lossesAfter.length;
      const after = n ? mean(o.lossesAfter) : null;
      const improved = after !== null && after <= o.lossPerLap - Math.max(0.05, o.lossPerLap * 0.4);
      if (n === 0) o.status = 'communicated';
      else if (improved && n >= 2) {
        o.status = 'improving';
        if (!o.praised) {
          o.praised = true;
          insights.push(insightFor(o, 'praise', now, lap, settings));
        }
        if (n >= 3 && (after! <= profile.coachingMinLossSeconds * 0.5 || after! <= o.lossPerLap * 0.3)) o.status = 'achieved';
      } else if (n >= 4 && !improved) {
        if (!o.refined) {
          o.refined = true;
          o.status = 'reassessment';
          insights.push(insightFor(o, 'refine', now, lap, settings));
        } else {
          // Refined and still no change: dropped, for the next pattern
          close(o, 'reassessment');
          o = null;
        }
      } else if (o.status !== 'reassessment') o.status = 'monitoring';
      if (o && o.status === 'achieved') {
        state.objective = o;
        close(o, 'achieved');
        o = null;
      }
    }
  }

  // No objective: the worst pattern becomes the next, skipping one just closed in the same area and cause
  if (!o) {
    const recent = new Set(state.history.slice(-2).map((h) => `${h.area}|${h.cause}`));
    const next = observe(areas, profile, units).find((x) => !recent.has(`${x.area}|${x.cause}`));
    if (next) {
      const runs = areas.find((a) => a.name === next.area)!.runs.filter((r) => r.seconds > 0).length;
      o = { ...next, status: 'identified', runsAtIdentified: runs, runsAtCommunicated: null, lossesAfter: [], refined: false, praised: false };
      insights.push(insightFor(o, 'coach', now, lap, settings));
    }
  }
  state.objective = o;
  return { state, insights };
}

// The decision engine said something about the objective's corner: the objective's laps count from here
export function markCommunicated(stateIn: CoachingState, keys: readonly string[], areas: readonly MeasuredArea[] | null): CoachingState {
  const o = stateIn.objective;
  if (!o || !keys.some((k) => k.startsWith(`coach.${o.area}.`))) return stateIn;
  if (o.runsAtCommunicated !== null && !keys.some((k) => k.endsWith('.refine'))) return stateIn;
  const runs = areas?.find((a) => a.name === o.area)?.runs.filter((r) => r.seconds > 0).length ?? o.runsAtIdentified;
  // A refinement starts the watch over
  return { ...stateIn, objective: { ...o, status: 'communicated', runsAtCommunicated: runs, lossesAfter: [], praised: o.praised } };
}
