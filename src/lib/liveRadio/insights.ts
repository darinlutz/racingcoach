// Live Radio's continuous engineering analysis (docs/live-radio.md, Intelligent Radio Decision Engine): turns the
// driver's live session (the Session Intelligence snapshot, snapshot.ts) into proposed messages (Insights) for the
// decision engine (radioEngine.ts). It runs on every poll; a message is proposed only when something changed
// meaningfully (edge triggered, with hysteresis), so a telemetry update never becomes a message by itself:
// - critical: fuel won't reach the finish within a lap or two, box this lap or run dry, a black, repair or
//   disqualified flag, a red flag, a full course yellow
// - strategy: the pit window opening, the fuel projection going short (or changing by a lap), the car behind closing
//   in a race (or the driver catching the car ahead), rain starting, getting heavier or easing, the track temperature
//   moving a lot
// - feedback: a personal best
// - routine: a lap completed (logged and never said unless asked)
// Only measured values or the snapshot's own estimates (marked) are used; nothing missing is filled in. Pure apart
// from the snapshot type.

import type { RadioSnapshot } from './snapshot';
import { COMM_PRIORITY, type CommCategory, type CommsSettings } from './comms.ts';
import type { Insight } from './radioEngine.ts';

export type DetectorState = {
  // The snapshot's session (car, track, session type): a new one starts every detector over
  session: string | null;
  lap: number | null;
  // The gap to the car behind and ahead at the start of each of the last few laps (race, live timing), by car number
  gapHistory: { lap: number; behind: number | null; behindCar: string | null; ahead: number | null; aheadCar: string | null }[];
  // What each detector last proposed (its numbers), for hysteresis
  said: Record<string, Record<string, number | string | boolean | null>>;
  flag: string | null;
  driverFlags: string[];
  rain: number | null;
  lastBestLap: number | null;
  pitWindowOpenFor: string | null;
};

export const emptyDetectors = (): DetectorState => ({
  session: null,
  lap: null,
  gapHistory: [],
  said: {},
  flag: null,
  driverFlags: [],
  rain: null,
  lastBestLap: null,
  pitWindowOpenFor: null,
});

let seq = 0;
const newId = (now: number) => `i${now.toString(36)}${(seq++ % 1296).toString(36).padStart(2, '0')}`;

const tenths = (s: number) => {
  const t = Math.round(Math.abs(s) * 10);
  return t === 0 ? 'under a tenth' : t < 10 ? `${t} tenth${t === 1 ? '' : 's'}` : `${(Math.abs(s)).toFixed(1)} seconds`;
};
const r1 = (n: number) => Math.round(n * 10) / 10;

