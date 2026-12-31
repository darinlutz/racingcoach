import type { LapSamples } from '../lapData.ts';
import type { Units } from '../units.ts';
import type { ViewEvent } from './edits.ts';
import { flatOutline, inputsFor, pctAt, type GraphicsInput, type Inputs } from './graphics.ts';
import { optionsFor, totalSeconds, type HighlightOptions, type Scene } from './highlights.ts';
import type { RaceMeta } from './schemas.ts';
import type { CarTrack, Timeline } from './timelineFormat.ts';
import { categoryOf, type RaceSummary } from './types.ts';

// One incident looked at closely (docs/ai-race-director.md, Incident review): where the cars were, how far apart along the
// road, the driver's own speed and pedals, what happened in which order, and what can't be known. Fixed rules, no AI.
// iRacing gives apps no car's place across the track, nobody else's pedals and never whether cars touched, so none of
// that is ever worked out here: it's listed as unavailable. Pure.

export const reviewable = (event: Pick<ViewEvent, 'type' | 'car'>) => event.car !== null && (categoryOf(event.type) === 'incident' || event.type === 'custom');

const BEFORE = 10;
const AFTER = 10;
const STEP = 0.2;
const NEAR_M = 100;
const NEAR_CARS = 6;
const CLOSEST_M = 40; // a car this near may be looked at as the other one, though the event doesn't name it
// About a car's length: nearer than this along the road, two cars overlap if they aren't in line
export const OVERLAP_M = 5;
const GAP_SECONDS = 6;

export type StepCode = 'follows' | 'leads' | 'overlap' | 'passes' | 'passed' | 'lifts' | 'brakes' | 'offTrack' | 'slows' | 'stops' | 'points';
// Seconds from the incident, and what each figure is: gap and overlap seconds and meters; brakes m/s and percent; slows m/s
export type Step = { t: number; code: StepCode; car: number; other: number | null; a: number | null; b: number | null };
export const MISSING = ['room', 'contact', 'intent', 'otherInputs', 'ownInputs', 'notInIt', 'otherSpeeds', 'coarse', 'length', 'usual', 'gaps'] as const;
export type Missing = (typeof MISSING)[number];

export type ReviewCar = {
  car: number;
  involved: boolean; // named by the event, rather than only near it
  pcts: (number | null)[];
  speeds: (number | null)[]; // m/s
  estimated: boolean; // worked out from its position rather than measured
};
export type Usual = {
  laps: number; // the driver's other laps this is against
  brakeMeters: number | null; // later (+) or earlier (-) on the brakes than usual
  speed: number | null; // m/s faster (+) or slower (-) than usual where they braked
};
export type IncidentReview = {
  at: number;
  from: number;
  to: number;
  step: number;
  subject: number; // whose incident this is: the driver when they're in it
  own: boolean; // the subject is the driver
  other: number | null;
  otherNamed: boolean; // the event names it; else it's only the car nearest
  choices: number[]; // who else can be looked at as the other car
  cars: ReviewCar[]; // the subject, the other, then the rest
  gapMeters: (number | null)[]; // + the subject is ahead of the other
  gapSeconds: (number | null)[];
  overlap: { from: number; to: number; closest: number } | null; // seconds from the incident; meters
  steps: Step[];
  inputs: Inputs | null;
  usual: Usual | null;
  missing: Missing[];
  spacing: number | null; // seconds between the recorded positions
  stretch: { from: number; to: number } | null; // of the lap; to is past 1 round the line
};

type Input = { event: ViewEvent; meta: RaceMeta; summary: Pick<RaceSummary, 'from' | 'to'>; timeline: Timeline; laps: LapSamples[]; units: Units; other?: number | null };

const wrap = (d: number) => (d > 0.5 ? d - 1 : d < -0.5 ? d + 1 : d);
const round = (n: number, digits: number) => Number(n.toFixed(digits));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
const pctNear = (track: CarTrack | undefined, t: number) => (track ? pctAt(track, t * 1000) : null);

