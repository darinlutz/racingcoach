import { areaTurns } from '../focusAreaTurns.ts';
import { clipFor, importanceOf } from './importance.ts';
import { buildRaceModel, STEP, type CarLine, type RaceModel } from './raceModel.ts';
import type { Timeline } from './timelineFormat.ts';
import { DETECTOR_VERSION, type EventTag, type EventType, type Evidence, type Positions, type RaceContext, type RaceEvent, type RaceSummary } from './types.ts';

// The race event detector: what happened in a race, from its timeline, by fixed rules and no AI (docs/ai-race-director.md
// says how each works and what it can't know). The same timeline always gives the same events, so a race can be analyzed
// again when the rules improve. An overtake is two cars changing order on the road, never a change in the standings; what
// is only inferred is a "possible" type with a confidence. Pure.

export const RULES = {
  overtakeHold: 3, // seconds the new order has to last
  attemptAgain: 15, // one failed attempt per pair in this long
  alongside: 0.12, // a gap (s) this small and then 0.4 again was an attempt
  battleGap: 1.0, battleLoose: 2.0, battleGrace: 6, battleMin: 12, battleAfterGreen: 20,
  sideBySideGap: 0.08, sideBySideSeconds: 1.5,
  slowShare: 0.45, slowSeconds: 1.5, recoveredShare: 0.7, slowAfterGreen: 15,
  spinYaw: 1.8, // rad/s, more than any corner asks for
  clusterSeconds: 5, clusterLaps: 0.03, contactLaps: 0.0025,
  strategyWindow: 1200,
};

type Draft = Partial<RaceEvent> & { type: EventType; t: number };
type Trouble = { car: number; kind: 'offTrack' | 'slow' | 'stopped' | 'spin' | 'tow'; start: number; end: number; k: number; pos: number; evidence: Evidence[]; data: Record<string, number | null> };
type Pass = { t: number; k: number; by: CarLine; of: CarLine; before: Positions; after: Positions; ofClassPos: number; ofPos: number };

export type Detection = { events: RaceEvent[]; summary: RaceSummary };

