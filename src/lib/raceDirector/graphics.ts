import { sessionCarColors, ME_COLOR } from '../driverColors.ts';
import type { LapSamples } from '../lapData.ts';
import type { Units } from '../units.ts';
import { baseName } from '../broadcastValidation.ts';
import type { ViewEvent } from './edits.ts';
import type { ReviewGraphics } from './incidentReview.ts';
import { lapTime } from './commentary.ts';
import type { CarLine, RaceModel } from './raceModel.ts';
import type { RaceMeta } from './schemas.ts';
import type { CarTrack, Timeline } from './timelineFormat.ts';
import { categoryOf, type EventType, type RaceContext, type RaceSummary } from './types.ts';

// What a highlight video's graphics show (docs/ai-race-director.md, Graphics): the running order, the gaps, the map and
// the moments of each filmed scene, worked out from the race's timeline, and the driver's own pedals from their recorded
// laps. The collector draws them (GraphicsDirector.cs, whose RaceGraphics must match). What wasn't recorded is left out,
// and nobody else's pedals are ever given, nor their speed but in an incident's review, as an estimate. Pure.

export type GraphicsWords = {
  lap: string; lapOf: string; lapsDown: string; pit: string; checkered: string; replay: string; slowMotion: string; grid: string; classification: string; provisional: string;
  summary: string; started: string; finished: string; placesGained: string; overtakes: string; fastestLap: string; incidents: string; laps: string; cars: string; gap: string; gear: string; throttle: string; brake: string; steering: string;
  madeWith: string; seconds: string; review: string; reviewNote: string;
};
// A scene as it was filmed, which the storyboard may since have moved on from
export type FilmedScene = { id: string; type: string; start: number; end: number; car: number | null };

type Text = { words: GraphicsWords; names: (type: EventType) => string; locale: string; units: Units };
export type GraphicsInput = {
  meta: RaceMeta; summary: RaceSummary; events: ViewEvent[]; areas: RaceContext['areas']; timeline: Timeline; model: RaceModel;
  outline: { kind: 'latlon' | 'meters'; points: [number, number][] } | null; scenes: FilmedScene[]; laps: LapSamples[];
};

export type OrderRow = { t: number; head: string; left: string | null; cars: number[]; gaps: string[] };
export type Moment = { kind: string; title: string; at: number; until: number; car: number | null; other: number | null; from: number | null; to: number | null; note: string | null; gaps: { t: number; gap: string }[] };
// speed, gear, rpm, throttle and brake (0-100), steering (degrees, + right); null where the lap doesn't cover it
export type Inputs = { from: number; step: number; rows: (number[] | null)[] };
// orderName: the class the order is of, in a race of several
export type SceneGraphics = { id: string; orderName: string | null; order: OrderRow[]; places: { from: number; step: number; cars: { car: number; pcts: number[] }[] }; moments: Moment[]; inputs: Inputs | null };
export type RaceGraphics = {
  words: GraphicsWords; speedUnit: string;
  title: { track: string; config: string | null; startedAt: string; car: string | null; className: string | null; driver: string | null; carNumber: string | null; field: string };
  driver: number | null;
  cars: { car: number; name: string; short: string; number: string | null; model: string | null; color: string; classColor: string | null }[];
  grid: number[]; // from pole
  results: { car: number; place: number; gap: string; best: string | null }[];
  resultsFinal: boolean;
  summary: { label: string; value: string }[];
  map: { points: [number, number][]; corners: { name: string; start: number; end: number }[] } | null;
  scenes: SceneGraphics[];
  review: ReviewGraphics | null; // for an incident's review
};

const MAP_POINTS = 250;
const PLACE_STEP = 0.2;
const INPUT_STEP = 0.1;
const LOST_MS = 1500;

const SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
export function shortName(name: string): string {
  const parts = baseName(name).split(/\s+/);
  while (parts.length > 1 && SUFFIX.test(parts.at(-1)!)) parts.pop();
  return parts.at(-1)!.toUpperCase();
}

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (whole, key) => (key in values ? String(values[key]) : whole));
const round = (n: number, digits: number) => Number(n.toFixed(digits));