// The cars' own speed: how far it went over the second round the moment
function speedFrom(track: CarTrack, t: number, length: number): number | null {
  const [a, b] = [pctNear(track, t - 0.5), pctNear(track, t + 0.5)];
  return a === null || b === null ? null : round(Math.max(0, wrap(b - a) * length), 1);
}
function ownSpeed(player: Timeline['player'], t: number): number | null {
  const next = player.findIndex((p) => p.t >= t * 1000);
  const [a, b] = [player[next - 1], player[next]];
  if (!a || !b || a.speed === null || b.speed === null || b.t - a.t > 1500) return null;
  return round(a.speed + ((b.speed - a.speed) * (t * 1000 - a.t)) / (b.t - a.t), 1);
}
// How long ago the car ahead was where the one behind is now
function secondsBetween(ahead: CarTrack, behind: CarTrack, t: number): number | null {
  const here = pctNear(behind, t);
  if (here === null) return null;
  for (let ago = 0; ago <= GAP_SECONDS; ago += 0.05) {
    const there = pctNear(ahead, t - ago);
    if (there === null) return null;
    if (wrap(there - here) <= 0) return round(ago, 2);
  }
  return null;
}

// The start of the braking under way at sample i, or of the last before it
function brakeStart(lap: LapSamples, i: number, seconds: number): number | null {
  for (let k = i, peak = 0; k > 0 && lap.sessionTimes[i] - lap.sessionTimes[k] < seconds; k--) {
    peak = Math.max(peak, lap.brakes[k]);
    if (peak >= 0.2 && lap.brakes[k - 1] <= 0.05) return k;
    if (lap.brakes[k] <= 0.05) peak = 0;
  }
  return null;
}
const unit = (pct: number) => ((pct % 1) + 1) % 1;

function usualFor(laps: LapSamples[], t: number, length: number): Usual | null {
  const covers = (lap: LapSamples) => lap.sessionTimes.length > 60 && lap.sessionTimes[0] <= t && lap.sessionTimes.at(-1)! >= t;
  const lap = laps.find(covers);
  if (!lap) return null;
  const at = lap.sessionTimes.findIndex((s) => s >= t);
  const start = brakeStart(lap, at, 8);
  const place = unit(lap.pcts[start ?? at]);
  const starts: number[] = [];
  const speeds: number[] = [];
  for (const other of laps) {
    if (other === lap || other.pcts.length < 60) continue;
    const i = other.pcts.findIndex((p) => Math.abs(wrap(unit(p) - place)) < 0.0015);
    if (i < 0) continue;
    if (Number.isFinite(other.speeds[i])) speeds.push(other.speeds[i]);
    if (start === null) continue;
    // Its braking nearest this one's, within 200 m
    let nearest: number | null = null;
    for (let k = 1; k < other.pcts.length; k++) {
      const away = wrap(unit(other.pcts[k]) - place) * length;
      if (Math.abs(away) > 200 || !(other.brakes[k] > 0.05 && other.brakes[k - 1] <= 0.05) || Math.max(...other.brakes.slice(k, k + 60)) < 0.2) continue;
      if (nearest === null || Math.abs(away) < Math.abs(nearest)) nearest = away;
    }
    if (nearest !== null) starts.push(nearest);
  }
  if (speeds.length < 2) return null;
  const now = lap.speeds[start ?? at];
  return { laps: speeds.length, brakeMeters: starts.length >= 2 ? round(-median(starts), 1) + 0 : null, speed: Number.isFinite(now) ? round(now - median(speeds), 1) + 0 : null };
}