export function detectRace(timeline: Timeline, context: RaceContext): Detection | null {
  const model = buildRaceModel(timeline, context);
  if (!model || model.cars.length === 0) return null;
  const user = context.playerCarIdx != null ? model.byIdx.get(context.playerCarIdx) : undefined;
  const multiclass = new Set(model.cars.map((c) => c.classId)).size > 1;
  const drafts: Draft[] = [];
  const { cars, stepAt, timeOf } = model;
  const length = context.trackLengthM;

  // ---- Running order
  // Every car that has taken part, ahead first; a car that has stopped keeps its place until it's passed
  const rankAt = (car: CarLine, k: number): Positions => {
    let overall = 1;
    let inClass = 1;
    const own = car.progress[k];
    for (const other of cars) {
      if (other === car || other.first > k || other.progress[k] <= own) continue;
      overall++;
      if (other.classId === car.classId) inClass++;
    }
    return { overall, inClass };
  };
  const leaderAt = (k: number, classId?: number) => {
    let best: CarLine | null = null;
    for (const car of cars) if (car.first <= k && (classId === undefined || car.classId === classId) && (!best || car.progress[k] > best.progress[k])) best = car;
    return best;
  };
  const leaderEnds: { lap: number; t: number }[] = []; // when the leader completes each lap
  for (const car of cars) for (const c of car.crossings) if (c.lap >= 2 && (leaderEnds[c.lap - 2] == null || c.t < leaderEnds[c.lap - 2].t)) leaderEnds[c.lap - 2] = c;
  // Laps driven after the checkered flag aren't the race's
  const laps = leaderEnds.filter((l) => l && (model.checkered == null || l.t <= model.checkered + 3));
  const firstLapEnd = model.green != null ? (laps[0]?.t ?? Infinity) : -1;
  // The leader's last lap: from the crossing before the checkered flag
  const lastLapStart = model.checkered != null ? (laps.filter((l) => l.t < model.checkered! - 5).at(-1)?.t ?? model.whiteFlag) : null;
  const lapTags = (t: number): EventTag[] => (t <= firstLapEnd ? ['firstLap'] : lastLapStart != null && t >= lastLapStart ? ['finalLap'] : []);
  const contestTags = (classPos: number, overall: number): EventTag[] =>
    overall === 1 ? ['lead'] : classPos === 1 ? (multiclass ? ['classLead'] : ['lead']) : classPos <= 3 ? ['podium'] : [];

  // ---- Overtakes
  const passes: Pass[] = [];
  const attempts: { t: number; by: CarLine; of: CarLine; held: number }[] = [];
  const pending = new Map<number, Pass>();
  const pairKey = (a: number, b: number) => (a < b ? a * 1000 + b : b * 1000 + a);
  const lastAttempt = new Map<number, number>();
  const attempt = (t: number, by: CarLine, of: CarLine, held: number) => {
    const key = pairKey(by.idx, of.idx);
    if (t - (lastAttempt.get(key) ?? -Infinity) < RULES.attemptAgain) return;
    lastAttempt.set(key, t);
    attempts.push({ t, by, of, held });
  };
  const k0 = stepAt(model.raceFrom);
  const order: CarLine[] = [];
  const holdSteps = RULES.overtakeHold / STEP;
  const settle = (pass: Pass, k: number) => {
    const { by, of, k: at } = pass;
    // Not on the road against each other: one was in the pits, was towed, or had finished
    if ([by, of].some((c) => c.any(at - 4, Math.min(k, at + 6), 'pit') || c.any(at - 6, k, 'jump') || (c.finishedAt != null && pass.t >= c.finishedAt - 0.001))) return;
    passes.push(pass);
  };
  for (let k = k0; k < model.steps; k++) {
    for (const car of cars) if (car.first === k || (k === k0 && car.first < k)) order.push(car);
    if (k === k0) {
      order.sort((a, b) => b.progress[k] - a.progress[k]);
      continue;
    }
    // An insertion sort of the order half a second ago: each swap it makes is one car getting past another
    for (let i = 1; i < order.length; i++) {
      const car = order[i];
      let j = i;
      while (j > 0 && order[j - 1].progress[k] < car.progress[k]) {
        const other = order[j - 1];
        const key = pairKey(car.idx, other.idx);
        const open = pending.get(key);
        const was = other.progress[k - 1] - car.progress[k - 1];
        const now = car.progress[k] - other.progress[k];
        const t = car.first >= k || other.first >= k ? timeOf(k) : timeOf(k - 1) + (STEP * Math.max(0, was)) / Math.max(1e-12, was + now);
        if (open && open.by === other) {
          pending.delete(key);
          if (!model.inCaution(t) && !other.any(open.k - 4, k, 'pit') && !car.any(open.k - 4, k, 'pit') && other.has(k, 'known') && car.has(k, 'known') && !other.any(open.k - 6, k, 'jump') && !car.any(open.k - 6, k, 'jump') && other.finishedAt == null)
            attempt(open.t, other, car, t - open.t);
        } else if (car.first < k && other.first < k) {
          const ahead = order.slice(0, j - 1).filter((c) => c.classId === car.classId).length;
          const same = other.classId === car.classId;
          const otherClassPos = order.slice(0, j - 1).filter((c) => c.classId === other.classId).length + 1;
          pending.set(key, {
            t, k, by: car, of: other, before: { overall: j + 1, inClass: ahead + (same ? 2 : 1) }, after: { overall: j, inClass: ahead + 1 },
            ofClassPos: otherClassPos, ofPos: j,
          });
        }
        order[j] = other;
        j--;
      }
      order[j] = car;
    }
    for (const [key, pass] of pending)
      if (k - pass.k >= holdSteps) {
        pending.delete(key);
        settle(pass, k);
      }
  }
  // The race (or the recording) ending settles what was still open
  for (const pass of pending.values()) if (timeOf(model.steps - 1) - pass.t >= 1) settle(pass, model.steps - 1);
  passes.sort((a, b) => a.t - b.t);

  const speedAt = (car: CarLine, k: number) => (k < 2 || !car.has(k, 'known') || !car.has(k - 2, 'known') || car.any(k - 1, k, 'jump') ? null : (car.progress[k] - car.progress[k - 2]) / (2 * STEP));
  const usual = usualSpeeds(model, speedAt, multiclass);
  const usualAt = (car: CarLine, k: number) => usual.get(car.classId)?.[Math.min(BINS - 1, Math.floor((car.progress[k] % 1) * BINS))] ?? null;
  const troubled = (car: CarLine, k: number) => {
    for (let i = k - 4; i <= k + 2; i++) {
      if (car.has(i, 'off')) return true;
      const speed = i >= 0 && i < model.steps ? speedAt(car, i) : null;
      const normal = speed == null ? null : usualAt(car, i);
      if (speed != null && normal && speed < normal * 0.5) return true;
    }
    return false;
  };
  const official = (pass: Pass): boolean | null => {
    const a = timeline.cars.get(pass.by.idx)!;
    const b = timeline.cars.get(pass.of.idx)!;
    let known: boolean | null = null;
    for (const later of [3, 15, 40, 100]) {
      const [i, j] = [sampleAt(a.t, a.n, (pass.t + later) * 1000), sampleAt(b.t, b.n, (pass.t + later) * 1000)];
      if (i < 0 || j < 0 || !a.pos[i] || !b.pos[j]) continue;
      if (a.pos[i] < b.pos[j]) return true;
      known = false;
    }
    return known;
  };
  const confirmed: (Pass & { subtype: string })[] = [];
  for (const pass of passes) {
    const { by, of, k, t } = pass;
    const seen = [by, of].every((c) => c.has(k, 'known') && c.has(k - 1, 'known'));
    const agrees = official(pass);
    const evidence: Evidence[] = ['runningOrder', ...(agrees ? (['officialOrder'] as const) : [])];
    const base = {
      t, car: by.idx, others: [of.idx], before: pass.before, after: pass.after, evidence,
      data: { officialAgrees: agrees, gapAfter: round(gapSeconds(by, of, Math.min(model.steps - 1, k + 6)) ?? NaN, 2) },
    };
    if (!seen) {
      // They changed places while one of them wasn't seen, so how isn't known. A car that stopped for good is a retirement
      if (of.any(k, Math.min(model.steps - 1, k + 20), 'known')) drafts.push({ ...base, type: 'positionChange', subtype: 'unobserved', confidence: 0.4 });
      continue;
    }
    if (model.inCaution(t)) {
      drafts.push({ ...base, type: 'positionChange', subtype: 'underCaution', confidence: 0.6, tags: ['underCaution'], evidence: [...evidence, 'sessionFlags'] });
      continue;
    }
    const subtype = by.classId !== of.classId ? 'otherClass' : troubled(of, k) ? 'afterTrouble' : 'position';
    confirmed.push({ ...pass, subtype });
    let confidence = 0.78 + (agrees ? 0.14 : agrees === false ? -0.13 : 0);
    if ((base.data.gapAfter as number) > 0.3) confidence += 0.05;
    drafts.push({
      ...base, type: 'overtake', subtype, confidence,
      tags: [...(subtype === 'otherClass' ? (pass.ofPos === 1 ? (['lead'] as const) : []) : contestTags(pass.ofClassPos, pass.ofPos)), ...lapTags(t)],
    });
  }
  // Three or more in half a minute by one car
  for (const car of cars) {
    const own = confirmed.filter((p) => p.by === car && p.subtype !== 'otherClass');
    for (let i = 0; i < own.length; ) {
      let j = i;
      while (j + 1 < own.length && own[j + 1].t - own[i].t <= 30) j++;
      if (j - i >= 2) {
        drafts.push({
          type: 'multipleOvertakes', t: own[j].t, start: own[i].t, end: own[j].t, car: car.idx, others: unique(own.slice(i, j + 1).map((p) => p.of.idx)),
          before: own[i].before, after: own[j].after, confidence: 0.85, evidence: ['runningOrder'], data: { places: j - i + 1 }, tags: lapTags(own[j].t),
        });
        i = j + 1;
      } else i++;
    }
  }

  // ---- Battles
  const battles = findBattles(model, confirmed, (by, of, t) => {
    if (!confirmed.some((p) => Math.abs(p.t - t) < 10 && ((p.by === by && p.of === of) || (p.by === of && p.of === by)))) attempt(t, by, of, 0);
  });
  for (const battle of battles) {
    const tags = [...contestTags(battle.classPos, battle.overall), ...lapTags(battle.end)];
    if (battle.exchanges >= 2) tags.push('repeatedExchanges');
    if (battle.sideSeconds >= RULES.sideBySideSeconds) tags.push('possiblySideBySide');
    drafts.push({
      type: 'battle', subtype: battle.cars.length > 2 ? 'group' : 'pair', t: battle.start, start: battle.start, end: battle.end, car: battle.cars[0], others: battle.cars.slice(1),
      before: { overall: battle.overall, inClass: battle.classPos }, confidence: Math.min(0.95, 0.7 + battle.seconds / 200), evidence: ['runningOrder'], tags,
      data: { seconds: round(battle.seconds, 0), closestGap: round(battle.min, 2), averageGap: round(battle.mean, 2), exchanges: battle.exchanges, alongsideSeconds: round(battle.sideSeconds, 1) },
    });
  }
  for (const a of attempts)
    if (a.by.classId === a.of.classId)
      drafts.push({
        type: 'possibleOvertakeAttempt', t: a.t, car: a.by.idx, others: [a.of.idx], confidence: a.held > 0 ? 0.6 : 0.4, evidence: ['runningOrder'], tags: lapTags(a.t),
        data: { aheadFor: round(a.held, 1) }, before: rankAt(a.by, stepAt(a.t - 1)), after: rankAt(a.by, stepAt(a.t + 5)),
      });

  // ---- Incidents
  drafts.push(...findIncidents(timeline, model, context, { speedAt, usualAt, rankAt, lapTags, contestTags, user }));

  // ---- Pit stops
  const stops: { car: CarLine; entry: number; exit: number }[] = [];
  for (const car of cars)
    for (const pit of car.pits) {
      if (car.finishedAt != null && pit.entry >= car.finishedAt) continue;
      if (model.checkered != null && pit.entry > model.checkered) continue;
      const towed = car.jumps.some((j) => Math.abs(j.t - pit.entry) < 3);
      if (!pit.entrySeen && !towed) continue;
      if (pit.exit != null) stops.push({ car, entry: pit.entry, exit: pit.exit });
      const before = rankAt(car, stepAt(pit.entry - 1));
      const after = pit.exit != null ? rankAt(car, stepAt(pit.exit + 1)) : null;
      drafts.push({
        type: 'pitStop', subtype: pit.exit == null ? 'unfinished' : pit.stall >= 2 ? 'stop' : 'driveThrough', t: pit.entry, start: pit.entry, end: pit.exit ?? pit.entry,
        car: car.idx, before, after, confidence: towed ? 0.6 : 0.95, evidence: ['pitRoad', ...(pit.stall > 0 ? (['trackSurface'] as const) : [])],
        data: { pitRoadSeconds: pit.exit == null ? null : round(pit.exit - pit.entry, 1), stoppedSeconds: pit.stall > 0 ? round(pit.stall, 1) : null, towed, places: after ? after.inClass! - before.inClass! : null },
      });
    }
  // Two cars that stopped near each other and came out the other way round, with no pass between them on the road
  stops.sort((a, b) => a.entry - b.entry);
  for (let i = 0; i < stops.length; i++)
    for (let j = i + 1; j < stops.length && stops[j].entry - stops[i].entry < RULES.strategyWindow; j++) {
      const [first, second] = [stops[i], stops[j]];
      if (first.car === second.car || first.car.classId !== second.car.classId) continue;
      if (stops.some((s) => s !== first && s !== second && (s.car === first.car || s.car === second.car) && s.entry > first.entry && s.entry < second.exit)) continue;
      const [k1, k2] = [stepAt(first.entry - 5), stepAt(Math.max(first.exit, second.exit) + 5)];
      const lapSeconds = medianLap(first.car);
      const lead = first.car.progress[k1] - second.car.progress[k1];
      if (!lapSeconds || Math.abs(lead) * lapSeconds > 6) continue;
      const after = first.car.progress[k2] - second.car.progress[k2];
      if (lead * after >= 0) continue;
      const [gained, lost] = after > 0 ? [first.car, second.car] : [second.car, first.car];
      if (confirmed.some((p) => p.by === gained && p.of === lost && p.t > first.entry - 5 && p.t < timeOf(k2))) continue;
      drafts.push({
        type: 'possibleStrategyGain', t: Math.max(first.exit, second.exit), start: first.entry, end: Math.max(first.exit, second.exit), car: gained.idx, others: [lost.idx],
        before: rankAt(gained, k1), after: rankAt(gained, k2), confidence: 0.6, evidence: ['runningOrder', 'pitRoad'], data: { stoppedFirst: gained === first.car },
      });
    }

  // ---- The race itself
  drafts.push(...raceEvents({ timeline, model, context, rankAt, leaderAt, confirmed, multiclass, user, lastLapStart, laps, firstLapEnd }));

  const events = finish(drafts, { model, context, user, length });
  return { events, summary: summarize({ model, context, user, rankAt, laps, events, timeline, multiclass }) };
}