export function detectInsights(
  stateIn: DetectorState,
  snap: RadioSnapshot,
  settings: CommsSettings,
  now: number
): { state: DetectorState; insights: Insight[] } {
  const insights: Insight[] = [];
  if (!snap.live) return { state: stateIn, insights };
  const sessionKey = [snap.car, snap.trackKey ?? snap.track, snap.sessionType, snap.sessionName].join('|');
  const state: DetectorState = stateIn.session === sessionKey ? { ...stateIn, said: { ...stateIn.said } } : { ...emptyDetectors(), session: sessionKey };
  const sig = settings.significance;
  const isRace = snap.profile === 'race';
  const make = (
    key: string,
    category: CommCategory,
    priority: number,
    message: string,
    facts: Insight['facts'],
    f: { severity: number; actionability: number; timeSensitivity: number; confidence: number; level?: number; corner?: string | null; expires?: number }
  ): Insight => ({
    id: newId(now),
    key,
    category,
    priority,
    message,
    facts,
    severity: f.severity,
    actionability: f.actionability,
    timeSensitivity: f.timeSensitivity,
    confidence: f.confidence,
    level: f.level,
    corner: f.corner ?? null,
    lap: snap.lap,
    createdAt: now,
    expiresAt: now + (f.expires ?? settings.expirySeconds[category]) * 1000,
    dataAgeMs: snap.ageMs,
  });

  // ---- Flags (critical, edge triggered) ----
  const flag = snap.flag?.flag ?? null;
  const driverFlags = snap.flag?.driverFlags ?? [];
  for (const f of driverFlags) {
    if (state.driverFlags.includes(f) || f === 'blue') continue;
    const what =
      f === 'black' ? 'Black flag shown to the driver: they must serve a penalty on pit road.'
        : f === 'repair' ? 'Meatball (repair) flag shown: the car must pit for repairs.'
          : f === 'disqualified' ? 'The driver has been disqualified (iRacing flag).'
            : `Flag shown to the driver: ${f}.`;
    insights.push(make(`flag.driver.${f}`, 'critical', COMM_PRIORITY.critical, what, { flag: f }, { severity: 30, actionability: 25, timeSensitivity: 10, confidence: 1, level: 1 }));
  }
  if (flag && flag !== state.flag) {
    if (flag === 'red') {
      insights.push(make('flag.red', 'critical', COMM_PRIORITY.critical, 'Red flag: the session is stopped. Slow down and follow the procedure.', { flag }, { severity: 30, actionability: 25, timeSensitivity: 10, confidence: 1, level: 1 }));
    } else if (flag === 'caution' || (flag === 'yellow' && snap.flag?.waving)) {
      insights.push(make('flag.yellow', 'critical', COMM_PRIORITY.critical, 'Full course yellow: slow down, no overtaking.', { flag }, { severity: 28, actionability: 22, timeSensitivity: 10, confidence: 1, level: 1 }));
    } else if (flag === 'green' && (state.flag === 'caution' || state.flag === 'yellow')) {
      insights.push(make('flag.green', 'flag', COMM_PRIORITY.strategy, 'Green flag: the caution is over, racing resumes.', { flag }, { severity: 22, actionability: 20, timeSensitivity: 10, confidence: 1 }));
    } else if (flag === 'white' && isRace) {
      insights.push(make('flag.white', 'flag', COMM_PRIORITY.coaching, 'White flag: last lap.', { flag }, { severity: 15, actionability: 10, timeSensitivity: 9, confidence: 1 }));
    }
  }
  state.flag = flag;
  state.driverFlags = driverFlags;

  // ---- Lap boundary: routine lap, personal best, gaps per lap ----
  const newLap = snap.lap !== null && state.lap !== null && snap.lap > state.lap;
  if (newLap && snap.lastLap !== null) {
    const pb = snap.bestLap !== null && Math.abs(snap.lastLap - snap.bestLap) < 0.0005 && state.lastBestLap !== null && snap.bestLap < state.lastBestLap - 0.0005;
    if (pb && state.lastBestLap !== null) {
      const gain = state.lastBestLap - snap.lastLap;
      insights.push(
        make('feedback.personalBest', 'feedback', COMM_PRIORITY.feedback, `New personal best lap, ${snap.lastLap.toFixed(3)} seconds, ${tenths(gain)} quicker than the previous best.`, { lapTime: snap.lastLap, gain: r1(gain) }, { severity: 12, actionability: 6, timeSensitivity: 6, confidence: 1, expires: 30 })
      );
    } else {
      insights.push(make('routine.lap', 'routine', COMM_PRIORITY.routine, `Lap completed in ${snap.lastLap.toFixed(3)} seconds.`, { lapTime: snap.lastLap }, { severity: 2, actionability: 0, timeSensitivity: 2, confidence: 1 }));
    }
  }
  if (snap.bestLap !== null) state.lastBestLap = snap.bestLap;

  if (isRace && snap.lap !== null && snap.lap !== state.lap) {
    const live = (n: RadioSnapshot['ahead']) => (n && n.gapFrom === 'liveTiming' && n.gapSeconds !== null ? n.gapSeconds : null);
    state.gapHistory = [
      ...state.gapHistory.filter((g) => g.lap < snap.lap!),
      { lap: snap.lap, behind: live(snap.behind), behindCar: snap.behind?.number ?? null, ahead: live(snap.ahead), aheadCar: snap.ahead?.number ?? null },
    ].slice(-4);
    const closing = closingRate(state.gapHistory, 'behind');
    if (closing && closing.rate >= sig.gapClosingPerLap && closing.gap <= sig.gapAlertWithin) {
      const prev = state.said['gaps.behind.closing'];
      const moved = !prev || prev.car !== closing.car || Math.abs(Number(prev.gap) - closing.gap) >= sig.gapChangeToRepeat || Math.abs(Number(prev.rate) - closing.rate) >= 0.3;
      if (moved) {
        const laps = closing.rate > 0 ? Math.max(1, Math.ceil(closing.gap / closing.rate)) : null;
        const who = snap.behind?.driver ? `${snap.behind.driver} (car ${closing.car ?? '?'})` : `Car ${closing.car ?? '?'}`;
        const facts = { car: closing.car, gap: r1(closing.gap), rate: r1(closing.rate), laps };
        state.said['gaps.behind.closing'] = facts;
        insights.push(
          make('gaps.behind.closing', 'gaps', COMM_PRIORITY.strategy, `${who} behind is ${r1(closing.gap)} seconds back and gaining about ${tenths(closing.rate)} a lap (measured over ${closing.laps} laps)${laps ? `; at this rate in range in about ${laps} lap${laps === 1 ? '' : 's'}` : ''}.`, facts, { severity: 22, actionability: 18, timeSensitivity: 8, confidence: closing.laps >= 3 ? 0.9 : 0.75 })
        );
      }
    }
    const catching = closingRate(state.gapHistory, 'ahead');
    if (catching && catching.rate >= sig.gapClosingPerLap && catching.gap <= sig.gapAlertWithin + 1) {
      const prev = state.said['gaps.ahead.catching'];
      const moved = !prev || prev.car !== catching.car || Math.abs(Number(prev.gap) - catching.gap) >= sig.gapChangeToRepeat;
      if (moved) {
        const facts = { car: catching.car, gap: r1(catching.gap), rate: r1(catching.rate) };
        state.said['gaps.ahead.catching'] = facts;
        const who = snap.ahead?.driver ? `${snap.ahead.driver} (car ${catching.car ?? '?'})` : `Car ${catching.car ?? '?'}`;
        insights.push(
          make('gaps.ahead.catching', 'gaps', COMM_PRIORITY.strategy, `Catching ${who} ahead: ${r1(catching.gap)} seconds, taking about ${tenths(catching.rate)} a lap (measured over ${catching.laps} laps).`, facts, { severity: 18, actionability: 16, timeSensitivity: 6, confidence: catching.laps >= 3 ? 0.9 : 0.75 })
        );
      }
    }
  }

  // ---- Fuel and pit window (races, from the fuel plan's estimates) ----
  const fuel = snap.fuel;
  if (isRace && fuel && fuel.lapsOfFuel !== null && fuel.lapsToGo !== null && fuel.perLap !== null && snap.onTrack) {
    const shortLaps = r1(fuel.lapsToGo - fuel.lapsOfFuel);
    const stopsAhead = (fuel.stopsNeeded ?? 0) > 0;
    if (fuel.latestStopInLaps === 0 && stopsAhead) {
      insights.push(
        make('fuel.boxNow', 'critical', COMM_PRIORITY.critical, `Box this lap for fuel: ${fuel.lapsOfFuel} laps of fuel left (estimated), not enough for the next stint.`, { lapsOfFuel: fuel.lapsOfFuel, short: shortLaps }, { severity: 30, actionability: 25, timeSensitivity: 10, confidence: 0.9, level: 2 })
      );
    } else if (shortLaps > 0 && fuel.lapsOfFuel <= sig.fuelCriticalLaps) {
      // A lasting condition, not an event: said when it starts and again only as each whole lap of fuel goes
      const level = Math.max(1, Math.ceil(sig.fuelCriticalLaps) - Math.ceil(fuel.lapsOfFuel) + 1);
      const prev = state.said['fuel.critical'];
      if (!prev || level > Number(prev.level)) {
        state.said['fuel.critical'] = { level };
        insights.push(
          make('fuel.critical', 'critical', COMM_PRIORITY.critical, `Fuel critical: ${fuel.lapsOfFuel} laps of fuel left (estimated) with ${fuel.lapsToGo} to go. Pit for fuel or save hard.`, { lapsOfFuel: fuel.lapsOfFuel, lapsToGo: fuel.lapsToGo }, { severity: 30, actionability: 25, timeSensitivity: 10, confidence: 0.85, level })
        );
      }
    } else if (shortLaps >= sig.fuelShortLaps && !stopsAhead) {
      // Short of the finish with no stop planned: a lift-and-coast or a splash
      const prev = state.said['fuel.short'];
      if (!prev || Math.abs(Number(prev.short) - shortLaps) >= 1) {
        const facts = { short: shortLaps, lapsOfFuel: fuel.lapsOfFuel, lapsToGo: fuel.lapsToGo, perLap: fuel.perLap };
        state.said['fuel.short'] = facts;
        insights.push(
          make('fuel.short', 'fuel', COMM_PRIORITY.strategy, `Fuel projection (estimated): about ${shortLaps} laps short of the finish (${fuel.lapsOfFuel} laps of fuel, ${fuel.lapsToGo} to go, ${fuel.perLap} ${fuel.unit} a lap). Save fuel with lift and coast, or plan a splash.`, facts, { severity: 24, actionability: 22, timeSensitivity: 7, confidence: 0.8 })
        );
      }
    } else if (state.said['fuel.short'] && shortLaps <= 0) {
      // Back to enough: said once
      delete state.said['fuel.short'];
      insights.push(make('fuel.ok', 'fuel', COMM_PRIORITY.feedback, `Fuel projection (estimated) now reaches the finish: ${fuel.lapsOfFuel} laps of fuel for ${fuel.lapsToGo} to go.`, { lapsOfFuel: fuel.lapsOfFuel, lapsToGo: fuel.lapsToGo }, { severity: 14, actionability: 8, timeSensitivity: 4, confidence: 0.8 }));
    }
    const window = fuel.earliestOneStopInLaps;
    const stint = `${sessionKey}|${fuel.stopsNeeded}`;
    if (stopsAhead && window !== null && window <= 0 && state.pitWindowOpenFor !== stint && fuel.latestStopInLaps !== 0) {
      state.pitWindowOpenFor = stint;
      insights.push(
        make('strategy.pitWindow', 'strategy', COMM_PRIORITY.strategy, `The fuel pit window is open (estimated): one stop from now reaches the finish; latest stop in about ${fuel.latestStopInLaps ?? '?'} laps.${snap.pitLoss ? ` A stop costs about ${snap.pitLoss.seconds} seconds (measured).` : ''}`, { latest: fuel.latestStopInLaps, pitLoss: snap.pitLoss?.seconds ?? null }, { severity: 24, actionability: 22, timeSensitivity: 7, confidence: 0.8 })
      );
    }
  }

  // ---- Weather ----
  const rain = snap.weather?.rainPct ?? null;
  if (rain !== null && state.rain !== null) {
    const started = state.rain < 5 && rain >= 5;
    const stopped = state.rain >= 5 && rain < 2;
    const trend = snap.weather?.trend?.rain ?? null;
    const prev = state.said['weather.rain'];
    if (started || stopped || (trend && prev?.trend !== trend && rain >= 5)) {
      const facts = { rain, trend, wetness: snap.weather?.trackWetness ?? null };
      state.said['weather.rain'] = facts;
      const what = started ? `Rain has started (${rain}% precipitation).` : stopped ? 'The rain has stopped.' : `Rain is getting ${trend === 'heavier' ? 'heavier' : 'lighter'} (${rain}% precipitation).`;
      insights.push(make('weather.rain', 'weather', COMM_PRIORITY.strategy, `${what} Grip will change; adjust braking and throttle.`, facts, { severity: 24, actionability: 18, timeSensitivity: 8, confidence: 0.9 }));
    }
  }
  if (rain !== null) state.rain = rain;
  const tempTrend = snap.weather?.trend?.trackTempPerMinutes ?? null;
  if (tempTrend !== null && snap.weather?.trackTemp && Math.abs(tempTrend) >= sig.trackTempChange) {
    const prev = state.said['weather.trackTemp'];
    if (!prev || Math.sign(Number(prev.change)) !== Math.sign(tempTrend)) {
      const facts = { change: tempTrend, minutes: snap.weather.trend!.minutes, temp: snap.weather.trackTemp.value };
      state.said['weather.trackTemp'] = facts;
      insights.push(
        make('weather.trackTemp', 'weather', COMM_PRIORITY.feedback, `Track temperature ${tempTrend > 0 ? 'up' : 'down'} ${Math.abs(tempTrend)} degrees over ${facts.minutes} minutes, now ${facts.temp} ${snap.weather.trackTemp.unit}; grip will shift.`, facts, { severity: 12, actionability: 8, timeSensitivity: 3, confidence: 0.85 })
      );
    }
  }

  state.lap = snap.lap ?? state.lap;
  return { state, insights };
}

// How fast a gap shrinks a lap, over the laps recorded with the same car: positive when it closes
function closingRate(history: DetectorState['gapHistory'], side: 'behind' | 'ahead'): { rate: number; gap: number; laps: number; car: string | null } | null {
  const last = history[history.length - 1];
  if (!last) return null;
  const car = side === 'behind' ? last.behindCar : last.aheadCar;
  const run = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    const g = side === 'behind' ? h.behind : h.ahead;
    if (g === null || (side === 'behind' ? h.behindCar : h.aheadCar) !== car) break;
    run.unshift({ lap: h.lap, gap: g });
  }
  if (run.length < 3) return null;
  const first = run[0];
  const now = run[run.length - 1];
  const laps = now.lap - first.lap;
  if (laps <= 0) return null;
  return { rate: (first.gap - now.gap) / laps, gap: now.gap, laps, car };
}