export function reviewIncident({ event, meta, summary, timeline, laps, units, other: asked }: Input): IncidentReview | null {
  if (event.car === null) return null;
  const known = new Set(meta.drivers.map((d) => d.carIdx));
  const me = meta.playerCarIdx >= 0 ? meta.playerCarIdx : null;
  const named = [event.car, ...event.others].filter((c) => known.has(c));
  const own = me !== null && named.includes(me);
  const subject = own ? me : event.car;
  const at = event.t;
  const [from, to] = [round(Math.max(summary.from, at - BEFORE), 2), round(Math.min(summary.to, at + AFTER), 2)];
  const count = Math.floor((to - from) / STEP) + 1;
  const time = (k: number) => from + k * STEP;
  const length = meta.trackLengthM;
  const mine = timeline.cars.get(subject);
  if (!mine || count < 5) return null;

  // Who was near the subject as it happened, nearest first
  const near = [...timeline.cars]
    .filter(([car]) => car !== subject && known.has(car))
    .flatMap(([car, track]) => {
      const away = [-2, -1, 0, 1].flatMap((d) => {
        const [a, b] = [pctNear(track, at + d), pctNear(mine, at + d)];
        return a === null || b === null ? [] : Math.abs(wrap(a - b)) * (length ?? 5000);
      });
      return away.length ? [{ car, away: Math.min(...away) }] : [];
    })
    .filter((c) => c.away <= NEAR_M)
    .sort((a, b) => a.away - b.away)
    .slice(0, NEAR_CARS);
  const rivals = named.filter((c) => c !== subject);
  const choices = [...new Set([...rivals, ...near.map((c) => c.car)])];
  const other = asked != null && choices.includes(asked) ? asked : (rivals[0] ?? (near[0] && near[0].away <= CLOSEST_M ? near[0].car : null));
  const theirs = other === null ? undefined : timeline.cars.get(other);

  const lineOf = (car: number): ReviewCar | null => {
    const track = timeline.cars.get(car);
    if (!track) return null;
    const pcts = Array.from({ length: count }, (_, k) => pctNear(track, time(k)));
    if (pcts.every((p) => p === null)) return null;
    const measured = car === me ? pcts.map((_, k) => ownSpeed(timeline.player, time(k))) : [];
    const estimated = !measured.some((v) => v !== null);
    return {
      car, involved: named.includes(car), pcts: pcts.map((p) => (p === null ? null : round(p, 6))), estimated,
      speeds: estimated ? pcts.map((_, k) => (length ? speedFrom(track, time(k), length) : null)) : measured,
    };
  };
  const cars = [subject, ...(other === null ? [] : [other]), ...choices.filter((c) => c !== other)].map(lineOf).filter((c): c is ReviewCar => c !== null);
  const line = cars.find((c) => c.car === subject);
  if (!line) return null;
  const facing = other === null ? undefined : cars.find((c) => c.car === other);

  const share = line.pcts.map((p, k) => (p === null || facing?.pcts[k] == null ? null : wrap(p - facing.pcts[k])));
  const gapMeters = share.map((d) => (d === null || !length ? null : round(d * length, 1)));
  const gapSeconds = share.map((d, k) => (d === null || !theirs ? null : d >= 0 ? secondsBetween(mine, theirs, time(k)) : secondsBetween(theirs, mine, time(k))));

  // Up to the incident and just after: once it has gone wrong, being beside a car says nothing about how
  let overlap: IncidentReview['overlap'] = null;
  gapMeters.forEach((m, k) => {
    const t = round(time(k) - at, 1);
    if (m === null || Math.abs(m) > OVERLAP_M || t > 0.5) return;
    if (overlap && t - overlap.to > 1) overlap = null; // an earlier one is another story
    overlap = overlap ? { ...overlap, to: t, closest: Math.min(overlap.closest, Math.abs(m)) } : { from: t, to: t, closest: Math.abs(m) };
  });

  const inputs = own ? inputsFor({ id: '', type: event.type, start: from, end: to, car: me }, mine, laps, units) : null;
  const usual = own && length ? usualFor(laps, at, length) : null;

  const steps: Step[] = [];
  const add = (t: number, code: StepCode, car: number, a: number | null = null, b: number | null = null, with_: number | null = null) => steps.push({ t: round(t - at, 1), code, car, other: with_, a, b });
  if (facing) {
    const first = share.findIndex((d, k) => d !== null && time(k) >= at - 6);
    if (first >= 0 && time(first) < at - 1) add(time(first), share[first]! >= 0 ? 'leads' : 'follows', subject, gapSeconds[first], gapMeters[first] === null ? null : Math.abs(gapMeters[first]!), other);
    const beside = overlap as IncidentReview['overlap'];
    if (beside) add(at + beside.from, 'overlap', subject, round(beside.to - beside.from, 1), beside.closest, other);
    // Order changes that last a second
    for (let k = 1; k < count; k++) {
      const [a, b] = [share[k - 1], share[k]];
      if (a === null || b === null || Math.sign(a) === Math.sign(b) || Math.abs(a - b) > 0.02) continue;
      if (Array.from({ length: 5 }, (_, n) => share[k + n]).every((d) => d != null && Math.sign(d) === Math.sign(b))) add(time(k), b > 0 ? 'passes' : 'passed', subject, null, null, other);
    }
  }
  if (inputs) {
    const now = Math.min(inputs.rows.length - 1, Math.round((at - from) / inputs.step));
    const braking = (k: number) => (inputs.rows[k]?.[4] ?? 0) > 5;
    let k = now;
    while (k > 0 && now - k < 60 && !braking(k)) k--;
    if (braking(k)) {
      while (k > 0 && braking(k - 1)) k--;
      let peak = 0;
      for (let n = k; n < inputs.rows.length && braking(n); n++) peak = Math.max(peak, inputs.rows[n]![4]);
      const t = from + k * inputs.step;
      if (peak >= 15) add(t, 'brakes', subject, ownSpeed(timeline.player, t) ?? null, peak);
    }
    for (let n = now; n > 0 && now - n < 60; n--) {
      const [a, b] = [inputs.rows[n - 1]?.[3], inputs.rows[n]?.[3]];
      if (a === undefined || b === undefined || !(a >= 60 && b < 60)) continue;
      add(from + n * inputs.step, 'lifts', subject);
      break;
    }
  }
  for (const car of cars.filter((c) => c.involved || c.car === other)) {
    const track = timeline.cars.get(car.car)!;
    for (let i = 1; i < track.n; i++) {
      const t = track.t[i] / 1000;
      if (t < Math.max(from, at - 6) || t > to || track.surface(i) !== 0 || track.surface(i - 1) === 0) continue;
      add(t, 'offTrack', car.car);
      break;
    }
    const around = car.speeds.map((v, n) => ({ v, t: time(n) })).filter((s): s is { v: number; t: number } => s.v !== null && s.t >= at - 3 && s.t <= at + 6);
    const lowest = around.reduce<(typeof around)[number] | null>((a, b) => (a && a.v <= b.v ? a : b), null);
    const before = lowest && Math.max(0, ...around.filter((s) => s.t <= lowest.t).map((s) => s.v));
    const stop = around.find((s) => s.v < 2 && s.t >= at - 1);
    if (stop && before && before > 10) add(stop.t, 'stops', car.car);
    else if (lowest && before && before - lowest.v > 12 && lowest.v < before * 0.6) add(lowest.t, 'slows', car.car, before, lowest.v);
  }
  if (event.incidentPoints !== null && own) add(at, 'points', subject, event.incidentPoints);
  steps.sort((a, b) => a.t - b.t);

  const apart: number[] = [];
  for (let i = 1; i < mine.n; i++) if (mine.t[i] >= from * 1000 && mine.t[i] <= to * 1000) apart.push((mine.t[i] - mine.t[i - 1]) / 1000);
  const spacing = apart.length ? round(median(apart), 2) : null;
  const holes = [line, facing].some((c) => c && c.pcts.some((p, k) => p === null && Math.abs(time(k) - at) < 4));
  const missing: Missing[] = [
    'room', 'contact', 'intent',
    ...(other !== null || !own ? (['otherInputs'] as const) : []), ...(!own ? (['notInIt'] as const) : inputs ? [] : (['ownInputs'] as const)),
    ...(cars.some((c) => c.estimated && c.speeds.some((v) => v !== null)) ? (['otherSpeeds'] as const) : []), ...(spacing !== null && spacing > 0.3 ? (['coarse'] as const) : []),
    ...(length ? [] : (['length'] as const)), ...(own && inputs && !usual ? (['usual'] as const) : []), ...(holes ? (['gaps'] as const) : []),
  ];

  // What the map shows: the road the two covered, and a little either side
  const covered = [line, facing].flatMap((c) => c?.pcts.filter((p, k): p is number => p !== null && time(k) >= at - 6 && time(k) <= at + 6) ?? []);
  const middle = pctNear(mine, at) ?? covered[0];
  let stretch: IncidentReview['stretch'] = null;
  if (middle !== undefined && covered.length > 0) {
    const away = covered.map((p) => wrap(p - middle)).filter((d) => Math.abs(d) < 0.25);
    const [low, high] = [Math.min(0, ...away) - 0.01, Math.max(0, ...away) + 0.01];
    const start = unit(middle + low);
    stretch = { from: round(start, 4), to: round(start + Math.min(1, high - low), 4) };
  }
  return { at, from, to, step: STEP, subject, own, other: facing ? other : null, otherNamed: other !== null && rivals.includes(other), choices, cars, gapMeters, gapSeconds, overlap, steps, inputs, usual, missing, spacing, stretch };
}