// ------------------------------------------------------------------------------------------------ helpers

const unique = <T>(list: T[]) => [...new Set(list)];
const round = (n: number, digits = 1): number | null => (Number.isFinite(n) ? Math.round(n * 10 ** digits) / 10 ** digits : null);
const wrapped = (d: number) => d - Math.round(d);

function sampleAt(t: Uint32Array, n: number, ms: number): number {
  let lo = 0;
  let hi = n - 1;
  if (n === 0 || t[0] > ms) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (t[mid] <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// How long after `ahead` the car behind it reaches the same spot, in seconds; null when it's over `most` or not seen
function gapSeconds(ahead: CarLine, behind: CarLine, k: number, most = 8): number | null {
  const target = behind.progress[k];
  if (ahead.progress[k] < target) return null;
  for (let i = k; i > 0 && (k - i) * STEP <= most; i--) {
    if (!ahead.has(i, 'known') || !ahead.has(i - 1, 'known')) return null;
    const [a, b] = [ahead.progress[i - 1], ahead.progress[i]];
    if (a <= target) return (k - i) * STEP + (b > a ? (STEP * (b - target)) / (b - a) : 0);
  }
  return null;
}

export function medianLap(car: CarLine): number | null {
  const times: number[] = [];
  for (let i = 1; i < car.crossings.length; i++) if (car.crossings[i].lap === car.crossings[i - 1].lap + 1 && car.crossings[i - 1].lap >= 2) times.push(car.crossings[i].t - car.crossings[i - 1].t);
  if (times.length === 0) {
    const [a, b] = car.crossings;
    return a && b ? b.t - a.t : null;
  }
  return times.sort((a, b) => a - b)[times.length >> 1];
}

// Each class's median speed (laps a second) round the lap
const BINS = 100;
function usualSpeeds(model: RaceModel, speedAt: (car: CarLine, k: number) => number | null, multiclass: boolean): Map<number, (number | null)[]> {
  const samples = new Map<number, number[][]>();
  const from = model.stepAt(model.raceFrom + RULES.slowAfterGreen);
  // Every step of a short race, enough of a long one
  const stride = Math.max(1, Math.floor(((model.steps - from) * model.cars.length) / 400_000));
  for (const car of model.cars) {
    const id = multiclass ? car.classId : model.cars[0].classId;
    let bins = samples.get(id);
    if (!bins) samples.set(id, (bins = Array.from({ length: BINS }, () => [])));
    for (let k = from; k < model.steps; k += stride) {
      if (!car.has(k, 'known') || car.has(k, 'pit') || car.has(k, 'off') || model.inCaution(model.timeOf(k)) || (car.finishedAt != null && model.timeOf(k) > car.finishedAt)) continue;
      const speed = speedAt(car, k);
      if (speed != null && speed > 0) bins[Math.min(BINS - 1, Math.floor((car.progress[k] % 1) * BINS))].push(speed);
    }
  }
  return new Map([...samples].map(([id, bins]) => [id, bins.map((b) => (b.length < 3 ? null : b.sort((x, y) => x - y)[b.length >> 1]))]));
}

type Battle = { cars: number[]; start: number; end: number; seconds: number; min: number; mean: number; exchanges: number; sideSeconds: number; classPos: number; overall: number };

function findBattles(model: RaceModel, passes: Pass[], attempted: (by: CarLine, of: CarLine, t: number) => void): Battle[] {
  type Open = { a: CarLine; b: CarLine; start: number; last: number; n: number; sum: number; min: number; side: number; classPos: number; overall: number; close: { t: number; by: CarLine; of: CarLine } | null };
  const open = new Map<number, Open>();
  const pairs: (Battle & { sum: number; n: number })[] = [];
  const close = (o: Open) => {
    if (o.last - o.start < RULES.battleMin) return;
    pairs.push({ cars: [o.a.idx, o.b.idx], start: o.start, end: o.last, seconds: o.last - o.start, min: o.min, mean: o.sum / o.n, sum: o.sum, n: o.n, exchanges: 0, sideSeconds: o.side, classPos: o.classPos, overall: o.overall });
  };
  const from = model.stepAt(model.raceFrom + (model.green != null ? RULES.battleAfterGreen : 0));
  const order = model.cars.slice();
  for (let k = from; k < model.steps; k++) {
    const t = model.timeOf(k);
    order.sort((a, b) => b.progress[k] - a.progress[k]);
    if (!model.inCaution(t)) {
      const ahead = new Map<number, { car: CarLine; pos: number }>();
      for (let i = 0; i < order.length; i++) {
        const car = order[i];
        if (car.first > k) continue;
        const front = ahead.get(car.classId);
        const pos = (front?.pos ?? 0) + 1;
        ahead.set(car.classId, { car, pos });
        if (!front || (car.finishedAt != null && t > car.finishedAt) || !car.has(k, 'known') || car.has(k, 'pit') || front.car.has(k, 'pit')) continue;
        if (front.car.finishedAt != null && t > front.car.finishedAt) continue;
        const gap = gapSeconds(front.car, car, k, RULES.battleLoose + 0.5);
        if (gap == null || gap > RULES.battleLoose) continue;
        const key = Math.min(car.idx, front.car.idx) * 1000 + Math.max(car.idx, front.car.idx);
        let o = open.get(key);
        if (!o) {
          if (gap >= RULES.battleGap) continue;
          open.set(key, (o = { a: front.car, b: car, start: t, last: t, n: 0, sum: 0, min: gap, side: 0, classPos: front.pos, overall: i, close: null }));
          o.overall = order.indexOf(front.car) + 1;
        }
        o.n++;
        o.sum += gap;
        o.min = Math.min(o.min, gap);
        o.classPos = Math.min(o.classPos, front.pos);
        if (gap < RULES.battleGap) o.last = t;
        if (gap < RULES.sideBySideGap) o.side += STEP;
        // Right with it, then dropped back: it may have tried
        if (gap < RULES.alongside) o.close ??= { t, by: car, of: front.car };
        else if (gap > 0.4 && o.close) {
          if (t - o.close.t < 10) attempted(o.close.by, o.close.of, o.close.t);
          o.close = null;
        }
      }
    }
    for (const [key, o] of open)
      if (t - o.last > RULES.battleGrace || model.inCaution(t)) {
        open.delete(key);
        close(o);
      }
  }
  for (const o of open.values()) close(o);

  // Pairs sharing a car for most of the time are one battle, up to six cars
  pairs.sort((a, b) => b.seconds - a.seconds);
  const groups: (typeof pairs)[number][] = [];
  for (const pair of pairs) {
    const into = groups.find((g) => {
      const overlap = Math.min(g.end, pair.end) - Math.max(g.start, pair.start);
      return overlap >= 0.6 * Math.min(g.seconds, pair.seconds) && pair.seconds >= 0.4 * g.seconds && g.cars.some((c) => pair.cars.includes(c)) && unique([...g.cars, ...pair.cars]).length <= 6;
    });
    if (!into) {
      groups.push({ ...pair });
      continue;
    }
    into.cars = unique([...into.cars, ...pair.cars]);
    into.start = Math.min(into.start, pair.start);
    into.end = Math.max(into.end, pair.end);
    into.seconds = into.end - into.start;
    into.min = Math.min(into.min, pair.min);
    into.sum += pair.sum;
    into.n += pair.n;
    into.sideSeconds += pair.sideSeconds;
    into.classPos = Math.min(into.classPos, pair.classPos);
    into.overall = Math.min(into.overall, pair.overall);
  }
  return groups.map((g) => ({
    ...g, mean: g.sum / g.n,
    exchanges: passes.filter((p) => p.t >= g.start - 2 && p.t <= g.end + 5 && g.cars.includes(p.by.idx) && g.cars.includes(p.of.idx)).length,
  }));
}

type Tools = {
  speedAt: (car: CarLine, k: number) => number | null; usualAt: (car: CarLine, k: number) => number | null; rankAt: (car: CarLine, k: number) => Positions;
  lapTags: (t: number) => EventTag[]; contestTags: (classPos: number, overall: number) => EventTag[]; user: CarLine | undefined;
};

function findIncidents(timeline: Timeline, model: RaceModel, context: RaceContext, tools: Tools): Draft[] {
  const { speedAt, usualAt, rankAt, lapTags, user } = tools;
  const drafts: Draft[] = [];
  const length = context.trackLengthM;
  const troubles: Trouble[] = [];
  const at = (car: CarLine, t: number) => car.progress[model.stepAt(t)];
  const over = (car: CarLine, t: number) => (car.finishedAt != null && t >= car.finishedAt) || (model.checkered != null && t > model.checkered + 180);

  for (const car of model.cars) {
    for (const off of car.offs) {
      if (off.end - off.start < 0.4 || over(car, off.start) || car.any(model.stepAt(off.start), model.stepAt(off.end), 'pit')) continue;
      troubles.push({ car: car.idx, kind: 'offTrack', start: off.start, end: off.end, k: model.stepAt(off.start), pos: at(car, off.start), evidence: ['trackSurface'], data: { offSeconds: round(off.end - off.start) } });
    }
    // Far slower than the class is there
    const from = Math.max(car.first + 4, model.stepAt(model.raceFrom + (model.green != null ? RULES.slowAfterGreen : 2)));
    let since = -1;
    let low = Infinity;
    let backwards = 0;
    let stoppedFor = 0;
    let fastBefore = 0;
    for (let k = from; k <= model.steps; k++) {
      const t = model.timeOf(k);
      const speed = k < model.steps && !car.has(k, 'pit') && !car.has(k, 'stall') && !model.inCaution(t) && !over(car, t) ? speedAt(car, k) : null;
      const usual = speed == null ? null : usualAt(car, k);
      const share = speed != null && usual ? speed / usual : null;
      if (since < 0) {
        if (share != null && share < RULES.slowShare) {
          since = k;
          low = speed!;
          backwards = 0;
          stoppedFor = 0;
          const was = k >= 4 ? speedAt(car, k - 4) : null;
          fastBefore = was ?? 0;
        } else continue;
      }
      if (share != null) {
        low = Math.min(low, speed!);
        backwards = Math.min(backwards, speed!);
        if (length ? speed! * length < 2 : speed! < usual! * 0.05) stoppedFor += STEP;
      }
      if (share == null || share > RULES.recoveredShare || k === model.steps) {
        const end = model.timeOf(Math.min(k, model.steps - 1));
        const start = model.timeOf(since);
        if (end - start >= RULES.slowSeconds) {
          // Rolling back a few meters, which a car driven off a corner doesn't do
          const reversed = length ? backwards * length < -2 : backwards < -0.0005;
          troubles.push({
            car: car.idx, kind: reversed ? 'spin' : stoppedFor >= 2 ? 'stopped' : 'slow', start: start - 1, end, k: since, pos: car.progress[since], evidence: ['speed'],
            data: { slowest: length ? round(low * length) : null, before: length ? round(fastBefore * length) : null, stoppedSeconds: stoppedFor > 0 ? round(stoppedFor) : null },
          });
        }
        since = -1;
      }
    }
    for (const jump of car.jumps) {
      if (over(car, jump.t)) continue;
      const k = model.stepAt(jump.t);
      const last = Math.max(0, k - 2);
      troubles.push({ car: car.idx, kind: 'tow', start: jump.t, end: jump.t, k: last, pos: car.progress[last], evidence: ['presence', 'trackSurface'], data: {} });
    }
    for (const gone of car.gone) {
      if (gone.fromStall || over(car, gone.t) || (gone.back != null && gone.back - gone.t < 10) || car.jumps.some((j) => j.t >= gone.t && j.t - gone.t < 60)) continue;
      drafts.push({ type: 'leftTheWorld', t: gone.t, end: gone.t, car: car.idx, confidence: 0.9, evidence: ['presence'], data: { awaySeconds: gone.back == null ? null : round(gone.back - gone.t, 0) }, before: rankAt(car, model.stepAt(gone.t)) });
    }
  }

  // The driver's own car says more: how fast it's turning, incident points and measured jolts
  const points: { t: number; start: number; delta: number }[] = [];
  let last: number | null = null;
  let spin: Trouble | null = null;
  for (const p of timeline.player) {
    const t = p.t / 1000;
    if (user && p.inCar && t > model.raceFrom && p.yawRate != null && p.speed != null && p.speed > 5 && Math.abs(p.yawRate) > RULES.spinYaw && !user.has(model.stepAt(t), 'pit') && !over(user, t)) {
      if (spin && t - spin.end < 4) {
        spin.end = t;
        spin.data.yawRate = Math.max(spin.data.yawRate ?? 0, Math.abs(p.yawRate));
      } else troubles.push((spin = { car: user.idx, kind: 'spin', start: t - 0.5, end: t, k: model.stepAt(t), pos: at(user, t), evidence: ['yawRate'], data: { yawRate: round(Math.abs(p.yawRate)) } }));
    }
    if (p.incidents == null) continue;
    if (last != null && p.incidents > last && t >= model.raceFrom - 1) {
      const previous = points.at(-1);
      // iRacing can raise a 2x to a 4x a moment later
      if (previous && t - previous.t < 4) {
        previous.delta += p.incidents - last;
        previous.t = t;
      } else points.push({ t, start: t, delta: p.incidents - last });
    }
    last = p.incidents;
  }

  // Trouble at the same place and time is one incident. Cars that only ran wide aren't in one together
  troubles.sort((a, b) => a.start - b.start);
  const clusters: Trouble[][] = [];
  const near = (a: Trouble, b: Trouble) => Math.abs(wrapped(a.pos - b.pos)) < RULES.clusterLaps;
  for (const trouble of troubles) {
    const own = clusters.findLast((c) => c.some((m) => m.car === trouble.car && trouble.start - m.end < 8));
    const other = clusters.findLast((c) => trouble.kind !== 'offTrack' && trouble.kind !== 'tow' && c.some((m) => m.car !== trouble.car && m.kind !== 'offTrack' && m.kind !== 'tow' && Math.abs(trouble.start - m.start) <= RULES.clusterSeconds && near(m, trouble)));
    if (own && other && own !== other) {
      other.push(...own, trouble);
      clusters.splice(clusters.indexOf(own), 1);
    } else if (own ?? other) (own ?? other)!.push(trouble);
    else clusters.push([trouble]);
  }

  const impacts = timeline.markers.filter((m) => m.kind === 'impact' && typeof m.severity === 'number').map((m) => ({ t: m.t / 1000, severity: Number(m.severity), zone: String(m.zone ?? '') }));
  const nearestTo = (car: CarLine, t: number) => {
    const k = model.stepAt(t);
    let best: CarLine | null = null;
    let least = RULES.contactLaps;
    for (const other of model.cars) {
      if (other === car || !other.has(k, 'known') || other.has(k, 'pit')) continue;
      const d = Math.abs(wrapped(other.progress[k] - car.progress[k]));
      if (d < least) [best, least] = [other, d];
    }
    return best;
  };
  const usedPoints = new Set<number>();
  const KINDS = ['spin', 'stopped', 'slow', 'tow', 'offTrack'] as const;
  const TYPES = { spin: 'possibleSpin', stopped: 'stoppedOnTrack', slow: 'suddenSlowdown', tow: 'towOrReset', offTrack: 'offTrack' } as const;
  const SEVERITY = { spin: 0.5, stopped: 0.6, slow: 0.3, tow: 0.4, offTrack: 0.1 };
  const CONFIDENCE = { spin: 0.6, stopped: 0.85, slow: 0.6, tow: 0.8, offTrack: 0.9 };

  for (const cluster of clusters) {
    cluster.sort((a, b) => a.start - b.start);
    const involved = unique(cluster.map((c) => c.car));
    const kind = KINDS.find((k) => cluster.some((c) => c.kind === k))!;
    const start = cluster[0].start;
    const end = Math.max(...cluster.map((c) => c.end));
    let type: EventType = TYPES[kind];
    let confidence = CONFIDENCE[kind];
    let severity = SEVERITY[kind];
    const evidence = unique(cluster.flatMap((c) => c.evidence));
    const main = cluster.find((c) => c.kind === kind)!;
    if (kind === 'spin' && evidence.includes('yawRate')) confidence = 0.85;
    const data: RaceEvent['data'] = Object.assign({}, ...cluster.filter((c) => c.car === main.car).map((c) => c.data));
    if (involved.length > 1) {
      const [a, b] = cluster.filter((c, i) => cluster.findIndex((o) => o.car === c.car) === i);
      const together = Math.abs(wrapped(a.pos - b.pos)) < RULES.contactLaps && Math.abs(a.start - b.start) < 2.5;
      type = involved.length === 2 && together ? 'possibleContact' : 'possibleMultiCarIncident';
      confidence = involved.length === 2 ? (together ? 0.55 : 0.45) : Math.min(0.85, 0.55 + 0.08 * involved.length);
      severity = Math.min(1, 0.6 + 0.08 * (involved.length - 2));
      data.cars = involved.length;
    }
    let incidentPoints: number | null = null;
    if (user && involved.includes(user.idx)) {
      points.forEach((p, i) => {
        if (usedPoints.has(i) || p.start < start - 4 || p.start > end + 6) return;
        usedPoints.add(i);
        incidentPoints = (incidentPoints ?? 0) + p.delta;
      });
      if (incidentPoints != null) {
        evidence.push('incidentCount');
        confidence = Math.max(confidence, 0.92);
        severity = Math.min(1, severity + incidentPoints * 0.06);
      }
      const hit = impacts.filter((i) => i.t > start - 3 && i.t < end + 3).sort((a, b) => b.severity - a.severity)[0];
      if (hit) {
        evidence.push('impact');
        data.impactSeverity = hit.severity;
        severity = Math.max(severity, hit.severity / 10);
      }
      if (involved.length === 1 && ((incidentPoints ?? 0) >= 4 || (hit?.severity ?? 0) >= 4)) {
        const other = nearestTo(user, start) ?? nearestTo(user, start + 1);
        if (other) {
          type = 'possibleContact';
          confidence = 0.65;
          involved.push(other.idx);
        }
      }
    }
    // Places lost in the seconds after it
    const lead = model.byIdx.get(main.car)!;
    const before = rankAt(lead, model.stepAt(start - 1));
    const after = rankAt(lead, model.stepAt(end + 5));
    const tags = [...lapTags(start)];
    if (after.inClass! - before.inClass! >= 3) {
      tags.push('positionsLost');
      data.places = before.inClass! - after.inClass!;
    }
    if (before.overall === 1) tags.push('lead');
    drafts.push({ type, t: main.start, start, end, car: main.car, others: involved.filter((c) => c !== main.car), before, after, incidentPoints, severity, confidence, evidence, data, tags });
  }

  // Points with nothing else to see: contact with another car, a cut, a loss of control caught
  points.forEach((p, i) => {
    if (usedPoints.has(i) || !user) return;
    const hit = impacts.some((h) => Math.abs(h.t - p.t) < 3);
    const other = p.delta >= 4 || hit ? nearestTo(user, p.start - 0.5) : null;
    drafts.push({
      type: other ? 'possibleContact' : 'incidentPoints', t: p.start, start: p.start, end: p.t, car: user.idx, others: other ? [other.idx] : [], incidentPoints: p.delta,
      confidence: other ? 0.65 : 1, severity: Math.min(1, 0.1 + p.delta * 0.08), evidence: ['incidentCount', ...(hit ? (['impact'] as const) : [])], tags: lapTags(p.start),
      before: rankAt(user, model.stepAt(p.start - 1)), after: rankAt(user, model.stepAt(p.t + 5)), data: {},
    });
  });

  // Someone else's incident just ahead that the driver came through untouched
  if (user)
    for (const cluster of clusters) {
      const main = cluster.find((c) => c.kind === 'spin' || c.kind === 'stopped' || c.kind === 'slow');
      if (!main || cluster.some((c) => c.car === user.idx)) continue;
      const k = main.k;
      const d = wrapped(main.pos - user.progress[k]);
      if (!user.has(k, 'known') || user.has(k, 'pit') || d <= 0 || (d * (medianLap(user) ?? 90)) > 1.5) continue;
      if (troubles.some((o) => o.car === user.idx && Math.abs(o.start - main.start) < 8) || points.some((p) => Math.abs(p.t - main.start) < 8)) continue;
      drafts.push({ type: 'possibleNearMiss', t: main.start, car: user.idx, others: unique(cluster.map((c) => c.car)), confidence: 0.4, severity: 0.2, evidence: ['runningOrder', 'speed'], data: { gap: round(d * (medianLap(user) ?? 90), 1) }, tags: lapTags(main.start) });
    }
  return drafts;
}

function raceEvents(a: {
  timeline: Timeline; model: RaceModel; context: RaceContext; rankAt: (car: CarLine, k: number) => Positions; leaderAt: (k: number, classId?: number) => CarLine | null;
  confirmed: Pass[]; multiclass: boolean; user: CarLine | undefined; lastLapStart: number | null; laps: { lap: number; t: number }[]; firstLapEnd: number;
}): Draft[] {
  const { timeline, model, context, rankAt, leaderAt, confirmed, multiclass, user, lastLapStart } = a;
  const { stepAt, timeOf } = model;
  const drafts: Draft[] = [];
  const all = (type: EventType, t: number, extra: Partial<RaceEvent> = {}): Draft => ({ type, t, confidence: 1, ...extra });

  if (model.formation && model.green != null) drafts.push(all('formationLap', model.formation.start, { end: model.green, evidence: ['sessionState'] }));
  if (model.green != null)
    drafts.push(all('raceStart', model.green, { subtype: model.standing ? 'standing' : 'rolling', evidence: ['sessionState', 'speed'], car: leaderAt(stepAt(model.green + 1))?.idx ?? null, tags: ['firstLap'] }));
  else if (model.joinedLate) drafts.push(all('joinedLate', model.t0, { evidence: ['sessionState'] }));
  for (const gap of model.gaps) drafts.push(all('recordingGap', gap.start, { end: gap.end, evidence: ['presence'], data: { seconds: round(gap.end - gap.start, 0) } }));

  // Places won and lost on the first lap, against the grid when iRacing gave one
  if (model.green != null)
    for (const car of model.cars) {
      const end = car.crossings.find((c) => c.lap === 2)?.t;
      const grid = context.grid.find((g) => g.carIdx === car.idx);
      if (end == null || end - model.green > 1200) continue;
      const before: Positions = grid?.classPosition ? { overall: grid.position, inClass: grid.classPosition } : rankAt(car, stepAt(model.green + 1));
      const after = rankAt(car, stepAt(end));
      const places = before.inClass! - after.inClass!;
      if (places === 0 || (car !== user && places < 4)) continue;
      drafts.push(all('firstLap', end, { start: car === user ? Math.max(model.green, end - 20) : end - 5, end, subtype: places > 0 ? 'gained' : 'lost', car: car.idx, before, after, confidence: grid ? 0.95 : 0.8, evidence: ['runningOrder', ...(grid ? (['sessionInfo'] as const) : [])], data: { places }, tags: ['firstLap'] }));
    }

  // The lead, overall and in each class. A pass on the road already says it, so this is every other way
  for (const classId of multiclass ? [undefined, ...unique(model.cars.map((c) => c.classId))] : [undefined]) {
    let leader: CarLine | null = null;
    let next = null as { car: CarLine; since: number } | null;
    for (let k = stepAt(model.raceFrom + 2); k < model.steps; k++) {
      if (model.checkered != null && timeOf(k) > model.checkered) break;
      const now = leaderAt(k, classId);
      if (!now) continue;
      leader ??= now;
      if (now === leader) {
        next = null;
        continue;
      }
      if (next?.car !== now) next = { car: now, since: timeOf(k) };
      if (timeOf(k) - next.since < 5) continue;
      const [was, t] = [leader, next.since];
      leader = now;
      next = null;
      if (confirmed.some((p) => p.by === now && Math.abs(p.t - t) < 6 && p.after[classId === undefined ? 'overall' : 'inClass'] === 1)) continue;
      // A class leader who also leads the race is said once
      if (classId !== undefined && drafts.some((d) => d.type === 'leadChange' && d.car === now.idx && Math.abs(d.t - t) < 6)) continue;
      const pitted = was.any(stepAt(t - 60), stepAt(t + 2), 'pit');
      drafts.push(all('leadChange', t, { subtype: classId === undefined ? 'overall' : 'class', car: now.idx, others: [was.idx], confidence: 0.85, evidence: ['runningOrder', ...(pitted ? (['pitRoad'] as const) : [])], tags: [classId === undefined ? 'lead' : 'classLead'], data: { leaderPitted: pitted }, after: rankAt(now, stepAt(t + 5)) }));
    }
  }

  // Flags
  for (const c of model.cautions) {
    drafts.push(all('fullCourseCaution', c.start, { end: c.end, evidence: ['sessionFlags'], data: { seconds: round(c.end - c.start, 0) } }));
    if (model.checkered == null ? c.end < timeOf(model.steps - 1) - 1 : c.end < model.checkered - 1) drafts.push(all('restart', c.end, { evidence: ['sessionFlags'], confidence: 0.95 }));
  }
  for (const y of model.yellows) if (y.start >= model.raceFrom - 1) drafts.push(all('yellowFlag', y.start, { end: y.end, evidence: ['sessionFlags'], data: { seconds: round(y.end - y.start, 0) } }));
  for (const r of model.reds) drafts.push(all('redFlag', r.start, { end: r.end, evidence: ['sessionFlags'], data: { seconds: round(r.end - r.start, 0) } }));
  if (model.whiteFlag != null) drafts.push(all('whiteFlag', model.whiteFlag, { evidence: ['sessionFlags'], tags: ['finalLap'] }));

  // The finish
  if (model.checkered != null) {
    drafts.push(all('checkeredFlag', model.checkered, { evidence: ['sessionState'] }));
    const finishers = model.cars.filter((c) => c.finishedAt != null);
    const orderOf = (list: CarLine[]) => list.sort((x, y) => y.progress[model.steps - 1] - x.progress[model.steps - 1]);
    const winner = orderOf(finishers.slice())[0];
    if (winner) drafts.push(all('finish', winner.finishedAt!, { subtype: 'winner', car: winner.idx, after: rankAt(winner, model.steps - 1), confidence: 0.95, evidence: ['runningOrder', 'sessionState'], tags: ['finalLap'] }));
    if (user?.finishedAt != null && user !== winner) drafts.push(all('finish', user.finishedAt, { subtype: 'driver', car: user.idx, after: rankAt(user, model.steps - 1), confidence: 0.95, evidence: ['runningOrder', 'sessionState'], tags: ['finalLap'] }));
    for (const classId of unique(model.cars.map((c) => c.classId))) {
      const list = orderOf(finishers.filter((c) => c.classId === classId));
      for (let i = 1; i < list.length; i++) {
        const margin = list[i].finishedAt! - list[i - 1].finishedAt!;
        const sameLap = Math.floor(list[i].progress[model.steps - 1]) === Math.floor(list[i - 1].progress[model.steps - 1]);
        const mine = list[i] === user || list[i - 1] === user;
        if (!sameLap || margin < 0 || margin >= 1 || !(i <= 3 || mine)) continue;
        drafts.push(all('closeFinish', list[i].finishedAt!, {
          car: list[i - 1].idx, others: [list[i].idx], after: { overall: null, inClass: i }, confidence: 0.95, evidence: ['runningOrder'], data: { margin: round(margin, 3) },
          tags: [...(i === 1 ? ([classId === winner?.classId ? 'lead' : 'classLead'] as const) : i <= 3 ? (['podium'] as const) : []), 'finalLap', ...(margin < 0.1 ? (['photoFinish'] as const) : [])],
        }));
      }
    }
    if (user?.finishedAt != null && lastLapStart != null) {
      const before = rankAt(user, stepAt(lastLapStart));
      const after = rankAt(user, model.steps - 1);
      const places = before.inClass! - after.inClass!;
      if (places !== 0) drafts.push(all('finalLap', user.finishedAt, { start: Math.max(lastLapStart, user.finishedAt - 30), subtype: places > 0 ? 'gained' : 'lost', car: user.idx, before, after, confidence: 0.9, evidence: ['runningOrder'], data: { places }, tags: ['finalLap'] }));
    }
  }

  // Lap times: a class's best so far, once it has stood for a minute, from its third lap on
  const times = model.cars.flatMap((car) => (timeline.cars.get(car.idx)?.lastLaps ?? []).filter((l) => l.t / 1000 > model.raceFrom + 5).map((l, i) => ({ car, t: l.t / 1000, ms: l.ms, n: i + 1 })));
  times.sort((x, y) => x.t - y.t);
  const best = new Map<number, (typeof times)[number]>();
  const fastest: (typeof times)[number][] = [];
  for (const lap of times) {
    const now = best.get(lap.car.classId);
    if (now && now.ms <= lap.ms) continue;
    if (now && lap.t - now.t < 60 && fastest.at(-1) === now) fastest.pop();
    best.set(lap.car.classId, lap);
    if (lap.n >= 3) fastest.push(lap);
  }
  const quickest = [...best.values()].sort((x, y) => x.ms - y.ms)[0];
  // The race's fastest lap is said however early it came
  if (quickest && model.checkered != null && !fastest.includes(quickest)) fastest.push(quickest);
  for (const lap of fastest) {
    const overall = !multiclass || [...times].every((o) => o.t > lap.t || o.ms >= lap.ms);
    drafts.push(all('fastestLap', lap.t, { start: lap.t - Math.min(20, lap.ms / 1000), subtype: overall ? 'overall' : 'class', car: lap.car.idx, evidence: ['lapTimes'], data: { lapMs: lap.ms }, tags: lap === quickest && model.checkered != null ? ['raceFastest'] : [] }));
  }
  if (user) {
    let own = Infinity;
    let held: (typeof times)[number] | null = null;
    for (const lap of times.filter((l) => l.car === user)) {
      if (lap.ms >= own) continue;
      own = lap.ms;
      if (lap.n >= 3) held = lap;
    }
    if (held && !fastest.includes(held)) drafts.push(all('personalBest', held.t, { start: held.t - Math.min(20, held.ms / 1000), car: user.idx, evidence: ['lapTimes'], data: { lapMs: held.ms } }));
  }

  for (const m of timeline.markers)
    if (m.kind === 'driver' && typeof m.carIdx === 'number' && typeof m.name === 'string')
      drafts.push(all('driverChange', m.t / 1000, { car: m.carIdx, evidence: ['sessionInfo'], data: { name: m.name.slice(0, 100), from: typeof m.from === 'string' ? m.from.slice(0, 100) : null } }));
  return drafts;
}

const LAP_ENDS = new Set<RaceEvent['type']>(['firstLap', 'finalLap', 'fastestLap', 'personalBest', 'finish', 'closeFinish']);

// Fills in what every event has: where on the track, how much it matters and the footage that shows it
function finish(drafts: Draft[], a: { model: RaceModel; context: RaceContext; user: CarLine | undefined; length: number | null }): RaceEvent[] {
  const areas = a.context.areas;
  const events = drafts.map((d): RaceEvent => {
    const car = d.car != null ? a.model.byIdx.get(d.car) : undefined;
    const k = a.model.stepAt(d.t);
    // As it finishes a car is on the line; after that its progress only keeps the finishing order (raceModel.ts)
    const finishing = car?.finishedAt != null && Math.abs(d.t - car.finishedAt) < 0.01;
    const progress = !car || car.first > k ? null : finishing ? Math.floor(car.progress[a.model.stepAt(car.finishedAt! + 1)]) : car.finishedAt != null && d.t > car.finishedAt ? null : car.progress[k];
    const pct = progress != null && progress >= 0 ? progress % 1 : null;
    // What ends a lap belongs to that lap, not the one it starts
    const onLap = progress == null ? null : LAP_ENDS.has(d.type) && progress % 1 < 0.5 ? progress - 0.5 : progress;
    const area = pct == null ? undefined : areas.find((x) => (x.start <= x.end ? pct >= x.start && pct <= x.end : pct >= x.start || pct <= x.end));
    const event = {
      type: d.type, subtype: d.subtype ?? null, t: round(d.t, 2)!, start: round(d.start ?? d.t, 2)!, end: round(Math.max(d.end ?? d.t, d.start ?? d.t), 2)!,
      lap: progress != null && progress >= 0 ? Math.max(1, Math.floor(onLap!)) : null, pct: pct == null ? null : round(pct, 5), distanceM: pct != null && a.length ? round(pct * a.length, 0) : null,
      place: area?.name ?? null, turns: area ? areaTurns(area.name) : [], car: d.car ?? null, others: d.others ?? [], before: d.before ?? null, after: d.after ?? null,
      incidentPoints: d.incidentPoints ?? null, severity: round(d.severity ?? 0, 2)!, confidence: round(Math.min(1, Math.max(0.05, d.confidence ?? 0.5)), 2)!, evidence: unique(d.evidence ?? []),
      data: d.data ?? {}, tags: unique(d.tags ?? []), involvesUser: a.user != null && (d.car === a.user.idx || (d.others ?? []).includes(a.user.idx)),
    };
    return { ...event, importance: importanceOf(event), clip: clipFor(event) };
  });
  return events.sort((x, y) => x.t - y.t || y.importance - x.importance);
}

function summarize(a: {
  model: RaceModel; context: RaceContext; user: CarLine | undefined; rankAt: (car: CarLine, k: number) => Positions; laps: { lap: number; t: number }[]; events: RaceEvent[]; timeline: Timeline; multiclass: boolean;
}): RaceSummary {
  const { model, context, user, rankAt, laps, events, timeline } = a;
  const last = model.steps - 1;
  const grid = context.grid.find((g) => g.carIdx === user?.idx);
  const result = context.results.find((r) => r.carIdx === user?.idx);
  const passed = (kind: (e: RaceEvent) => boolean) => events.filter((e) => e.type === 'overtake' && e.subtype !== 'otherClass' && kind(e)).length;
  // At most 200 points, for the longest races
  const every = Math.max(1, Math.ceil(laps.length / 200));
  const ends = laps.filter((_, i) => i % every === 0 || i === laps.length - 1);
  const from = model.stepAt(model.raceFrom + 1);
  const points = [{ lap: 1, t: model.timeOf(from) }, ...ends];
  const steps = points.map((p) => model.stepAt(p.t + 0.25));
  const incidents = timeline.player.filter((p) => p.incidents != null);
  return {
    detectorVersion: DETECTOR_VERSION, from: round(model.t0, 1)!, to: round(model.timeOf(last), 1)!, green: model.green, checkered: model.checkered, joinedLate: model.joinedLate,
    laps: laps.length, cars: model.cars.length,
    gridPosition: grid ? { overall: grid.position, inClass: grid.classPosition } : user && model.green != null ? rankAt(user, from) : null,
    finishPosition: result && (result.position || result.classPosition) ? { overall: result.position, inClass: result.classPosition } : user && (user.finishedAt != null || model.checkered == null) ? rankAt(user, last) : null,
    finishOfficial: result != null && context.resultsOfficial,
    overtakes: passed((e) => e.car === user?.idx), overtaken: passed((e) => user != null && e.others.includes(user.idx)),
    battles: events.filter((e) => e.type === 'battle' && e.involvesUser).length,
    incidentPoints: result?.incidents ?? (incidents.length > 0 ? incidents.at(-1)!.incidents! - (incidents.find((p) => p.t / 1000 >= model.raceFrom - 1)?.incidents ?? 0) : null),
    events: events.length, missing: model.missing,
    progress: {
      t: points.map((p) => round(p.t, 1)!), lap: points.map((p) => p.lap - 1),
      cars: model.cars.map((car) => {
        const ranks = steps.map((k) => (car.first <= k ? rankAt(car, k) : null));
        return { car: car.idx, overall: ranks.map((r) => r?.overall ?? null), inClass: ranks.map((r) => r?.inClass ?? null) };
      }),
    },
  };
}
