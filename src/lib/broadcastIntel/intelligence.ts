import type { BroadcastTracker, CarStats } from '../broadcastTracker.ts';
import type { Certainty, Evidence } from './types.ts';

// The Race Intelligence Engine (docs/broadcast-intelligence.md): turns the field-wide tracker's raw state into race
// intelligence over time, not instants: gap trends over a rolling window between class neighbours, trains of three or
// more cars, cars within a car length, pace trends and consistency, progress through the field, offset pit strategies.
// Every insight says how sure it is (a fact, a calculation, an interpretation to hedge, or a prediction) and what
// evidence it rests on. Runs on the tracker the Channel already has, at most every INTERVAL_MS; nothing is stored.
// Pure.

export type TrackerView = Pick<BroadcastTracker, 'roster' | 'carStats' | 'runningOrder' | 'gapBetween' | 'pitReport' | 'multiClass' | 'userIdx'>;

export type InsightKind =
  | 'closingFast'
  | 'pullingAway'
  | 'alongside'
  | 'train'
  | 'paceImproving'
  | 'paceFading'
  | 'metronomic'
  | 'inconsistent'
  | 'progression'
  | 'fastestInClass'
  | 'offsetStrategy';

export type Insight = {
  id: string;
  kind: InsightKind;
  drivers: string[];
  cars: number[];
  certainty: Certainty;
  importance: number; // 1-10
  evidence: Evidence[];
  facts: Record<string, number | string | null>;
  // A factual sentence in English for the prompt; the announcers phrase it themselves
  text: string;
};

type GapSample = { at: number; gap: number };

export type IntelState = {
  lastAt: number;
  pairs: Map<string, GapSample[]>;
  insights: Insight[];
};

export const INTEL_CONFIG = {
  intervalMs: 2_000,
  windowMs: 90_000,
  minWindowMs: 20_000,
  // seconds a lap closed or opened to count as fast
  fastClosingPerLap: 0.3,
  trainGap: 1.0,
  alongsideGap: 0.1,
  improvingTrend: -0.3,
  fadingTrend: 0.5,
  metronomicSpread: 0.25,
  inconsistentSpread: 1.0,
  progressionPlaces: 3,
} as const;

export const newIntelState = (): IntelState => ({ lastAt: 0, pairs: new Map(), insights: [] });

const r1 = (n: number) => Math.round(n * 10) / 10;

function classes(t: TrackerView): (string | null)[] {
  return [...new Set(t.roster().map((r) => r.carClass))];
}

