// The Trackside & Pit Lane Reporter's desk (docs/broadcast-reporter.md): what the reporter notices in a race and when
// it may speak. One desk per broadcast (a Channel in src/lib/announcerCommentary.ts), fed the race's new events and the
// field-wide tracker (src/lib/broadcastTracker.ts) each time the broadcast decides. It turns them into reports, each a
// trigger with measured facts and a confidence, many of them part of a story it keeps following (a closing gap: first
// noticed, revisited as the gap comes down, concluded with the pass or when it eases). The Commentary Director
// (src/lib/broadcastDirector.ts) weighs the reports with the race's other moments; the desk's gate keeps the reporter
// to its share of the broadcast, its own AI budget, each category's cooldown, and off the air during on-track action.
//
// Only what the live data supports is reported (REPORT_TRIGGERS in ./settings.ts): no sector or corner times, no other
// car's inputs or fuel, no tire wear. Estimates (fuel, damage, pace after a stop) carry their confidence so the
// reporter hedges them. Pure: no I/O, no clock of its own, so Node's tests run it directly (npm run test:reporter).

import type { ReportCategory, ReporterSettings } from './settings';

export type ReportConfidence = 'confirmed' | 'calculated' | 'estimated' | 'inferred';
export type StoryStage = 'initial' | 'followUp' | 'conclusion';

// A report the desk would like the reporter to make; drivers are named by their place in drivers, {0}, {1}, ... in
// headline, so the broadcast can call them by name or car number
export type ReportEvent = {
  type: 'report';
  trigger: string;
  category: ReportCategory;
  priority: 1 | 2 | 3 | 4;
  confidence: ReportConfidence;
  cars: number[];
  drivers: string[];
  headline: string;
  facts: Record<string, string | number | boolean | null>;
  story: { id: string; stage: StoryStage; reports: number; previously: string[] } | null;
};

// What the desk reads from the tracker (BroadcastTracker satisfies it)
export type DeskCarStats = {
  idx: number;
  driver: string;
  carClass: string | null;
  position: number | null;
  startPosition: number | null;
  gained: number | null;
  cleanLaps: number;
  average: number | null;
  consistency: number | null;
  trend: number | null;
  recent?: number | null;
  paceRank: number | null;
  pitStops: number;
  lastPitSeconds: number | null;
};
export type DeskTracker = {
  isRace: boolean;
  multiClass: boolean;
  roster(): { idx: number; driver: string; carClass: string | null }[];
  carStats(idx: number): DeskCarStats | null;
  pitReport(): { idx: number; carClass: string | null; pitStops: number; lastPitSeconds: number | null }[];
  runningOrder(n: number, carClass?: string | null): { idx: number; driver: string; position: number }[];
  neighbors(idx: number): { ahead: { idx: number; driver: string; gap: number } | null; behind: { idx: number; driver: string; gap: number } | null };
  lapsRemaining(): number | null;
};

// The race events the desk reads (a structural subset of RaceEvent, so this module needs no imports of the live code)
export type DeskEvent =
  | { type: 'pitStop'; phase: 'in' | 'out'; idx: number; driver: string; position: number | null; positionBefore: number | null; seconds: number | null }
  | { type: 'pitEntry' }
  | { type: 'pitExit'; seconds?: number | null }
  | { type: 'battle'; phase: 'start' | 'veryClose' | 'closing' | 'pulling' | 'ended'; aheadIdx: number; ahead: string; behindIdx: number; behind: string; position: number; gap: number; closingPerLap: number | null }
  | { type: 'overtake'; idx: number; driver: string; passedIdx: number; passed: string; position: number }
  | { type: 'fieldIncident'; idx: number; driver: string; leader: boolean; others: string[] }
  | { type: 'flag'; flag: string }
  | { type: 'leaderChange' }
  | { type: 'raceStart' }
  | { type: 'positionGained' }
  | { type: 'positionLost' }
  | { type: string };

export type DeskWeather = { trackTemp: number | null; airTemp: number | null; precipitation: number | null; windSpeed: number | null; windDir: number | null };

export type DeskInput = {
  now: number;
  tracker: DeskTracker;
  events: DeskEvent[];
  phase: string;
  weather: DeskWeather | null;
  followed: {
    idx: number | null;
    driver: string;
    fuel: { lapsLeft: number | null; liters: number; perLap: number | null } | null;
    // Laps the race still needs from the followed car (laps left, else time left at their pace), null when unknown
    lapsToGo: number | null;
    damage: { severity: number | null; repairSeconds: number | null; zones: string[] } | null;
  };
  settings: ReporterSettings;
  // How temperatures and speeds are said in the listener's units
  format: { temperature(celsius: number): string; temperatureChange(celsius: number): string; speed(metersPerSecond: number): string };
};

type Story = {
  id: string;
  trigger: string;
  cars: number[];
  drivers: string[];
  startedAt: number;
  lastAt: number;
  reports: number;
  // What the reporter said about it, shortened, for the follow-ups
  said: string[];
  facts: Record<string, number | string | null>;
  closed: boolean;
};

type Pending = { at: number; ttlMs: number; key: string; report: ReportEvent };

export type Desk = {
  pending: Pending[];
  stories: Map<string, Story>;
  fired: Map<string, number>;
  lastReportAt: number;
  lastByCategory: Partial<Record<ReportCategory, number>>;
  lastActionAt: number;
  lastScanAt: number;
  spoken: { speaker: 'lead' | 'color' | 'reporter'; ms: number; at: number }[];
  aiCalls: number[];
  // What the desk is watching for
  neighbors: Map<number, { ahead: { idx: number; gap: number } | null; behind: { idx: number; gap: number } | null }>;
  pitWatch: { kind: 'undercut' | 'overcut'; early: number; late: number; at: number; storyId: string }[];
  afterPit: Map<number, { preAverage: number; cleanLaps: number; at: number }>;
  afterIncident: Map<number, { preAverage: number; cleanLaps: number; at: number }>;
  weatherRef: (DeskWeather & { at: number }) | null;
  caution: { since: number } | null;
  fuelSamples: number[];
  damageSeverity: number;
  repairSeconds: number;
  finalLapsReported: boolean;
};