// ------------------------------------------------------------------------------------------------ the video

export const VIEWPOINTS = ['trackside', 'own', 'other', 'chase', 'overhead', 'slowMotion'] as const;
export type Viewpoint = (typeof VIEWPOINTS)[number];

// The same seconds from each viewpoint, one after another. A scene's ID is its viewpoint, which the graphics go by
export function reviewScenes(event: ViewEvent, review: Pick<IncidentReview, 'at' | 'from' | 'to' | 'subject' | 'other'>, viewpoints: readonly Viewpoint[]): Scene[] {
  const scene = (id: Viewpoint, before: number, after: number, camera: Scene['camera'], car: number, speed = 1): Scene => ({
    id, events: [event.id], type: event.type, start: round(Math.max(review.from, review.at - before), 1), end: round(Math.min(review.to, review.at + after), 1), car, camera, speed, replay: false,
  });
  const all: Record<Viewpoint, Scene | null> = {
    trackside: scene('trackside', 8, 6, 'tv', review.subject),
    own: scene('own', 6, 4, 'onboard', review.subject),
    other: review.other === null ? null : scene('other', 6, 4, 'onboard', review.other),
    chase: scene('chase', 6, 4, 'chase', review.subject),
    overhead: scene('overhead', 6, 4, 'overhead', review.subject),
    slowMotion: scene('slowMotion', 3, 2, 'tv', review.subject, 0.5),
  };
  return VIEWPOINTS.filter((v) => viewpoints.includes(v)).map((v) => all[v]).filter((s): s is Scene => s !== null && s.end - s.start >= 1).map((s, i) => ({ ...s, replay: i > 0 }));
}
export const reviewOptions = (scenes: Scene[]): HighlightOptions => ({ ...optionsFor('incidents'), preset: 'incidentReview', targetSeconds: Math.round(Math.min(1800, Math.max(20, totalSeconds(scenes)))) });