// Where a car was at a moment (0-1 of the lap), only between two samples close together: a gap isn't guessed at
export function pctAt(track: CarTrack, ms: number): number | null {
  let [low, high] = [0, track.n - 1];
  if (high < 1 || ms < track.t[0] || ms > track.t[high]) return null;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (track.t[middle] <= ms) low = middle;
    else high = middle;
  }
  if (!track.present(low) || !track.present(high) || track.t[high] - track.t[low] > LOST_MS) return null;
  let d = (track.pct[high] - track.pct[low]) / 1e6;
  if (d < -0.5) d += 1;
  else if (d > 0.5) d -= 1;
  if (Math.abs(d) > 0.1) return null; // towed
  return (track.pct[low] / 1e6 + (d * (ms - track.t[low])) / (track.t[high] - track.t[low]) + 1) % 1;
}

// iRacing's numbers of the laps a car was on in these scenes, with one either side as the count turns over a moment late
export function lapNumbers(track: CarTrack | undefined, scenes: FilmedScene[]): number[] {
  const found = new Set<number>();
  for (let i = 0; track && i < track.n; i++) {
    if (track.lap[i] < 0 || found.has(track.lap[i]) || !scenes.some((s) => track.t[i] >= s.start * 1000 && track.t[i] <= s.end * 1000)) continue;
    found.add(track.lap[i]);
  }
  return [...new Set([...found].flatMap((lap) => [lap - 1, lap, lap + 1]))];
}

// How long ago the car ahead was where the car behind is now, or the laps between them; null when that isn't known
export function gapAt(model: RaceModel, ahead: CarLine, behind: CarLine, t: number): { seconds: number } | { laps: number } | null {
  if (t < model.raceFrom) return null;
  if (ahead.finishedAt !== null && behind.finishedAt !== null && ahead.finishedAt <= t && behind.finishedAt <= t) {
    const lap = (car: CarLine) => car.crossings.find((c) => c.t >= car.finishedAt! - 0.001)?.lap ?? 0;
    const laps = lap(ahead) - lap(behind);
    return laps > 0 ? { laps } : { seconds: Math.max(0, behind.finishedAt - ahead.finishedAt) };
  }
  const now = model.stepAt(t);
  const p = behind.progress[now];
  if (p < 0 || ahead.progress[now] < p || !behind.has(now, 'known')) return null;
  const laps = Math.floor(ahead.finishedAt !== null && ahead.finishedAt <= t ? ahead.progress[now] - 0.9 - p : ahead.progress[now] - p);
  if (laps >= 1) return { laps };
  for (let k = now; k >= ahead.first; k--) {
    if (ahead.progress[k] > p) continue;
    if (k === now) return { seconds: 0 };
    const step = ahead.progress[k + 1] - ahead.progress[k];
    const at = model.timeOf(k) + (step > 0 ? (p - ahead.progress[k]) / step : 0) * (model.timeOf(1) - model.timeOf(0));
    return { seconds: Math.max(0, t - at) };
  }
  return null;
}

// How many laps the race has: what iRacing scheduled; for a timed race the laps its winner did, once it was seen to its
// checkered flag, else its time over the fastest qualifying lap (or the race's own, when qualifying wasn't recorded)
export function raceLaps(meta: Pick<RaceMeta, 'scheduledLaps' | 'scheduledSeconds' | 'fastestQualifyingSeconds' | 'results'>, finished: boolean): number | null {
  if (meta.scheduledLaps && meta.scheduledLaps < 5000) return meta.scheduledLaps;
  const done = Math.max(0, ...meta.results.map((r) => r.lapsComplete ?? 0));
  if (finished && done > 0) return done;
  const laps = meta.results.map((r) => r.bestLapSeconds ?? 0).filter((s) => s > 0);
  const fastest = meta.fastestQualifyingSeconds || (laps.length ? Math.min(...laps) : 0);
  return meta.scheduledSeconds && fastest > 0 ? Math.max(1, Math.round(meta.scheduledSeconds / fastest)) : null;
}

export function flatOutline(outline: NonNullable<GraphicsInput['outline']>, count = MAP_POINTS): [number, number][] | null {
  const { points } = outline;
  if (points.length < 20 || !points.every((p) => p.every(Number.isFinite))) return null;
  const stretch = Math.cos((points.reduce((n, p) => n + p[0], 0) / points.length) * (Math.PI / 180));
  const flat = points.map(([a, b]): [number, number] => (outline.kind === 'latlon' ? [b * stretch, -a] : [a, -b]));
  const [xs, ys] = [flat.map((p) => p[0]), flat.map((p) => p[1])];
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const size = Math.max(Math.max(...xs) - left, Math.max(...ys) - top);
  if (!(size > 0)) return null;
  return Array.from({ length: count }, (_, i) => {
    const at = (i / count) * flat.length;
    const [a, b] = [flat[Math.floor(at)], flat[(Math.floor(at) + 1) % flat.length]];
    const part = at % 1;
    return [round((a[0] + (b[0] - a[0]) * part - left) / size, 4), round((a[1] + (b[1] - a[1]) * part - top) / size, 4)];
  });
}

