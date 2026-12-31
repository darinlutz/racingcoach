import type { Timeline } from './timelineFormat.ts';
import type { RaceContext } from './types.ts';

// The race as a grid of half-second steps, worked out from the timeline: how far every car has gone, in laps, so who is
// ahead of whom on the road follows from it, whatever iRacing's scoring says and whenever it says it. Pure.

export const STEP = 0.5; // seconds
const FLAG = { known: 1, pit: 2, off: 4, stall: 8, jump: 16 } as const;
// A car's samples this far apart (ms) say nothing about what it did between them
const LOST_MS = 3000;
// Laps a second no car reaches: further than this between samples, it was moved (towed, reset) rather than driven
const FASTEST = 0.12;

const CAUTION_BITS = 0x4000 | 0x8000;
const YELLOW_BITS = 0x0008 | 0x0100;
const RED_BIT = 0x0010;
const WHITE_BIT = 0x0002;

export type Interval = { start: number; end: number };

export class CarLine {
  readonly idx: number;
  readonly classId: number;
  // Laps since the start: 0.98 on the grid just before the line, 1.0 crossing it for the first time. Where the car isn't
  // seen, the last known value
  readonly progress: Float64Array;
  readonly flags: Uint8Array;
  crossings: { lap: number; t: number }[] = []; // each time it crosses the line: the lap it starts (1 at the start of the race), and when
  jumps: { t: number; toStall: boolean }[] = [];
  gone: { t: number; back: number | null; fromStall: boolean }[] = []; // it left the world, and when it came back
  pits: { entry: number; exit: number | null; stall: number; entrySeen: boolean }[] = [];
  offs: { start: number; end: number; pct: number }[] = [];
  finishedAt: number | null = null;
  first = Infinity; // the step it is first known at
  constructor(idx: number, classId: number, steps: number) {
    this.idx = idx;
    this.classId = classId;
    this.progress = new Float64Array(steps).fill(-1);
    this.flags = new Uint8Array(steps);
  }
  has(k: number, flag: keyof typeof FLAG) {
    return k >= 0 && k < this.flags.length && (this.flags[k] & FLAG[flag]) !== 0;
  }
  any(from: number, to: number, flag: keyof typeof FLAG) {
    for (let k = Math.max(0, from); k <= Math.min(this.flags.length - 1, to); k++) if (this.flags[k] & FLAG[flag]) return true;
    return false;
  }
}

export type RaceModel = {
  t0: number;
  steps: number;
  cars: CarLine[];
  byIdx: Map<number, CarLine>;
  green: number | null;
  standing: boolean | null;
  formation: Interval | null;
  checkered: number | null;
  whiteFlag: number | null;
  joinedLate: boolean;
  raceFrom: number; // green, or the first sample when the start wasn't seen
  cautions: Interval[];
  yellows: Interval[];
  reds: Interval[];
  gaps: Interval[]; // nothing was recorded
  missing: string[];
  stepAt: (t: number) => number;
  timeOf: (k: number) => number;
  inCaution: (t: number) => boolean;
};

