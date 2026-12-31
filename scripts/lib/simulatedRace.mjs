// A simulated race in the collector's timeline format, for AI Race Director's tests: cars driven round a made-up lap a
// tenth of a second at a time, with things done to them. Never shown to anyone as a race.
import { TimelineWriter } from '../../src/lib/raceDirector/timelineWriter.ts';
import { emptyTimeline, readChunk } from '../../src/lib/raceDirector/timelineFormat.ts';

const STATE = { parade: 3, racing: 4, checkered: 5, coolDown: 6 };
export const FLAGS = { green: 0x4, white: 0x2, checkered: 0x1, yellow: 0x8, caution: 0x4000 };

// Faster on three straights, slower in three corners; averages 1
const shape = (p) => 1 + 0.45 * Math.sin(2 * Math.PI * 3 * p);

/*
  cars: [{ idx, grid (laps behind the line, e.g. 0.002), lap (seconds), classId, does: [...] }]
  does: { from, to, ...one of }
    pace: n          drives at n times its pace
    surface: 0       off track
    gone: true       not in the world
    pit: seconds     (from only) on pit road from `from`, stopped that long in its stall in the middle, 20 s in all besides
    moveTo: pct      (from only) put there at once, in its pit stall for 10 s
    back: true       rolls backwards
  green, laps, rolling, formation (seconds of parade before green), flags: [{ from, to, bits }], incidents: [{ t, add }]
  yaw: [{ from, to, rate }], hz, silent: [{ from, to }] (nothing recorded), noStates, noFlags, noSurface, lapsFrom (raw lap offset)
*/
/** @param {Record<string, any>} options */
export function simulate({ cars, laps = 5, green = 20, rolling = false, flags = [], incidents = [], yaw = [], hz = 2, silent = [], from = 0, noStates = false, noFlags = false, noSurface = false, rawLapOffset = 0, player = 0, until, markers = [], lastLapTimes = false, trackM = 5000 }) {
  const writer = new TimelineWriter();
  const state = cars.map((c) => ({
    ...c, does: c.does ?? [], u: 1 - (c.grid ?? 0), lapStart: null, last: -1, best: -1, done: 0, finished: null, speed: 0,
  }));
  let checkered = null;
  let scoring = new Map(state.map((c, i) => [c.idx, i + 1]));
  const every = Math.round(10 / hz);
  const limit = until ?? 4 * 3600;
  let points = 0;
  let lastBits = null;
  let lastState = null;
  const pending = [...markers];
  for (let n = 0; n / 10 <= limit; n++) {
    const t = n / 10;
    const racing = t >= green;
    for (const car of state) {
      const doing = car.does.filter((d) => t >= d.from && t < (d.to ?? Infinity));
      const one = (key) => doing.find((d) => d[key] !== undefined)?.[key];
      car.gone = one('gone') ?? false;
      car.surface = one('surface') ?? 3;
      car.pitting = false;
      const pit = car.does.find((d) => d.pit !== undefined && t >= d.from && t < d.from + 20 + d.pit);
      let v = 0;
      if (racing || rolling) v = (shape(car.u % 1) / car.lap) * (one('pace') ?? 1) * (racing ? 1 : 0.35);
      if (one('back')) v = -0.0012;
      if (pit) {
        car.pitting = true;
        const into = t - pit.from;
        const stopped = into >= 10 && into < 10 + pit.pit;
        car.surface = stopped ? 1 : 2;
        v = stopped ? 0 : v * 0.4;
      }
      const move = car.does.find((d) => d.moveTo !== undefined && t >= d.from && t < d.from + 10);
      if (move) {
        if (Math.abs(t - move.from) < 0.05) car.u = Math.floor(car.u) + move.moveTo;
        car.surface = 1;
        car.pitting = true;
        v = 0;
      }
      if (racing && !rolling && t < green + 6) v *= (t - green) / 6;
      const before = car.u;
      car.u += v * 0.1;
      if (rolling && !racing && car.u >= 1.0) car.u = before; // waits short of the line
      car.speed = v;
      if (Math.floor(car.u) > Math.floor(before) && racing) {
        const at = t - 0.1 + (0.1 * (Math.floor(car.u) - before)) / (car.u - before);
        if (car.lapStart != null) {
          car.done++;
          car.last = Math.round((at - car.lapStart) * 1000);
          car.best = car.best < 0 ? car.last : Math.min(car.best, car.last);
        }
        car.lapStart = at;
        if (car.done >= laps && checkered == null) checkered = t;
        if (checkered != null && car.finished == null && car.done > 0) car.finished = at;
        // Scored as they cross the line, like iRacing
        const running = [...state].sort((a, b) => (a.finished ?? 1e9) - (b.finished ?? 1e9) || b.u - a.u);
        scoring = new Map(running.map((c, i) => [c.idx, i + 1]));
      }
    }
    for (const i of incidents) if (Math.abs(t - i.t) < 0.05) points += i.add;
    if (t < from || silent.some((s) => t >= s.from && t < s.to)) continue;
    const sessionState = checkered == null ? (racing ? STATE.racing : STATE.parade) : t < checkered + 60 ? STATE.checkered : STATE.coolDown;
    const leaderDone = Math.max(...state.map((c) => c.done));
    const bits = flags.filter((f) => t >= f.from && t < f.to).reduce((b, f) => b | f.bits, (checkered != null ? FLAGS.checkered : 0) | (leaderDone === laps - 1 && checkered == null ? FLAGS.white : 0));
    if (bits !== lastBits || sessionState !== lastState) {
      writer.session(t * 1000, { flags: noFlags ? null : bits, state: noStates ? null : sessionState, timeRemain: null, lapsRemain: Math.max(0, laps - leaderDone) });
      [lastBits, lastState] = [bits, sessionState];
    }
    while (pending.length > 0 && pending[0].t <= t) writer.marker(t * 1000, (({ t: _, ...m }) => m)(pending.shift()));
    const field = [];
    for (const car of state) {
      if (n % every !== car.idx % every && !(noSurface === null)) if (n % every !== 0) continue;
      const lap = Math.floor(car.u) + rawLapOffset;
      field.push(car.gone
        ? { idx: car.idx, pct: null }
        : { idx: car.idx, pct: ((car.u % 1) + 1) % 1, lap, done: car.done, pos: scoring.get(car.idx), classPos: 1 + state.filter((c) => c.classId === car.classId && scoring.get(c.idx) < scoring.get(car.idx)).length, surface: noSurface ? 3 : car.surface, pit: car.pitting, lastMs: car.last, bestMs: car.best });
    }
    if (field.length > 0) writer.field(t * 1000, field);
    const me = state.find((c) => c.idx === player);
    if (me && n % 5 === 0)
      writer.player(t * 1000, { speed: Math.abs(me.speed) * trackM, incidents: points, yawRate: yaw.find((y) => t >= y.from && t < y.to)?.rate ?? 0.2, inCar: !me.gone, inStall: me.surface === 1 });
    if (checkered != null && t > checkered + 100) break;
  }
  return writer.finish();
}

export function read(...chunks) {
  const timeline = emptyTimeline();
  for (const chunk of chunks) readChunk(chunk, timeline);
  return timeline;
}

export function contextOf(cars, extra = {}) {
  return {
    drivers: cars.map((c) => ({ carIdx: c.idx, name: `Driver ${c.idx}`, carNumber: String(c.idx), customerId: null, teamName: null, car: null, carPath: null, classId: c.classId ?? 1, className: null, classColor: null, iRating: null, license: null, isPlayer: c.idx === 0 })),
    playerCarIdx: 0, grid: [], results: [], resultsOfficial: false, standingStart: null, trackLengthM: 5000, areas: [{ name: 'T1', start: 0.1, end: 0.2 }, { name: 'T4&5', start: 0.5, end: 0.6 }], ...extra,
  };
}