// The driver's own inputs over a scene, from the laps that cover it. A lap whose place on the track doesn't agree with
// the timeline's at the same moment isn't the same moment, so it isn't used
export function inputsFor(scene: FilmedScene, own: CarTrack | undefined, laps: LapSamples[], units: Units): Inputs | null {
  if (!own) return null;
  const count = Math.floor((scene.end - scene.start) / INPUT_STEP) + 1;
  const rows: (number[] | null)[] = new Array(count).fill(null);
  for (const lap of laps) {
    const times = lap.sessionTimes;
    const last = times.length - 1;
    if (last < 60 || !(times[0] < scene.end) || !(times[last] > scene.start)) continue;
    const found: [number, number][] = [];
    const off: number[] = [];
    for (let k = 0, i = 0; k < count; k++) {
      const t = scene.start + k * INPUT_STEP;
      while (i < last && times[i + 1] <= t) i++;
      if (Math.abs(times[i] - t) > 0.06) continue;
      found.push([k, i]);
      const there = pctAt(own, t * 1000);
      if (there === null) continue;
      const d = Math.abs((((lap.pcts[i] % 1) + 1) % 1) - there);
      off.push(Math.min(d, 1 - d));
    }
    off.sort((a, b) => a - b);
    if (off.length < 5 || off[off.length >> 1] > 0.004) continue;
    for (const [k, i] of found) {
      const row = [
        Math.round(lap.speeds[i] * (units === 'metric' ? 3.6 : 2.23694)), lap.gears[i], Math.round(lap.rpms[i]), Math.round(lap.throttles[i] * 100), Math.round(lap.brakes[i] * 100),
        Math.round((-lap.steerings[i] * 180) / Math.PI) + 0,
      ];
      if (row.every(Number.isFinite)) rows[k] = row;
    }
  }
  return rows.some(Boolean) ? { from: scene.start, step: INPUT_STEP, rows } : null;
}

const KINDS: Partial<Record<EventType, string>> = {
  raceStart: 'start', restart: 'start', whiteFlag: 'flag', checkeredFlag: 'flag', finish: 'finish', closeFinish: 'finish', firstLap: 'places', finalLap: 'places', leadChange: 'overtake', multipleOvertakes: 'places',
  overtake: 'overtake', battle: 'battle', pitStop: 'pit', possibleStrategyGain: 'places', driverChange: 'pit', fastestLap: 'lap', personalBest: 'lap', yellowFlag: 'caution', fullCourseCaution: 'caution', redFlag: 'caution',
};
const kindOf = (type: EventType) => KINDS[type] ?? (categoryOf(type) === 'incident' ? 'incident' : null);