export function newDesk(): Desk {
  return {
    pending: [],
    stories: new Map(),
    fired: new Map(),
    lastReportAt: 0,
    lastByCategory: {},
    lastActionAt: 0,
    lastScanAt: 0,
    spoken: [],
    aiCalls: [],
    neighbors: new Map(),
    pitWatch: [],
    afterPit: new Map(),
    afterIncident: new Map(),
    weatherRef: null,
    caution: null,
    fuelSamples: [],
    damageSeverity: 0,
    repairSeconds: 0,
    finalLapsReported: false,
  };
}

export const DESK_CONFIG = {
  // A report waits this long for its turn (a high one less, as it's news)
  ttlMs: 90_000,
  highTtlMs: 60_000,
  pendingMax: 12,
  // The same trigger about the same cars isn't reported again for this long (a story's stages are their own)
  dedupeMs: 5 * 60_000,
  // Periodic scans (pace, consistency, battles, fuel) this often
  scanMs: 10_000,
  // On-track action this recent keeps medium and low reports off the air
  actionHoldMs: 30_000,
  // No P0-P2 moment for this long is a quiet spell: reports come sooner and may run longer
  quietMs: 90_000,
  // Speaking shares are measured over this long, once this much has been said
  shareWindowMs: 15 * 60_000,
  shareMinMs: 60_000,
  shareTolerance: 0.05,
  aiWindowMs: 10 * 60_000,
  // A high report may follow another this soon, whatever the interval
  highMinGapMs: 20_000,
  // Undercut and overcut watches end after this long
  pitWatchMs: 12 * 60_000,
  // Gap between two cars for one to be the other's rival at a stop, seconds
  rivalGap: 3,
  // Cars within this of each other in a chain are one multi-car battle, seconds
  trainGap: 1,
  // A car this much slower a lap after an incident has a performance loss worth a report
  postIncidentLoss: 1,
  // Stories end after this long without news
  storyIdleMs: 15 * 60_000,
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const median = (values: number[]) => {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

type Make = Omit<ReportEvent, 'type' | 'category' | 'priority' | 'story'> & { story?: { id: string; stage: StoryStage } };

// Adds a report from a trigger, with its category's priority, unless the category is off or it was just reported
function add(desk: Desk, input: DeskInput, category: ReportCategory, r: Make, key = `${r.trigger}:${r.cars.join('-')}`): void {
  const cat = input.settings.categories[category];
  if (!cat.enabled) return;
  const now = input.now;
  const story = r.story ? desk.stories.get(r.story.id) : undefined;
  if (r.story?.stage === 'initial' || !r.story) {
    const last = desk.fired.get(key);
    if (last !== undefined && now - last < DESK_CONFIG.dedupeMs) return;
  }
  // a follow-up or conclusion only for a story the reporter actually told
  if (r.story && r.story.stage !== 'initial' && (!story || story.reports === 0)) return;
  desk.fired.set(key, now);
  const priority = r.story?.stage === 'conclusion' ? (Math.min(4, cat.priority + 1) as 1 | 2 | 3 | 4) : cat.priority;
  const report: ReportEvent = {
    type: 'report',
    category,
    priority,
    trigger: r.trigger,
    confidence: r.confidence,
    cars: r.cars,
    drivers: r.drivers,
    headline: r.headline,
    facts: r.facts,
    story: r.story ? { id: r.story.id, stage: r.story.stage, reports: story?.reports ?? 0, previously: story?.said.slice(-3) ?? [] } : null,
  };
  // the same story's newer stage replaces an older one still waiting
  desk.pending = desk.pending.filter((p) => p.key !== key && !(r.story && p.report.story?.id === r.story.id));
  desk.pending.push({ at: now, ttlMs: priority <= 1 ? DESK_CONFIG.highTtlMs : DESK_CONFIG.ttlMs, key, report });
  if (desk.pending.length > DESK_CONFIG.pendingMax) desk.pending = desk.pending.sort((a, b) => a.report.priority - b.report.priority || b.at - a.at).slice(0, DESK_CONFIG.pendingMax);
}

function openStory(desk: Desk, id: string, trigger: string, cars: number[], drivers: string[], facts: Story['facts'], now: number): Story {
  let story = desk.stories.get(id);
  if (!story || story.closed) {
    story = { id, trigger, cars, drivers, startedAt: now, lastAt: now, reports: 0, said: [], facts, closed: false };
    desk.stories.set(id, story);
  }
  return story;
}

const ACTION = new Set(['overtake', 'leaderChange', 'raceStart', 'positionGained', 'positionLost']);

// Reads the race's new events and the field, and queues what the reporter could say
export function observeRace(desk: Desk, input: DeskInput): void {
  const { now, tracker } = input;
  desk.pending = desk.pending.filter((p) => now - p.at <= p.ttlMs);
  for (const [id, s] of desk.stories) if (s.closed || now - s.lastAt > DESK_CONFIG.storyIdleMs) desk.stories.delete(id);
  for (const [k, at] of desk.fired) if (now - at > 60 * 60_000) desk.fired.delete(k);
  const race = tracker.isRace;
  const stats = (idx: number) => tracker.carStats(idx);
  const nameOf = (idx: number) => stats(idx)?.driver ?? tracker.roster().find((r) => r.idx === idx)?.driver ?? null;

  for (const e of input.events) {
    if (ACTION.has(e.type) || (e.type === 'battle' && (e as Extract<DeskEvent, { type: 'battle' }>).phase === 'veryClose') || (e.type === 'fieldIncident' && ((e as { leader: boolean }).leader || (e as { others: string[] }).others.length > 0)))
      desk.lastActionAt = now;
    switch (e.type) {
      case 'pitStop':
        if (race) pitStop(desk, input, e as Extract<DeskEvent, { type: 'pitStop' }>, nameOf);
        break;
      case 'pitExit':
        if (input.followed.idx !== null) {
          const s = stats(input.followed.idx);
          if (s?.average) desk.afterPit.set(input.followed.idx, { preAverage: s.average, cleanLaps: s.cleanLaps, at: now });
          desk.fuelSamples = [];
        }
        break;
      case 'battle':
        battle(desk, input, e as Extract<DeskEvent, { type: 'battle' }>);
        break;
      case 'overtake': {
        const o = e as Extract<DeskEvent, { type: 'overtake' }>;
        const story = desk.stories.get(`closing:${o.passedIdx}-${o.idx}`);
        if (story && story.reports > 0) {
          add(desk, input, 'battles', {
            trigger: 'closingGap',
            confidence: 'confirmed',
            cars: [o.idx, o.passedIdx],
            drivers: [o.driver, o.passed],
            headline: '{0} has completed the pass on {1} after closing them down',
            facts: { position: o.position, minutesSinceFirstReported: Math.max(1, Math.round((now - story.startedAt) / 60_000)), gapWhenFirstReported: story.facts.gap },
            story: { id: story.id, stage: 'conclusion' },
          });
          story.closed = true;
        }
        break;
      }
      case 'fieldIncident': {
        const f = e as Extract<DeskEvent, { type: 'fieldIncident' }>;
        const s = stats(f.idx);
        if (race && s?.average) desk.afterIncident.set(f.idx, { preAverage: s.average, cleanLaps: s.cleanLaps, at: now });
        break;
      }
      case 'flag': {
        const flag = (e as { flag: string }).flag;
        if (!race) break;
        if (flag === 'yellow' || flag === 'caution') desk.caution ??= { since: now };
        else if (flag === 'green' && desk.caution) {
          add(desk, input, 'incidents', {
            trigger: 'restart',
            confidence: 'confirmed',
            cars: [],
            drivers: [],
            headline: 'The race is back to green after the caution',
            facts: { cautionMinutes: Math.max(1, Math.round((now - desk.caution.since) / 60_000)), lapsRemaining: tracker.lapsRemaining() },
          });
          desk.caution = null;
        }
        break;
      }
    }
  }

  if (now - desk.lastScanAt >= DESK_CONFIG.scanMs) {
    desk.lastScanAt = now;
    if (race) scanField(desk, input);
    scanFollowed(desk, input);
  }
  scanWeather(desk, input);
  if (race && !desk.finalLapsReported && (input.phase === 'finalQuarter' || input.phase === 'finalLaps')) {
    desk.finalLapsReported = true;
    const leader = tracker.runningOrder(1)[0];
    const second = leader ? tracker.neighbors(leader.idx).behind : null;
    add(desk, input, 'finalLaps', {
      trigger: 'finalLaps',
      confidence: 'confirmed',
      cars: leader ? [leader.idx, ...(second ? [second.idx] : [])] : [],
      drivers: leader ? [leader.driver, ...(second ? [second.driver] : [])] : [],
      headline: leader ? (second ? '{0} leads {1} into the closing stage of the race' : '{0} leads into the closing stage of the race') : 'The race enters its closing stage',
      facts: { lapsRemaining: tracker.lapsRemaining(), leaderGapSeconds: second ? second.gap : null },
    });
  }
  // the neighbours as they stand, for the rival at the next pit stop
  for (const r of tracker.roster()) {
    const n = tracker.neighbors(r.idx);
    desk.neighbors.set(r.idx, { ahead: n.ahead ? { idx: n.ahead.idx, gap: n.ahead.gap } : null, behind: n.behind ? { idx: n.behind.idx, gap: n.behind.gap } : null });
  }
}

function pitStop(desk: Desk, input: DeskInput, e: Extract<DeskEvent, { type: 'pitStop' }>, nameOf: (idx: number) => string | null): void {
  const { now, tracker, settings } = input;
  const s = tracker.carStats(e.idx);
  if (e.phase === 'in') {
    // the cars around it before it stopped: an undercut on the car ahead, an overcut by the car behind
    const around = desk.neighbors.get(e.idx);
    const ahead = around?.ahead && around.ahead.gap <= DESK_CONFIG.rivalGap ? around.ahead : null;
    const behind = around?.behind && around.behind.gap <= DESK_CONFIG.rivalGap ? around.behind : null;
    if (ahead) {
      const rival = nameOf(ahead.idx);
      if (rival) {
        const id = `undercut:${e.idx}-${ahead.idx}`;
        openStory(desk, id, 'undercut', [e.idx, ahead.idx], [e.driver, rival], { gap: ahead.gap }, now);
        desk.pitWatch.push({ kind: 'undercut', early: e.idx, late: ahead.idx, at: now, storyId: id });
        add(desk, input, 'pitStrategy', {
          trigger: 'undercut',
          confidence: 'inferred',
          cars: [e.idx, ahead.idx],
          drivers: [e.driver, rival],
          headline: '{0} has pitted while {1}, just ahead, stays out: a possible undercut attempt',
          facts: { gapToRivalBeforeStopSeconds: ahead.gap, position: e.position, lapsRemaining: tracker.lapsRemaining(), stopsSoFar: s?.pitStops ?? null },
          story: { id, stage: 'initial' },
        });
      }
    }
    if (behind) {
      const id = `overcut:${behind.idx}-${e.idx}`;
      const rival = nameOf(behind.idx);
      if (rival) {
        openStory(desk, id, 'overcut', [behind.idx, e.idx], [rival, e.driver], { gap: behind.gap }, now);
        desk.pitWatch.push({ kind: 'overcut', early: e.idx, late: behind.idx, at: now, storyId: id });
      }
    }
    // a stop the stories were waiting for: the degradation story's answer
    const degr = desk.stories.get(`degradation:${e.idx}`);
    if (degr && degr.reports > 0) {
      add(desk, input, 'tirePerformance', {
        trigger: 'paceDegradation',
        confidence: 'confirmed',
        cars: [e.idx],
        drivers: [e.driver],
        headline: '{0}, whose lap times had been falling away, has now come into the pits',
        facts: { position: e.position },
        story: { id: degr.id, stage: 'conclusion' },
      });
      degr.closed = true;
    }
    return;
  }
  // out of the pits: how long the stop was against its class's usual stop
  if (e.seconds !== null) {
    const cls = tracker.roster().find((r) => r.idx === e.idx)?.carClass ?? null;
    const others = tracker
      .pitReport()
      .filter((p) => p.idx !== e.idx && p.carClass === cls && p.lastPitSeconds !== null && p.lastPitSeconds >= 3 && p.lastPitSeconds <= 200)
      .map((p) => p.lastPitSeconds!);
    const usual = others.length >= 2 ? median(others) : null;
    const extra = usual !== null ? e.seconds - usual : null;
    if (usual !== null && extra !== null && extra >= settings.categories.pitStrategy.threshold) {
      add(desk, input, 'pitStrategy', {
        trigger: 'longPitStop',
        confidence: 'calculated',
        cars: [e.idx],
        drivers: [e.driver],
        headline: '{0} lost time with a long stop on pit road',
        facts: {
          secondsOnPitRoad: round1(e.seconds),
          classUsualStopSeconds: round1(usual),
          extraSeconds: round1(extra),
          positionBefore: e.positionBefore,
          positionNow: e.position,
          placesLost: e.positionBefore !== null && e.position !== null ? Math.max(0, e.position - e.positionBefore) : null,
        },
      });
    }
  }
  if (s?.average) desk.afterPit.set(e.idx, { preAverage: s.average, cleanLaps: s.cleanLaps, at: now });
  // an undercut or overcut decided: the car that stayed out has now stopped too
  for (const w of desk.pitWatch.filter((p) => p.late === e.idx)) {
    const early = tracker.carStats(w.early);
    const late = tracker.carStats(w.late);
    const story = desk.stories.get(w.storyId);
    if (early?.position != null && late?.position != null && story) {
      const earlyAhead = early.position < late.position;
      const worked = w.kind === 'undercut' ? earlyAhead : !earlyAhead;
      const [first, second] = w.kind === 'undercut' ? [early, late] : [late, early];
      if (w.kind === 'overcut' && story.reports === 0 && worked) {
        // an overcut is only news once it worked: told as one report
        add(desk, input, 'pitStrategy', {
          trigger: 'overcut',
          confidence: 'confirmed',
          cars: [first.idx, second.idx],
          drivers: [first.driver, second.driver],
          headline: '{0} stayed out longer than {1} and has come out of the stops ahead: the overcut worked',
          facts: { position: first.position, rivalPosition: second.position },
        });
      } else {
        add(desk, input, 'pitStrategy', {
          trigger: w.kind,
          confidence: 'confirmed',
          cars: [first.idx, second.idx],
          drivers: [first.driver, second.driver],
          headline: worked ? `{0}'s ${w.kind} on {1} has worked: they are ahead after both stops` : `{0}'s ${w.kind} on {1} did not work: they are still behind after both stops`,
          facts: { worked, position: first.position, rivalPosition: second.position },
          story: { id: w.storyId, stage: 'conclusion' },
        });
      }
      story.closed = true;
    }
  }
  desk.pitWatch = desk.pitWatch.filter((p) => p.late !== e.idx && now - p.at < DESK_CONFIG.pitWatchMs);
  // off sequence: most of its class's leading cars haven't stopped as often
  const cls = tracker.roster().find((r) => r.idx === e.idx)?.carClass ?? null;
  const top = tracker.runningOrder(10, cls).filter((c) => c.idx !== e.idx);
  const stops = new Map(tracker.pitReport().map((p) => [p.idx, p.pitStops]));
  const mine = stops.get(e.idx) ?? 0;
  if (top.length >= 4 && mine > 0) {
    const fewer = top.filter((c) => (stops.get(c.idx) ?? 0) < mine).length;
    const id = `alternative:${e.idx}:${mine}`;
    if (fewer / top.length >= 0.7) {
      openStory(desk, id, 'alternativeStrategy', [e.idx], [e.driver], { positionAfterStop: e.position, stops: mine }, now);
      add(desk, input, 'pitStrategy', {
        trigger: 'alternativeStrategy',
        confidence: 'calculated',
        cars: [e.idx],
        drivers: [e.driver],
        headline: '{0} has stopped well before most of the cars around them: an alternative strategy',
        facts: { position: e.position, carsYetToStop: fewer, carsCompared: top.length, lapsRemaining: tracker.lapsRemaining() },
        story: { id, stage: 'initial' },
      });
    }
  }
  // the off-sequence stories whose cars have all stopped now: where it left them
  for (const story of desk.stories.values()) {
    if (story.trigger !== 'alternativeStrategy' || story.closed || story.reports === 0) continue;
    const car = story.cars[0];
    const carCls = tracker.roster().find((r) => r.idx === car)?.carClass ?? null;
    const rivals = tracker.runningOrder(10, carCls).filter((c) => c.idx !== car);
    const need = Number(story.facts.stops);
    if (rivals.every((c) => (stops.get(c.idx) ?? 0) >= need)) {
      const now_ = tracker.carStats(car);
      add(desk, input, 'pitStrategy', {
        trigger: 'alternativeStrategy',
        confidence: 'confirmed',
        cars: [car],
        drivers: story.drivers,
        headline: '{0}’s alternative strategy has played out now that the cars around them have stopped',
        facts: { positionAfterTheirStop: story.facts.positionAfterStop, positionNow: now_?.position ?? null },
        story: { id: story.id, stage: 'conclusion' },
      });
      story.closed = true;
    }
  }
}

function battle(desk: Desk, input: DeskInput, e: Extract<DeskEvent, { type: 'battle' }>): void {
  const { now, settings } = input;
  const id = `closing:${e.aheadIdx}-${e.behindIdx}`;
  const story = desk.stories.get(id);
  if (e.phase === 'closing' && e.closingPerLap !== null && e.closingPerLap >= settings.categories.battles.threshold && e.position <= 10) {
    if (!story) {
      openStory(desk, id, 'closingGap', [e.behindIdx, e.aheadIdx], [e.behind, e.ahead], { gap: e.gap, closingPerLap: e.closingPerLap }, now);
      add(desk, input, 'battles', {
        trigger: 'closingGap',
        confidence: 'calculated',
        cars: [e.behindIdx, e.aheadIdx],
        drivers: [e.behind, e.ahead],
        headline: '{0} is closing on {1}',
        facts: {
          position: e.position,
          gapSeconds: round1(e.gap),
          closingPerLapSeconds: round1(e.closingPerLap),
          lapsToCatchAtThisRate: e.closingPerLap > 0 ? Math.max(1, Math.round(e.gap / e.closingPerLap)) : null,
        },
        story: { id, stage: 'initial' },
      });
    }
    return;
  }
  if (!story || story.reports === 0) return;
  story.lastAt = now;
  if ((e.phase === 'veryClose' || e.phase === 'start') && story.facts.followedUp !== 'yes') {
    story.facts.followedUp = 'yes';
    add(desk, input, 'battles', {
      trigger: 'closingGap',
      confidence: 'calculated',
      cars: [e.behindIdx, e.aheadIdx],
      drivers: [e.behind, e.ahead],
      headline: '{0} has now caught {1}',
      facts: { position: e.position, gapSeconds: round1(e.gap), gapWhenFirstReported: story.facts.gap },
      story: { id, stage: 'followUp' },
    });
  } else if (e.phase === 'ended' || e.phase === 'pulling') {
    add(desk, input, 'battles', {
      trigger: 'closingGap',
      confidence: 'calculated',
      cars: [e.behindIdx, e.aheadIdx],
      drivers: [e.behind, e.ahead],
      headline: '{1} has held {0} off, and the gap is growing again',
      facts: { position: e.position, gapSeconds: round1(e.gap) },
      story: { id, stage: 'conclusion' },
    });
    story.closed = true;
  }
}

// The leading cars of every class (and the followed car), every few seconds: pace, consistency, trains and what
// followed a stop or an incident
function scanField(desk: Desk, input: DeskInput): void {
  const { now, tracker, settings } = input;
  const classes = [...new Set(tracker.roster().map((r) => r.carClass))];
  const watched = new Set<number>();
  for (const cls of classes) for (const c of tracker.runningOrder(10, cls)) watched.add(c.idx);
  if (input.followed.idx !== null) watched.add(input.followed.idx);

  for (const idx of watched) {
    const s = tracker.carStats(idx);
    if (!s) continue;
    // pace falling away, lap after lap
    const recentlyPitted = desk.afterPit.has(idx) && now - desk.afterPit.get(idx)!.at < 5 * 60_000;
    if (s.trend !== null && s.trend >= settings.categories.tirePerformance.threshold && s.cleanLaps >= 6 && !recentlyPitted) {
      const id = `degradation:${idx}`;
      const story = desk.stories.get(id);
      if (!story) {
        openStory(desk, id, 'paceDegradation', [idx], [s.driver], { position: s.position, trend: round1(s.trend) }, now);
        add(desk, input, 'tirePerformance', {
          trigger: 'paceDegradation',
          confidence: 'inferred',
          cars: [idx],
          drivers: [s.driver],
          headline: '{0}’s lap times are falling away, which could point to the tires or the car',
          facts: { position: s.position, slowerPerLapSeconds: round1(s.trend), lastThreeLapsAverage: s.recent ?? null, cleanLaps: s.cleanLaps },
          story: { id, stage: 'initial' },
        });
      } else if (story.reports > 0 && story.facts.followedUp !== 'yes' && s.position !== null && typeof story.facts.position === 'number' && s.position > story.facts.position) {
        story.facts.followedUp = 'yes';
        story.lastAt = now;
        add(desk, input, 'tirePerformance', {
          trigger: 'paceDegradation',
          confidence: 'inferred',
          cars: [idx],
          drivers: [s.driver],
          headline: '{0} has started losing places as the pace keeps dropping',
          facts: { positionWhenFirstReported: story.facts.position, positionNow: s.position, slowerPerLapSeconds: round1(s.trend) },
          story: { id, stage: 'followUp' },
        });
      }
    }
    // remarkably consistent
    if (s.consistency !== null && s.cleanLaps >= 6 && s.consistency <= settings.categories.driverPerformance.threshold && (s.position ?? 99) <= 8) {
      add(desk, input, 'driverPerformance', {
        trigger: 'consistency',
        confidence: 'calculated',
        cars: [idx],
        drivers: [s.driver],
        headline: '{0} has been remarkably consistent',
        facts: { position: s.position, lapTimeSpreadSeconds: round1(s.consistency * 100) / 100, cleanLaps: s.cleanLaps },
      });
    }
    // gaining places from the grid
    if (s.gained !== null && s.gained >= 4 && s.startPosition !== null && s.cleanLaps >= 3) {
      add(desk, input, 'driverPerformance', {
        trigger: 'outperformingGrid',
        confidence: 'confirmed',
        cars: [idx],
        drivers: [s.driver],
        headline: '{0} is running well ahead of where they started',
        facts: { startPosition: s.startPosition, position: s.position, placesGained: s.gained },
      });
    }
    // what a stop did for the pace (the tires are an assumption: the live data doesn't say what was changed)
    const pit = desk.afterPit.get(idx);
    if (pit && s.cleanLaps >= pit.cleanLaps + 3 && s.recent != null) {
      desk.afterPit.delete(idx);
      const gain = pit.preAverage - s.recent;
      if (gain >= settings.categories.tirePerformance.threshold) {
        add(desk, input, 'tirePerformance', {
          trigger: 'freshTirePace',
          confidence: 'inferred',
          cars: [idx],
          drivers: [s.driver],
          headline: '{0} is lapping quicker since their stop, possibly on fresher tires',
          facts: { position: s.position, fasterPerLapSinceStopSeconds: round1(gain), lapsSinceStop: s.cleanLaps - pit.cleanLaps },
        });
      }
    }
    // slower since an incident
    const inc = desk.afterIncident.get(idx);
    if (inc && s.cleanLaps >= inc.cleanLaps + 2 && s.recent != null) {
      desk.afterIncident.delete(idx);
      const loss = s.recent - inc.preAverage;
      if (loss >= DESK_CONFIG.postIncidentLoss) {
        add(desk, input, 'mechanical', {
          trigger: 'postIncidentPace',
          confidence: 'inferred',
          cars: [idx],
          drivers: [s.driver],
          headline: '{0} has been slower since their incident, which could suggest damage',
          facts: { position: s.position, slowerPerLapSeconds: round1(loss) },
        });
      }
    }
  }

  // a midfield car quicker than the leaders
  for (const cls of classes) {
    const leaderIdx = tracker.runningOrder(1, cls)[0]?.idx;
    const leader = leaderIdx !== undefined ? tracker.carStats(leaderIdx) : null;
    if (!leader?.recent) continue;
    for (const c of tracker.runningOrder(12, cls).slice(3)) {
      const s = tracker.carStats(c.idx);
      if (!s?.recent || s.paceRank !== 1) continue;
      const quicker = leader.recent - s.recent;
      const id = `faster:${c.idx}`;
      if (quicker >= settings.categories.trackside.threshold) {
        const story = desk.stories.get(id);
        if (!story) {
          openStory(desk, id, 'fasterThanLeaders', [c.idx, leader.idx], [s.driver, leader.driver], { position: s.position }, now);
          add(desk, input, 'trackside', {
            trigger: 'fasterThanLeaders',
            confidence: 'calculated',
            cars: [c.idx, leader.idx],
            drivers: [s.driver, leader.driver],
            headline: '{0}, down in the field, is lapping quicker than the leader {1}',
            facts: { position: s.position, quickerPerLapThanLeaderSeconds: round1(quicker) },
            story: { id, stage: 'initial' },
          });
        } else if (story.reports > 0 && typeof story.facts.position === 'number' && s.position !== null && story.facts.position - s.position >= 2 && story.facts.followedUp !== 'yes') {
          story.facts.followedUp = 'yes';
          story.lastAt = now;
          add(desk, input, 'trackside', {
            trigger: 'fasterThanLeaders',
            confidence: 'confirmed',
            cars: [c.idx],
            drivers: [s.driver],
            headline: '{0}’s pace is turning into places',
            facts: { positionWhenFirstReported: story.facts.position, positionNow: s.position },
            story: { id, stage: 'followUp' },
          });
        }
      }
    }
  }

  // trains: three or more cars of a class within a second of each other in a chain
  for (const cls of classes) {
    const order = tracker.runningOrder(15, cls);
    let chain: { idx: number; driver: string; position: number }[] = [];
    let spread = 0;
    const flush = () => {
      if (chain.length >= 3) {
        add(
          desk,
          input,
          'battles',
          {
            trigger: 'multiCarBattle',
            confidence: 'calculated',
            cars: chain.map((c) => c.idx),
            drivers: chain.map((c) => c.driver),
            headline: chain.length === 3 ? '{0}, {1} and {2} are nose to tail' : `{0} heads a train of ${chain.length} cars`,
            facts: { firstPosition: chain[0].position, cars: chain.length, spreadSeconds: round1(spread) },
          },
          `multiCarBattle:${chain[0].idx}`
        );
      }
      chain = [];
      spread = 0;
    };
    for (let i = 0; i < order.length; i++) {
      const behind = tracker.neighbors(order[i].idx).behind;
      if (chain.length === 0) chain = [order[i]];
      if (behind && order[i + 1] && behind.idx === order[i + 1].idx && behind.gap <= DESK_CONFIG.trainGap) {
        chain.push(order[i + 1]);
        spread += behind.gap;
      } else flush();
    }
    flush();
  }
}

// The followed driver's own car: fuel against the distance left, fuel saving, and damage
function scanFollowed(desk: Desk, input: DeskInput): void {
  const { tracker, settings, followed } = input;
  const idx = followed.idx;
  const cars = idx !== null ? [idx] : [];
  const fuel = followed.fuel;
  if (tracker.isRace && fuel?.lapsLeft != null && followed.lapsToGo != null && followed.lapsToGo > 0) {
    const margin = fuel.lapsLeft - followed.lapsToGo;
    const threshold = settings.categories.fuel.threshold;
    if (Math.abs(margin) <= threshold && followed.lapsToGo <= 20) {
      add(desk, input, 'fuel', {
        trigger: 'fuelShortage',
        confidence: 'estimated',
        cars,
        drivers: [followed.driver],
        headline: 'Making the finish on fuel looks marginal for {0}',
        facts: { estimatedFuelLaps: round1(fuel.lapsLeft), lapsToGo: round1(followed.lapsToGo), marginLaps: round1(margin) },
      });
    } else if (margin < -threshold && fuel.lapsLeft <= 5) {
      add(desk, input, 'pitStrategy', {
        trigger: 'pitWindow',
        confidence: 'estimated',
        cars,
        drivers: [followed.driver],
        headline: '{0} will need to stop for fuel within a few laps',
        facts: { estimatedFuelLaps: round1(fuel.lapsLeft), lapsToGo: round1(followed.lapsToGo) },
      });
    }
  }
  if (fuel?.perLap != null && fuel.perLap > 0) {
    desk.fuelSamples = [...desk.fuelSamples, fuel.perLap].slice(-30);
    const before = median(desk.fuelSamples.slice(0, -1));
    if (desk.fuelSamples.length >= 6 && before !== null && fuel.perLap <= before * 0.95) {
      add(desk, input, 'fuel', {
        trigger: 'fuelSaving',
        confidence: 'estimated',
        cars,
        drivers: [followed.driver],
        headline: '{0} appears to be saving fuel',
        facts: { fuelUseDownPercent: Math.round((1 - fuel.perLap / before) * 100) },
      });
    }
  }
  const damage = followed.damage;
  if (damage) {
    const severity = damage.severity ?? 0;
    const repair = damage.repairSeconds ?? 0;
    const worse = severity >= settings.categories.mechanical.threshold && severity > desk.damageSeverity;
    const repairs = repair > 0 && desk.repairSeconds === 0;
    if (worse || repairs) {
      add(
        desk,
        input,
        'mechanical',
        {
          trigger: 'suspectedDamage',
          confidence: worse ? 'estimated' : 'confirmed',
          cars,
          drivers: [followed.driver],
          headline: '{0}’s car may have been damaged',
          facts: { damageSeverityOutOfTen: severity || null, damagedAreas: damage.zones.join(', ') || null, repairSecondsNeeded: repair > 0 ? round1(repair) : null },
        },
        `suspectedDamage:${severity}:${repair > 0}`
      );
    }
    desk.damageSeverity = Math.max(desk.damageSeverity, severity);
    desk.repairSeconds = repair;
    if (severity === 0 && repair === 0) desk.damageSeverity = 0;
  }
}

function scanWeather(desk: Desk, input: DeskInput): void {
  const w = input.weather;
  if (!w) return;
  const { now, settings, format } = input;
  const ref = desk.weatherRef;
  if (!ref) {
    desk.weatherRef = { ...w, at: now };
    return;
  }
  const minutes = Math.max(1, Math.round((now - ref.at) / 60_000));
  if (w.trackTemp !== null && ref.trackTemp !== null && Math.abs(w.trackTemp - ref.trackTemp) >= settings.categories.weather.threshold) {
    add(desk, input, 'weather', {
      trigger: 'trackTemperature',
      confidence: 'confirmed',
      cars: [],
      drivers: [],
      headline: w.trackTemp > ref.trackTemp ? 'The track temperature has risen' : 'The track temperature has fallen',
      facts: { trackTemperatureThen: format.temperature(ref.trackTemp), trackTemperatureNow: format.temperature(w.trackTemp), change: format.temperatureChange(w.trackTemp - ref.trackTemp), overMinutes: minutes },
    });
    desk.weatherRef = { ...desk.weatherRef!, trackTemp: w.trackTemp, at: now };
  }
  if (w.precipitation !== null && ref.precipitation !== null && Math.max(w.precipitation, ref.precipitation) >= 0.02 && Math.abs(w.precipitation - ref.precipitation) >= 0.15) {
    add(desk, input, 'weather', {
      trigger: 'rainChange',
      confidence: 'confirmed',
      cars: [],
      drivers: [],
      headline: w.precipitation > ref.precipitation ? 'The rain is getting heavier' : 'The rain is easing',
      facts: { rainIntensityPercentThen: Math.round(ref.precipitation * 100), rainIntensityPercentNow: Math.round(w.precipitation * 100), overMinutes: minutes },
    });
    desk.weatherRef = { ...desk.weatherRef!, precipitation: w.precipitation };
  }
  if (w.windSpeed !== null && ref.windSpeed !== null) {
    const turned = w.windDir !== null && ref.windDir !== null ? Math.abs(((((w.windDir - ref.windDir) * 180) / Math.PI + 540) % 360) - 180) : 0;
    if (Math.abs(w.windSpeed - ref.windSpeed) >= 3 || (turned >= 45 && w.windSpeed >= 4)) {
      add(desk, input, 'weather', {
        trigger: 'windChange',
        confidence: 'confirmed',
        cars: [],
        drivers: [],
        headline: turned >= 45 ? 'The wind has changed direction' : w.windSpeed > ref.windSpeed ? 'The wind has picked up' : 'The wind has dropped',
        facts: { windThen: format.speed(ref.windSpeed), windNow: format.speed(w.windSpeed), turnedDegrees: Math.round(turned) || null },
      });
      desk.weatherRef = { ...desk.weatherRef!, windSpeed: w.windSpeed, windDir: w.windDir };
    }
  }
}

// --- When the reporter may speak

export type ReporterActivity = { now: number; settings: ReporterSettings };

// The share of the speaking time each voice had over the last few minutes, null until enough was said
export function speakingShares(desk: Desk, now: number): Record<'lead' | 'color' | 'reporter', number> | null {
  const recent = desk.spoken.filter((s) => now - s.at < DESK_CONFIG.shareWindowMs);
  const total = recent.reduce((n, s) => n + s.ms, 0);
  if (total < DESK_CONFIG.shareMinMs) return null;
  const of = (speaker: 'lead' | 'color' | 'reporter') => recent.filter((s) => s.speaker === speaker).reduce((n, s) => n + s.ms, 0) / total;
  return { lead: of('lead'), color: of('color'), reporter: of('reporter') };
}

export const isQuiet = (desk: Desk, now: number, lastMajorAt: number) => now - Math.max(desk.lastActionAt, lastMajorAt) >= DESK_CONFIG.quietMs;

export type GateVerdict = { ok: true } | { ok: false; reason: 'categoryOff' | 'interval' | 'cooldown' | 'onTrackAction' | 'share' | 'budget' };

// Whether the reporter may speak now about this category at this priority: its interval (shorter in a quiet spell,
// scaled by the frequency), the category's cooldown, on-track action, its share of the broadcast and its AI budget
export function reporterGate(desk: Desk, input: { now: number; settings: ReporterSettings; category: ReportCategory; priority: number; stage?: StoryStage | null; lastMajorAt: number; frequencyScale: number }): GateVerdict {
  const { now, settings, category, priority } = input;
  const cat = settings.categories[category];
  if (!cat.enabled) return { ok: false, reason: 'categoryOff' };
  if (desk.aiCalls.filter((at) => now - at < DESK_CONFIG.aiWindowMs).length >= settings.aiBudget) return { ok: false, reason: 'budget' };
  const quiet = isQuiet(desk, now, input.lastMajorAt);
  const interval = settings.minIntervalSeconds * 1000 * input.frequencyScale * (quiet ? 0.6 : 1);
  const since = now - desk.lastReportAt;
  if (priority <= 1 ? since < DESK_CONFIG.highMinGapMs : since < interval) return { ok: false, reason: 'interval' };
  const cooldown = cat.cooldownSeconds * 1000 * (input.stage && input.stage !== 'initial' ? 0.5 : 1);
  if (now - (desk.lastByCategory[category] ?? 0) < cooldown && priority > 1) return { ok: false, reason: 'cooldown' };
  if (priority >= 2 && now - desk.lastActionAt < DESK_CONFIG.actionHoldMs) return { ok: false, reason: 'onTrackAction' };
  const shares = speakingShares(desk, now);
  const total = settings.shares.lead + settings.shares.color + settings.shares.reporter || 1;
  if (priority >= 2 && shares && shares.reporter > settings.shares.reporter / total + DESK_CONFIG.shareTolerance) return { ok: false, reason: 'share' };
  return { ok: true };
}

// The reports that may be made now, best first, and why the others can't
export function reportCandidates(
  desk: Desk,
  input: { now: number; settings: ReporterSettings; lastMajorAt: number; frequencyScale: number }
): { ready: { at: number; report: ReportEvent }[]; held: { trigger: string; reason: string }[] } {
  const ready: { at: number; report: ReportEvent }[] = [];
  const held: { trigger: string; reason: string }[] = [];
  for (const p of desk.pending) {
    const gate = reporterGate(desk, { ...input, category: p.report.category, priority: p.report.priority, stage: p.report.story?.stage });
    if (gate.ok) ready.push({ at: p.at, report: p.report });
    else held.push({ trigger: p.report.trigger, reason: gate.reason });
  }
  ready.sort((a, b) => a.report.priority - b.report.priority || b.at - a.at);
  return { ready: ready.slice(0, 3), held };
}

// The category of the reporter's own beat a race moment belongs to, when the reporter could add to it
export function joinCategory(event: { type: string } & Record<string, unknown>, isRace: boolean): ReportCategory | null {
  switch (event.type) {
    case 'pitEntry':
    case 'pitExit':
      return 'pitStrategy';
    case 'pitStop':
      return event.phase === 'out' || (typeof event.position === 'number' && event.position <= 5) ? 'pitStrategy' : null;
    case 'weatherUpdate':
      return event.change || event.opening || event.wet ? 'weather' : null;
    case 'flag':
      return isRace && ['yellow', 'caution', 'red'].includes(String(event.flag)) ? 'incidents' : null;
    case 'fieldIncident':
      return event.leader || (Array.isArray(event.others) && event.others.length > 0) ? 'incidents' : null;
    case 'nearbyIncident':
      return event.kind === 'slowed' ? 'incidents' : null;
    case 'incident':
      return typeof event.added === 'number' && event.added >= 4 ? 'mechanical' : null;
    case 'preRace':
      return 'preRace';
    case 'storyline': {
      const kind = (event.storyline as { kind?: string } | undefined)?.kind;
      return kind === 'longBattle' || kind === 'leaderPressure' ? 'battles' : 'driverPerformance';
    }
    default:
      return null;
  }
}

// What was said, for the shares, the intervals, the AI budget and the stories' follow-ups
export function commitReporter(
  desk: Desk,
  input: { now: number; lines: { speaker: 'lead' | 'color' | 'reporter'; ms: number; text: string }[]; reporterCategory: ReportCategory | null; report: ReportEvent | null; aiCall: boolean }
): void {
  const { now } = input;
  for (const l of input.lines) desk.spoken.push({ speaker: l.speaker, ms: l.ms, at: now });
  desk.spoken = desk.spoken.filter((s) => now - s.at < DESK_CONFIG.shareWindowMs);
  if (input.aiCall) desk.aiCalls = [...desk.aiCalls.filter((at) => now - at < DESK_CONFIG.aiWindowMs), now];
  const reporterText = input.lines.filter((l) => l.speaker === 'reporter').map((l) => l.text).join(' ');
  if (!reporterText || !input.reporterCategory) return;
  desk.lastReportAt = now;
  desk.lastByCategory[input.reporterCategory] = now;
  const r = input.report;
  if (r) {
    desk.pending = desk.pending.filter((p) => p.report !== r);
    if (r.story) {
      const story = desk.stories.get(r.story.id);
      if (story) {
        story.reports += 1;
        story.lastAt = now;
        story.said = [...story.said, reporterText.slice(0, 220)].slice(-4);
        if (r.story.stage === 'conclusion') story.closed = true;
      }
    }
  }
}

// A broadcast's own action, so the reporter waits for it to settle
export function noteMajorMoment(desk: Desk, now: number): void {
  desk.lastActionAt = now;
}

// The stories the reporter is following, for continuity in its next report
export function followedStories(desk: Desk, name: (n: string) => string, max: number): { story: string; reports: number; minutes: number; lastSaid: string | null }[] {
  return [...desk.stories.values()]
    .filter((s) => s.reports > 0 && !s.closed)
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, max)
    .map((s) => ({ story: `${s.trigger}: ${s.drivers.map(name).join(', ')}`, reports: s.reports, minutes: Math.max(1, Math.round((s.lastAt - s.startedAt) / 60_000)), lastSaid: s.said.at(-1) ?? null }));
}

// The report as a sentence of facts, with the drivers called by name (or car number)
export function describeReport(r: ReportEvent, name: (n: string) => string): string {
  return r.headline.replace(/\{(\d+)\}/g, (_, i: string) => (r.drivers[Number(i)] ? name(r.drivers[Number(i)]) : 'a car'));
}