export function buildRaceModel(timeline: Timeline, context: RaceContext): RaceModel | null {
  let t0 = Infinity;
  let end = 0;
  for (const track of timeline.cars.values()) {
    if (track.n === 0) continue;
    t0 = Math.min(t0, track.t[0]);
    end = Math.max(end, track.t[track.n - 1]);
  }
  if (!Number.isFinite(t0) || end <= t0) return null;
  const steps = Math.floor((end - t0) / 1000 / STEP) + 1;
  const start = t0 / 1000;
  const stepAt = (t: number) => Math.min(steps - 1, Math.max(0, Math.round((t - start) / STEP)));

  // ---- The session: start, finish, flags
  const { session } = timeline;
  const missing: string[] = [];
  const states = session.filter((s) => s.state != null);
  if (states.length === 0) missing.push('sessionState');
  if (!session.some((s) => s.flags != null)) missing.push('sessionFlags');
  let green: number | null = null;
  let formation: Interval | null = null;
  let checkered: number | null = null;
  for (let i = 0; i < states.length; i++) {
    const { state, t } = states[i];
    if (state === 3 && !formation) formation = { start: t / 1000, end: t / 1000 };
    if (formation && green == null) formation.end = t / 1000;
    if (state === 4 && green == null && i > 0 && states[i - 1].state! < 4) green = t / 1000;
    if (state! >= 5 && checkered == null && i > 0) checkered = t / 1000;
  }
  const flagTimes = (bits: number, mergeS: number): Interval[] => {
    const found: Interval[] = [];
    let open: number | null = null;
    for (const s of session) {
      if (s.flags == null) continue;
      const on = (s.flags & bits) !== 0;
      if (on && open == null) open = s.t / 1000;
      if (!on && open != null) {
        const previous = found.at(-1);
        if (previous && open - previous.end < mergeS) previous.end = s.t / 1000;
        else found.push({ start: open, end: s.t / 1000 });
        open = null;
      }
    }
    if (open != null) found.push({ start: open, end: end / 1000 });
    return found.filter((f) => f.end - f.start >= 1 || f.end === end / 1000);
  };
  const cautions = flagTimes(CAUTION_BITS, 5);
  const inCaution = (t: number) => cautions.some((c) => t >= c.start && t <= c.end);
  const yellows = flagTimes(YELLOW_BITS, 5).filter((y) => !cautions.some((c) => y.start < c.end && y.end > c.start));
  const whiteFlag = flagTimes(WHITE_BIT, 5).find((w) => checkered == null || w.start <= checkered)?.start ?? null;

  // ---- Times nothing was recorded at all (the collector or iRacing was closed)
  const seen = new Uint8Array(steps);
  for (const track of timeline.cars.values()) for (let i = 0; i < track.n; i++) seen[Math.min(steps - 1, Math.floor((track.t[i] - t0) / 1000 / STEP))] = 1;
  const gaps: Interval[] = [];
  for (let k = 0, from = -1; k < steps; k++) {
    if (seen[k]) {
      if (from >= 0 && (k - from) * STEP > 6) gaps.push({ start: start + from * STEP, end: start + k * STEP });
      from = k;
    }
  }

  // ---- Every car's distance
  const classOf = new Map(context.drivers.map((d) => [d.carIdx, d.classId ?? 0]));
  // iRacing counts laps its own way round the start; how far that is from ours is the same for every car
  let lapOffset = 0;
  if (green != null) {
    const votes = new Map<number, number>();
    for (const track of timeline.cars.values()) {
      const line = new CarLine(0, 0, 0);
      const at = follow(track, line, green, 0, (green + 90) * 1000);
      if (at?.offset != null) votes.set(at.offset, (votes.get(at.offset) ?? 0) + 1);
    }
    lapOffset = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  }
  const cars: CarLine[] = [];
  let anySurface = false;
  for (const [idx, track] of [...timeline.cars].sort((a, b) => a[0] - b[0])) {
    if (track.n < 4) continue;
    const line = new CarLine(idx, classOf.get(idx) ?? 0, steps);
    follow(track, line, green, lapOffset, Infinity, t0, gaps);
    for (let i = 0; i < track.n && !anySurface; i++) anySurface = track.surface(i) !== 3 && track.surface(i) !== -1;
    if (line.first < steps) cars.push(line);
  }
  if (!anySurface) missing.push('trackSurface');
  if (timeline.player.length === 0) missing.push('player');
  else if (!timeline.player.some((p) => p.incidents != null)) missing.push('incidentCount');
  if (!context.trackLengthM) missing.push('trackLength');

  // ---- The finish: the leader's crossing brings out the checkered flag, and everyone's next one after it is theirs
  if (checkered != null && cars.length > 0) {
    const at = stepAt(checkered + 1);
    const leader = cars.reduce((a, b) => (b.progress[at] > a.progress[at] ? b : a));
    const crossed = leader.crossings.filter((c) => Math.abs(c.t - checkered!) < 3).sort((a, b) => Math.abs(a.t - checkered!) - Math.abs(b.t - checkered!))[0];
    if (crossed) checkered = crossed.t;
    for (const car of cars) {
      const own = car.crossings.find((c) => c.t >= checkered! - 0.001);
      if (!own) continue;
      car.finishedAt = own.t;
      // From then on its place is the order it finished in
      for (let k = Math.max(0, Math.ceil((own.t - start) / STEP)); k < steps; k++) car.progress[k] = own.lap + 0.9 - (own.t - checkered) * 1e-5;
    }
  }

  // A rolling start: the field is moving when the race goes green
  let standing = context.standingStart;
  if (green != null) {
    const speeds: number[] = [];
    for (const track of timeline.cars.values()) {
      let a = -1;
      let b = -1;
      for (let i = 0; i < track.n && track.t[i] <= (green + 0.6) * 1000; i++) {
        if (!track.present(i)) continue;
        if (track.t[i] <= (green - 1.5) * 1000) a = i;
        b = i;
      }
      if (a >= 0 && b > a && track.t[a] > (green - 6) * 1000) speeds.push(wrap((track.pct[b] - track.pct[a]) / 1e6) / ((track.t[b] - track.t[a]) / 1000));
    }
    speeds.sort((x, y) => x - y);
    if (speeds.length > 0) standing = speeds[speeds.length >> 1] < 0.0015;
  }

  return {
    t0: start, steps, cars, byIdx: new Map(cars.map((c) => [c.idx, c])), green, standing, formation, checkered, whiteFlag,
    joinedLate: green == null && states.length > 0, raceFrom: green ?? start, cautions, yellows, reds: flagTimes(RED_BIT, 5), gaps, missing,
    stepAt, timeOf: (k) => start + k * STEP, inCaution,
  };
}