export function raceGraphics({ meta, summary, events, areas, timeline, model, outline, scenes, laps }: GraphicsInput, { words, names, locale, units }: Text): RaceGraphics {
  const drivers = new Map(meta.drivers.map((d) => [d.carIdx, d]));
  const about = meta.playerCarIdx >= 0 && drivers.has(meta.playerCarIdx) ? meta.playerCarIdx : null;
  const colors = sessionCarColors([...drivers.keys()], new Map(about === null ? [] : [[about, ME_COLOR]]));
  const multiclass = new Set(meta.drivers.map((d) => d.classId)).size > 1;
  const number = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });
  const gapText = (gap: ReturnType<typeof gapAt>) => (gap === null ? '' : 'laps' in gap ? fill(words.lapsDown, { n: gap.laps }) : `+${number.format(gap.seconds)}`);
  // One class at a time in a race of several, as its cars race only each other: the scene's car's, else the driver's
  const classFor = (car: number | null) => drivers.get(car ?? about ?? -1)?.classId ?? drivers.get(about ?? -1)?.classId ?? meta.drivers[0]?.classId ?? null;
  const inClass = (car: number, of: number | null) => !multiclass || drivers.get(car)?.classId === of;
  const byGrid = meta.grid.filter((g) => drivers.has(g.carIdx) && (g.classPosition ?? g.position) !== null).sort((a, b) => (a.position ?? a.classPosition)! - (b.position ?? b.classPosition)!).map((g) => g.carIdx);

  const orderAt = (t: number, of: number | null): number[] => {
    const known = model.cars.filter((c) => drivers.has(c.idx) && inClass(c.idx, of));
    const grid = byGrid.filter((car) => inClass(car, of));
    if (model.green !== null && t < model.green && grid.length > 0) return grid;
    const k = model.stepAt(t);
    return known.filter((c) => c.progress[k] >= 0).sort((a, b) => b.progress[k] - a.progress[k]).map((c) => c.idx);
  };
  const total = meta.scheduledLaps && meta.scheduledLaps < 5000 ? meta.scheduledLaps : null;
  const raceTotal = raceLaps(meta, model.checkered !== null);
  const headAt = (t: number) => {
    if (model.green !== null && t < model.green && byGrid.length > 0) return words.grid;
    if (model.checkered !== null && t >= model.checkered) return words.checkered;
    const k = model.stepAt(t);
    const lap = Math.max(1, Math.floor(Math.max(0, ...model.cars.map((c) => c.progress[k]))));
    return raceTotal ? fill(words.lapOf, total ? { lap: Math.min(lap, total), total } : { lap, total: Math.max(lap, raceTotal) }) : fill(words.lap, { lap });
  };
  const leftAt = (t: number) => {
    if (total || (model.checkered !== null && t >= model.checkered)) return null;
    const at = timeline.session.findLast((s) => s.t <= t * 1000);
    if (!at || at.timeRemain === null || t * 1000 - at.t > 90_000) return null;
    const left = Math.max(0, Math.round(at.timeRemain - (t - at.t / 1000)));
    return left > 0 && left < 100 * 3600 ? `${left >= 3600 ? `${Math.floor(left / 3600)}:` : ''}${String(Math.floor((left % 3600) / 60)).padStart(left >= 3600 ? 2 : 1, '0')}:${String(left % 60).padStart(2, '0')}` : null;
  };

  const momentsOf = (scene: FilmedScene): Moment[] =>
    events
      .filter((e) => !e.gone && e.edits.verdict !== 'wrong' && kindOf(e.type) !== null)
      .filter((e) => (e.type === 'battle' ? Math.min(e.end, scene.end) - Math.max(e.start, scene.start) >= 3 : e.t >= scene.start && e.t < scene.end - 0.5))
      .filter((e) => scene.car === null || e.car === null || e.car === scene.car || e.others.includes(scene.car))
      .sort((a, b) => a.t - b.t)
      .slice(0, 20)
      .map((e) => {
        const kind = kindOf(e.type)!;
        // The scene's own car, when others were in it too
        const rival = (scene.car !== null && e.others.includes(scene.car) ? scene.car : e.others.find((c) => drivers.has(c))) ?? null;
        const [from, until] = e.type === 'battle' ? [Math.max(e.start, scene.start), Math.min(e.end, scene.end)] : [e.t, Math.min(e.t + 6, scene.end)];
        const [one, two] = [model.byIdx.get(e.car ?? -1), model.byIdx.get(rival ?? -1)];
        const gaps: Moment['gaps'] = [];
        if (e.type === 'battle' && one && two)
          for (let t = from; t < until; t++) {
            const k = model.stepAt(t);
            const [ahead, behind] = one.progress[k] >= two.progress[k] ? [one, two] : [two, one];
            const gap = gapAt(model, ahead, behind, t);
            if (gap && 'seconds' in gap && gap.seconds < 10) gaps.push({ t: round(t, 2), gap: fill(words.seconds, { n: number.format(gap.seconds) }) });
          }
        const places = ['overtake', 'places', 'finish'].includes(kind);
        const road = typeof e.data.pitRoadSeconds === 'number' ? fill(words.seconds, { n: number.format(e.data.pitRoadSeconds) }) : null;
        return {
          kind, title: names(e.type), at: round(from, 2), until: round(until, 2), car: e.car !== null && drivers.has(e.car) ? e.car : null, other: ['overtake', 'battle', 'incident', 'finish'].includes(kind) ? rival : null,
          from: places ? (e.before?.inClass ?? null) : null, to: places ? (e.after?.inClass ?? null) : null,
          note: typeof e.data.lapMs === 'number' ? lapTime(e.data.lapMs / 1000) : kind === 'pit' ? road : null, gaps,
        };
      });

  const own = about === null ? undefined : timeline.cars.get(about);
  const sceneOf = (scene: FilmedScene): SceneGraphics => {
    const of = classFor(scene.car);
    const order: OrderRow[] = [];
    for (let t = scene.start; t < scene.end; t++) {
      const cars = orderAt(t, of);
      const leader = model.byIdx.get(cars[0]);
      const k = model.stepAt(t);
      const row = {
        t: round(t, 2), head: headAt(t), left: leftAt(t), cars,
        gaps: cars.map((car, i) => (t >= model.raceFrom && model.byIdx.get(car)?.has(k, 'pit') ? words.pit : i === 0 || !leader ? '' : gapText(gapAt(model, leader, model.byIdx.get(car)!, t)))),
      };
      const before = order.at(-1);
      if (!before || JSON.stringify({ ...before, t: 0 }) !== JSON.stringify({ ...row, t: 0 })) order.push(row);
    }
    const count = Math.floor((scene.end - scene.start) / PLACE_STEP) + 1;
    const cars = [...timeline.cars]
      .filter(([car]) => drivers.has(car))
      .map(([car, track]) => ({ car, pcts: Array.from({ length: count }, (_, k) => round(pctAt(track, (scene.start + k * PLACE_STEP) * 1000) ?? -1, 4)) }))
      .filter((c) => c.pcts.some((p) => p >= 0));
    return { id: scene.id, orderName: multiclass ? (meta.drivers.find((d) => d.classId === of)?.className ?? null) : null, order, places: { from: scene.start, step: PLACE_STEP, cars }, moments: momentsOf(scene), inputs: scene.car !== null && scene.car === about ? inputsFor(scene, own, laps, units) : null };
  };

  const ownClass = classFor(about);
  const ranked = meta.results.filter((r) => drivers.has(r.carIdx) && inClass(r.carIdx, ownClass) && (r.classPosition ?? r.position) !== null).map((r) => ({ ...r, place: (multiclass ? (r.classPosition ?? r.position) : (r.position ?? r.classPosition))! })).sort((a, b) => a.place - b.place);
  const winner = ranked[0];
  const mine = ranked.find((r) => r.carIdx === about);
  const best = (seconds: number | null | undefined) => (seconds && seconds > 0 ? lapTime(seconds) : null);
  const behindWinner = (r: (typeof ranked)[number]) => {
    if (r === winner) return '';
    const laps = (winner.lapsComplete ?? 0) - (r.lapsComplete ?? 0);
    if (laps > 0) return fill(words.lapsDown, { n: laps });
    const gap = (r.gapSeconds ?? 0) - (winner.gapSeconds ?? 0);
    return gap > 0 ? `+${number.format(gap)}` : '';
  };
  const place = (p: { overall: number | null; inClass: number | null } | null) => (multiclass ? (p?.inClass ?? p?.overall) : (p?.overall ?? p?.inClass)) ?? null;
  const [started, finished] = [place(summary.gridPosition), mine?.place ?? place(summary.finishPosition)];
  const rows: [string, string | number | null][] = about === null ? [] : [
    [words.started, started && `P${started}`], [words.finished, finished && `P${finished}`], [words.placesGained, started && finished && started > finished ? `+${started - finished}` : null],
    [words.overtakes, summary.overtakes || null], [words.fastestLap, best(mine?.bestLapSeconds)], [words.incidents, summary.incidentPoints === null ? null : `${summary.incidentPoints}x`],
  ];
  const me = about === null ? null : drivers.get(about)!;
  const points = outline && flatOutline(outline);
  return {
    words, speedUnit: units === 'metric' ? 'km/h' : 'mph',
    title: {
      track: meta.track, config: meta.trackConfig, startedAt: meta.startedAt, car: me?.car ?? meta.car, className: multiclass ? (me?.className ?? meta.carClass) : null, driver: me ? baseName(me.name) : null, carNumber: me?.carNumber ?? null,
      field: [total ? fill(words.laps, { n: total }) : null, summary.cars > 1 ? fill(words.cars, { n: summary.cars }) : null].filter(Boolean).join(' · '),
    },
    driver: about,
    cars: meta.drivers.map((d) => ({ car: d.carIdx, name: baseName(d.name) || d.name, short: shortName(d.name), number: d.carNumber, model: d.car, color: colors.get(d.carIdx)!, classColor: multiclass ? d.classColor : null })),
    grid: byGrid.filter((car) => inClass(car, ownClass)),
    results: ranked.map((r) => ({ car: r.carIdx, place: r.place, gap: behindWinner(r), best: best(r.bestLapSeconds) })),
    resultsFinal: meta.resultsOfficial,
    summary: rows.filter((r): r is [string, string | number] => r[1] !== null && r[1] !== 0).map(([label, value]) => ({ label, value: String(value) })),
    map: points && { points, corners: areas.map((a) => ({ name: a.name, start: a.start, end: a.end })) },
    scenes: scenes.map(sceneOf),
    review: null,
  };
}