// What the collector draws over a review's scenes, beside what every video has (RaceGraphics)
export type ReviewGraphics = {
  title: string; note: string; at: number; from: number; step: number;
  angles: { id: string; text: string }[];
  cars: { car: number; estimated: boolean; speeds: (number | null)[] }[];
  gaps: (string | null)[];
  map: { points: [number, number][]; from: number; to: number } | null; // evenly from `from` to `to` of the lap
};
const ZOOM_POINTS = 80;

// The outline's part between two shares of the lap, made to fill 0-1 of its longer side
export function stretchOf(outline: GraphicsInput['outline'], stretch: NonNullable<IncidentReview['stretch']>): [number, number][] | null {
  const whole = outline && flatOutline(outline, 1000);
  if (!whole) return null;
  const points = Array.from({ length: ZOOM_POINTS + 1 }, (_, i) => {
    const place = unit(stretch.from + ((stretch.to - stretch.from) * i) / ZOOM_POINTS) * whole.length;
    const [a, b] = [whole[Math.floor(place) % whole.length], whole[(Math.floor(place) + 1) % whole.length]];
    return [a[0] + (b[0] - a[0]) * (place % 1), a[1] + (b[1] - a[1]) * (place % 1)];
  });
  const [left, top] = [Math.min(...points.map((p) => p[0])), Math.min(...points.map((p) => p[1]))];
  const size = Math.max(...points.map((p) => Math.max(p[0] - left, p[1] - top)));
  return size > 0 ? points.map((p): [number, number] => [round((p[0] - left) / size, 4), round((p[1] - top) / size, 4)]) : null;
}

export function reviewGraphics(
  review: IncidentReview, outline: GraphicsInput['outline'], scenes: Scene[],
  text: { title: string; note: string; seconds: string; locale: string; units: Units; angle: (scene: Scene) => string }
): ReviewGraphics {
  const number = new Intl.NumberFormat(text.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });
  const points = review.stretch && stretchOf(outline, review.stretch);
  return {
    title: text.title, note: text.note, at: review.at, from: review.from, step: review.step,
    angles: scenes.map((s) => ({ id: s.id, text: text.angle(s) })),
    cars: review.cars.slice(0, review.other === null ? 1 : 2).map((c) => ({ car: c.car, estimated: c.estimated, speeds: c.speeds.map((v) => (v === null ? null : Math.round(v * (text.units === 'metric' ? 3.6 : 2.23694)))) })),
    gaps: review.gapSeconds.map((s) => (s === null ? null : text.seconds.replace('{n}', number.format(s)))),
    map: points && { points, from: review.stretch!.from, to: review.stretch!.to },
  };
}