// Brings the insights up to date (at most every intervalMs) and returns them, most important first
export function analyzeRace(state: IntelState, tracker: TrackerView, now: number): Insight[] {
  if (now - state.lastAt < INTEL_CONFIG.intervalMs) return state.insights;
  state.lastAt = now;
  const out: Insight[] = [];
  const stats = new Map<number, CarStats>();
  const statOf = (idx: number) => {
    if (!stats.has(idx)) {
      const s = tracker.carStats(idx);
      if (s) stats.set(idx, s);
    }
    return stats.get(idx) ?? null;
  };
  const seenPairs = new Set<string>();
  for (const cls of classes(tracker)) {
    const order = tracker.runningOrder(60, cls);
    let run: typeof order = [];
    const flushTrain = () => {
      if (run.length >= 3) {
        const drivers = run.map((c) => c.driver);
        out.push({
          id: `train:${run.map((c) => c.idx).join('-')}`,
          kind: 'train',
          drivers,
          cars: run.map((c) => c.idx),
          certainty: 'calculated',
          importance: Math.min(10, 3 + run.length + (run[0].position <= 3 ? 2 : 0)),
          evidence: ['battle', 'gap', 'position'],
          facts: { cars: run.length, fromPosition: run[0].position, toPosition: run[run.length - 1].position },
          text: `${run.length} cars within a second of each other from P${run[0].position} to P${run[run.length - 1].position}: ${drivers.join(', ')}`,
        });
      }
      run = [];
    };
    for (let i = 0; i < order.length; i++) {
      const behind = order[i];
      const ahead = order[i - 1];
      if (!ahead) {
        run = [behind];
        continue;
      }
      const gap = tracker.gapBetween(ahead.idx, behind.idx);
      if (gap === null || gap < 0 || gap > 60) {
        flushTrain();
        run = [behind];
        continue;
      }
      if (gap <= INTEL_CONFIG.trainGap) run.push(behind);
      else {
        flushTrain();
        run = [behind];
      }
      const key = `${ahead.idx}>${behind.idx}`;
      seenPairs.add(key);
      const samples = (state.pairs.get(key) ?? []).filter((s) => now - s.at <= INTEL_CONFIG.windowMs);
      samples.push({ at: now, gap });
      state.pairs.set(key, samples);
      if (gap <= INTEL_CONFIG.alongsideGap) {
        out.push({
          id: `alongside:${key}`,
          kind: 'alongside',
          drivers: [behind.driver, ahead.driver],
          cars: [behind.idx, ahead.idx],
          certainty: 'calculated',
          importance: Math.min(10, 6 + (ahead.position <= 3 ? 2 : 0)),
          evidence: ['battle', 'gap', 'alongside', 'position'],
          facts: { position: ahead.position, gap: r1(gap) },
          text: `${behind.driver} is within about a car length of ${ahead.driver} for P${ahead.position} (a gap of a tenth or less, worked out from track position)`,
        });
      }
      const oldest = samples[0];
      const span = now - oldest.at;
      const lapTime = statOf(behind.idx)?.average ?? statOf(behind.idx)?.best ?? null;
      if (span >= INTEL_CONFIG.minWindowMs && lapTime && gap < 5) {
        const perLap = ((oldest.gap - gap) / span) * 1000 * lapTime;
        if (Math.abs(perLap) >= INTEL_CONFIG.fastClosingPerLap) {
          const closing = perLap > 0;
          out.push({
            id: `${closing ? 'closing' : 'pulling'}:${key}`,
            kind: closing ? 'closingFast' : 'pullingAway',
            drivers: closing ? [behind.driver, ahead.driver] : [ahead.driver, behind.driver],
            cars: [behind.idx, ahead.idx],
            certainty: 'calculated',
            importance: Math.min(10, 3 + Math.round(Math.abs(perLap) * 3) + (ahead.position <= 3 ? 2 : 0)),
            evidence: ['gap', 'gapTrend', 'battle', 'position'],
            facts: { position: ahead.position, gap: r1(gap), gapBefore: r1(oldest.gap), secondsPerLap: r1(Math.abs(perLap)), overSeconds: Math.round(span / 1000) },
            text: closing
              ? `${behind.driver} has closed on ${ahead.driver} (P${ahead.position}) from ${r1(oldest.gap)} s to ${r1(gap)} s over the last ${Math.round(span / 1000)} seconds, about ${r1(perLap)} s a lap`
              : `${ahead.driver} (P${ahead.position}) has pulled away from ${behind.driver} from ${r1(oldest.gap)} s to ${r1(gap)} s over the last ${Math.round(span / 1000)} seconds, about ${r1(-perLap)} s a lap`,
          });
        }
      }
    }
    flushTrain();
  }
  for (const key of state.pairs.keys()) if (!seenPairs.has(key)) state.pairs.delete(key);

  // Each car's pace, consistency and progress
  const pits = tracker.pitReport();
  for (const r of tracker.roster()) {
    const s = statOf(r.idx);
    if (!s) continue;
    const isListener = r.idx === tracker.userIdx;
    const bonus = isListener ? 1 : 0;
    if (s.trend !== null && s.trend <= INTEL_CONFIG.improvingTrend) {
      out.push(car(s, 'paceImproving', 'calculated', 3 + bonus, ['lapTime', 'lapTrend'], { secondsFaster: r1(-s.trend) }, `${s.driver}'s last three clean laps average ${r1(-s.trend)} s quicker than the three before`));
    } else if (s.trend !== null && s.trend >= INTEL_CONFIG.fadingTrend) {
      out.push(
        car(s, 'paceFading', 'calculated', 3 + bonus, ['lapTime', 'lapTrend'], { secondsSlower: r1(s.trend), cleanLaps: s.cleanLaps }, `${s.driver}'s last three clean laps average ${r1(s.trend)} s slower than the three before (the cause is not measured: tires, traffic or a mistake are possible)`)
      );
    }
    if (s.consistency !== null && s.cleanLaps >= 5) {
      if (s.consistency <= INTEL_CONFIG.metronomicSpread)
        out.push(car(s, 'metronomic', 'calculated', 2 + bonus, ['consistency', 'lapTime'], { spread: Math.round(s.consistency * 100) / 100, laps: s.cleanLaps }, `${s.driver}'s clean laps vary by only ${Math.round(s.consistency * 100) / 100} s (standard deviation over ${s.cleanLaps} laps)`));
      else if (s.consistency >= INTEL_CONFIG.inconsistentSpread)
        out.push(car(s, 'inconsistent', 'calculated', 2 + bonus, ['consistency', 'lapTime'], { spread: r1(s.consistency), laps: s.cleanLaps }, `${s.driver}'s lap times vary by ${r1(s.consistency)} s (standard deviation), less consistent than most`));
    }
    if (s.gained !== null && s.gained >= INTEL_CONFIG.progressionPlaces && s.startPosition !== null && s.position !== null) {
      out.push(car(s, 'progression', 'fact', 3 + Math.min(4, s.gained - 2) + bonus, ['position', 'storyline'], { from: s.startPosition, to: s.position, gained: s.gained }, `${s.driver} has gained ${s.gained} places since the start, P${s.startPosition} to P${s.position}`));
    }
    if (s.paceRank === 1 && s.cleanLaps >= 3) {
      out.push(car(s, 'fastestInClass', 'calculated', 3 + bonus, ['lapTime', 'lapTrend'], { averageLast3: null }, `${s.driver} has the quickest average of the last three clean laps in ${s.carClass ? `the ${s.carClass} class` : 'the field'}`));
    }
  }
  // Neighbours on different numbers of stops: an offset strategy, and what it could mean
  const stopsOf = new Map(pits.map((p) => [p.idx, p.pitStops]));
  for (const cls of classes(tracker)) {
    const order = tracker.runningOrder(30, cls);
    for (let i = 1; i < order.length; i++) {
      const a = order[i - 1];
      const b = order[i];
      const sa = stopsOf.get(a.idx) ?? 0;
      const sb = stopsOf.get(b.idx) ?? 0;
      const gap = tracker.gapBetween(a.idx, b.idx);
      if (sa === sb || gap === null || gap > 25) continue;
      const fewer = sa < sb ? a : b;
      const more = sa < sb ? b : a;
      out.push({
        id: `offset:${a.idx}-${b.idx}`,
        kind: 'offsetStrategy',
        drivers: [fewer.driver, more.driver],
        cars: [fewer.idx, more.idx],
        certainty: 'calculated',
        importance: 4 + (a.position <= 3 ? 2 : 0),
        evidence: ['pit', 'gap', 'position'],
        facts: { position: a.position, gap: r1(gap), stopsFewer: Math.min(sa, sb), stopsMore: Math.max(sa, sb) },
        text: `${fewer.driver} has made ${Math.min(sa, sb)} pit stop${Math.min(sa, sb) === 1 ? '' : 's'} and ${more.driver} ${Math.max(sa, sb)}, ${r1(gap)} s apart on track: their real order depends on the stops still to come`,
      });
    }
  }
  state.insights = out.sort((x, y) => y.importance - x.importance).slice(0, 30);
  return state.insights;
}

function car(s: CarStats, kind: InsightKind, certainty: Certainty, importance: number, evidence: Evidence[], facts: Insight['facts'], text: string): Insight {
  return { id: `${kind}:${s.idx}`, kind, drivers: [s.driver], cars: [s.idx], certainty, importance: Math.min(10, importance), evidence, facts, text };
}

// The insights about the cars in a moment, then the most important others, for the prompt
export function relevantInsights(insights: Insight[], cars: number[], max = 5): Insight[] {
  const mine = insights.filter((i) => i.cars.some((c) => cars.includes(c)));
  const others = insights.filter((i) => !mine.includes(i) && i.importance >= 6);
  return [...mine, ...others].slice(0, max);
}