const wrap = (d: number) => (d > 0.5 ? d - 1 : d < -0.5 ? d + 1 : d);

// Walks one car's samples, unwrapping its place on the lap into distance, and fills in its line
function follow(
  track: { n: number; t: Uint32Array; pct: Int32Array; lap: Int16Array; surface(i: number): number; pit(i: number): boolean; present(i: number): boolean },
  line: CarLine, green: number | null, lapOffset: number, untilMs: number, t0 = 0, gaps: Interval[] = []
): { offset: number | null } | null {
  const steps = line.progress.length;
  let u: number | null = null; // laps so far
  let prev = -1; // the last sample it was present in
  let mismatchFrom = -1;
  let offset: number | null = null;
  let pit: CarLine['pits'][number] | null = null;
  let stallFrom: number | null = null;
  let off: CarLine['offs'][number] | null = null;
  let gone: CarLine['gone'][number] | null = null;
  let filled = 0;
  let held = -1;
  let carry = 0;
  const greenMs = green == null ? null : green * 1000;

  for (let i = 0; i < track.n && track.t[i] <= untilMs; i++) {
    const t = track.t[i];
    const s = t / 1000;
    if (!track.present(i)) {
      if (prev >= 0 && !gone && u != null) {
        gone = { t: s, back: null, fromStall: track.surface(prev) === 1 || track.pit(prev) };
        line.gone.push(gone);
      }
      continue;
    }
    const p = track.pct[i] / 1e6;
    const before: number | null = u;
    let jumped = false;
    const dt = prev >= 0 ? t - track.t[prev] : Infinity;
    if (greenMs != null && t >= greenMs && (prev < 0 || track.t[prev] < greenMs)) {
      // The race starts here for this car: just before the line is lap 0, just past it lap 1
      u = t - greenMs < 5000 ? (p > 0.5 ? p : 1 + p) : null;
    } else if (u != null && dt <= LOST_MS && !gone) {
      const d = wrap(p - track.pct[prev] / 1e6);
      if (Math.abs(d) > FASTEST * (dt / 1000) + 0.02) jumped = true;
      else u += d;
    } else if (u != null) {
      jumped = gone != null;
      u = null;
    }
    if (jumped) {
      // Being put back a moment after the recording stopped isn't a tow
      if (!gone || !gone.fromStall) line.jumps.push({ t: s, toStall: track.surface(i) === 1 });
      u = null;
    }
    if (u == null && (greenMs == null || t >= greenMs)) {
      const lap = track.lap[i];
      if (lap >= 0) u = lap + p + lapOffset;
      else if (before != null) u = Math.floor(before) + p + (p < before % 1 - 0.5 ? 1 : 0);
      else if (greenMs == null || prev < 0) u = p;
      mismatchFrom = -1;
    }
    if (gone) {
      gone.back = s;
      gone = null;
    }
    // iRacing's own lap count, a steady whole number of laps away from ours, means a lap was missed
    if (u != null && track.lap[i] >= 0 && p > 0.05 && p < 0.95) {
      const away = Math.round(u - track.lap[i] - p);
      if (greenMs != null && t > greenMs + 30_000) offset = away;
      if (steps > 0 && away !== lapOffset) {
        if (mismatchFrom < 0) mismatchFrom = t;
        else if (t - mismatchFrom > 4000) {
          u += lapOffset - away;
          mismatchFrom = -1;
        }
      } else mismatchFrom = -1;
    }

    if (steps > 0) {
      const surface = track.surface(i);
      const onPit = track.pit(i);
      const racing = greenMs == null || t >= greenMs;
      if (onPit && !pit) {
        pit = { entry: s, exit: null, stall: 0, entrySeen: prev >= 0 && racing && !track.pit(prev) && !jumped };
        if (racing) line.pits.push(pit);
      }
      if (surface === 1 && stallFrom == null) stallFrom = s;
      if (surface !== 1 && stallFrom != null) {
        if (pit) pit.stall += s - stallFrom;
        stallFrom = null;
      }
      if (!onPit && pit) {
        pit.exit = s;
        pit = null;
      }
      if (surface === 0 && racing) {
        if (!off && line.offs.length > 0 && s - line.offs.at(-1)!.end < 5) off = line.offs.at(-1)!;
        else if (!off) line.offs.push((off = { start: s, end: s, pct: p }));
        off.end = s;
      } else if (off) {
        off.end = s;
        off = null;
      }

      if (u != null) {
        // Completed a lap between the two samples: when, by how far each is from the line
        if (before != null && !jumped && Math.floor(u) > Math.floor(before) && u - before < 0.5 && dt <= LOST_MS) {
          const lap = Math.floor(u);
          const at = (track.t[prev] + (dt * (lap - before)) / (u - before)) / 1000;
          line.crossings.push({ lap, t: at });
        }
        const k1 = Math.min(steps - 1, Math.floor((t - t0) / 1000 / STEP));
        const flags = FLAG.known | (onPit ? FLAG.pit : 0) | (surface === 0 ? FLAG.off : 0) | (surface === 1 ? FLAG.stall : 0);
        const smooth = before != null && !jumped && dt <= LOST_MS;
        for (let k = filled; k <= k1; k++) {
          const at = t0 + k * STEP * 1000;
          if (smooth && at >= track.t[prev]) {
            held = before! + ((u - before!) * (at - track.t[prev])) / dt;
            line.flags[k] = flags | carry;
          } else {
            line.flags[k] = at >= t - 250 ? flags | carry : 0;
            if (at >= t - 250) held = u;
          }
          carry = 0;
          line.progress[k] = held;
        }
        if (jumped) carry = FLAG.jump;
        if (k1 >= filled) {
          line.first = Math.min(line.first, k1);
          filled = k1 + 1;
        }
        if (jumped) line.flags[k1] |= FLAG.jump;
      }
    }
    prev = i;
  }
  if (steps > 0) {
    for (let k = filled; k < steps; k++) line.progress[k] = held;
    if (stallFrom != null && pit) pit.stall += track.t[track.n - 1] / 1000 - stallFrom;
    // Leaving the world while the recording stopped says nothing
    line.gone = line.gone.filter((g) => !gaps.some((gap) => g.t >= gap.start - 2 && g.t <= gap.end + 2));
    line.jumps = line.jumps.filter((j) => !gaps.some((gap) => j.t >= gap.start && j.t <= gap.end + 3));
  }
  return { offset };
}
