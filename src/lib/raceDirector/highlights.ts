import type { ViewEvent } from './edits.ts';
import { BATTLE_CLIP, CLIP_WINDOWS, clipFor, INCIDENT_WINDOW } from './importance.ts';
import { CAMERA_KINDS, categoryOf, type CameraKind, type EventType, type RaceDriverInfo, type RaceSummary } from './types.ts';

// Which moments of a race make its highlight video, and the storyboard of them: fixed rules over the race's events and
// the driver's own choices, no AI (docs/ai-race-director.md). Pure: the page shows it and the server checks it.

export const PRESETS = ['myRace', 'fullRace', 'overtakes', 'incidents', 'condensed', 'social', 'coaching', 'bestBattle', 'custom'] as const;
// The kinds the page offers to plan, and an incident's review, which incidentReview.ts plans
export type Preset = (typeof PRESETS)[number] | 'incidentReview';

export const INCLUDES = ['start', 'finish', 'overtakes', 'battles', 'incidents', 'pit', 'laps', 'cautions'] as const;
export type Include = (typeof INCLUDES)[number];

export type ClipLengths = {
  overtakeBefore: number; overtakeAfter: number; incidentBefore: number; incidentAfter: number; battleMin: number; battleMax: number;
  startBefore: number; startAfter: number; finishBefore: number; finishAfter: number;
};
export const DEFAULT_LENGTHS: ClipLengths = {
  overtakeBefore: CLIP_WINDOWS.overtake!.before, overtakeAfter: CLIP_WINDOWS.overtake!.after, incidentBefore: INCIDENT_WINDOW.before, incidentAfter: INCIDENT_WINDOW.after,
  battleMin: BATTLE_CLIP.min, battleMax: BATTLE_CLIP.max, startBefore: CLIP_WINDOWS.raceStart!.before, startAfter: CLIP_WINDOWS.raceStart!.after,
  finishBefore: CLIP_WINDOWS.finish!.before, finishAfter: CLIP_WINDOWS.finish!.after,
};
export const LENGTH_LIMITS = { min: 0, max: 60 } as const;

export type HighlightOptions = {
  preset: Preset;
  targetSeconds: number;
  scope: 'mine' | 'field';
  driver: number | null; // whose race it is; null: the driver's own
  classId: number | null; // only this class; null: all
  include: Include[];
  slowMotion: boolean;
  alternateAngles: boolean;
  minConfidence: number; // 0-1
  lengths: ClipLengths;
};
export const TARGET_SECONDS = { min: 20, max: 1800 } as const;

const everything: Include[] = ['start', 'finish', 'overtakes', 'battles', 'incidents', 'pit', 'laps', 'cautions'];
const RULES: Record<(typeof PRESETS)[number], Omit<HighlightOptions, 'preset' | 'driver' | 'classId' | 'lengths'>> = {
  myRace: { targetSeconds: 210, scope: 'mine', include: ['start', 'finish', 'overtakes', 'battles', 'incidents', 'pit', 'laps'], slowMotion: true, alternateAngles: true, minConfidence: 0.45 },
  fullRace: { targetSeconds: 450, scope: 'field', include: everything, slowMotion: true, alternateAngles: true, minConfidence: 0.5 },
  overtakes: { targetSeconds: 180, scope: 'mine', include: ['overtakes'], slowMotion: true, alternateAngles: true, minConfidence: 0.5 },
  incidents: { targetSeconds: 240, scope: 'field', include: ['incidents', 'cautions'], slowMotion: true, alternateAngles: true, minConfidence: 0.45 },
  condensed: { targetSeconds: 900, scope: 'field', include: everything, slowMotion: false, alternateAngles: false, minConfidence: 0.45 },
  social: { targetSeconds: 45, scope: 'mine', include: ['start', 'finish', 'overtakes', 'battles', 'incidents'], slowMotion: false, alternateAngles: false, minConfidence: 0.6 },
  coaching: { targetSeconds: 300, scope: 'mine', include: ['start', 'overtakes', 'battles', 'incidents', 'laps'], slowMotion: true, alternateAngles: false, minConfidence: 0.4 },
  bestBattle: { targetSeconds: 120, scope: 'field', include: ['battles', 'overtakes', 'incidents'], slowMotion: true, alternateAngles: true, minConfidence: 0.5 },
  custom: { targetSeconds: 240, scope: 'mine', include: ['start', 'finish', 'overtakes', 'battles', 'incidents'], slowMotion: false, alternateAngles: false, minConfidence: 0.5 },
};
// A clip of less than a minute has no time for run-ups
const SHORT_LENGTHS: ClipLengths = { overtakeBefore: 5, overtakeAfter: 4, incidentBefore: 4, incidentAfter: 5, battleMin: 8, battleMax: 14, startBefore: 2, startAfter: 8, finishBefore: 5, finishAfter: 4 };
export const optionsFor = (preset: (typeof PRESETS)[number]): HighlightOptions => ({
  preset, driver: null, classId: null, lengths: { ...(preset === 'social' ? SHORT_LENGTHS : DEFAULT_LENGTHS) }, ...RULES[preset], include: [...RULES[preset].include],
});

export const PLAY_SPEEDS = [1, 0.5, 0.25] as const;
export type Scene = {
  id: string;
  events: string[]; // the events it shows
  type: EventType; // the main one's, for its name and color
  start: number; // session seconds of the race
  end: number;
  car: number | null; // who the camera follows
  camera: CameraKind;
  speed: number;
  replay: boolean; // the same moment again, from another camera
};
export const sceneSeconds = (scene: Pick<Scene, 'start' | 'end' | 'speed'>) => (scene.end - scene.start) / scene.speed;
export const totalSeconds = (scenes: Pick<Scene, 'start' | 'end' | 'speed'>[]) => scenes.reduce((n, s) => n + sceneSeconds(s), 0);
export const MAX_SCENES = 200;

const NEVER = new Set<EventType>(['formationLap', 'joinedLate', 'recordingGap', 'checkeredFlag', 'whiteFlag', 'driverChange', 'positionChange', 'yellowFlag', 'leftTheWorld', 'towOrReset']);

function includeOf(event: ViewEvent): Include | 'always' | null {
  if (NEVER.has(event.type)) return null;
  switch (event.type) {
    case 'raceStart': case 'firstLap': return 'start';
    case 'finish': case 'closeFinish': case 'finalLap': return 'finish';
    case 'leadChange': return 'overtakes';
    case 'custom': return 'always';
    case 'fullCourseCaution': case 'redFlag': case 'restart': return 'cautions';
  }
  return ({ overtake: 'overtakes', battle: 'battles', incident: 'incidents', pit: 'pit', lap: 'laps', caution: 'cautions', race: null } as const)[categoryOf(event.type)];
}

function footage(event: ViewEvent, lengths: ClipLengths) {
  const windows = {
    ...CLIP_WINDOWS,
    overtake: { before: lengths.overtakeBefore, after: lengths.overtakeAfter },
    raceStart: { before: lengths.startBefore, after: lengths.startAfter },
    finish: { before: lengths.finishBefore, after: lengths.finishAfter },
    closeFinish: { before: lengths.finishBefore, after: lengths.finishAfter },
  };
  const clip = clipFor(event, windows, { before: lengths.incidentBefore, after: lengths.incidentAfter }, { min: lengths.battleMin, max: lengths.battleMax });
  return { start: event.edits.start ?? clip.start, end: event.edits.end ?? clip.end, camera: clip.camera };
}

type Moment = { events: ViewEvent[]; main: ViewEvent; start: number; end: number; camera: CameraKind; score: number; forced: boolean };

// What this production makes of an event: how much it matters, for this driver and these choices
function scoreFor(event: ViewEvent, about: number | null, options: HighlightOptions): number {
  let score = event.importance;
  if (event.edits.bookmarked) score += 15;
  const own = about != null && (event.car === about || event.others.includes(about));
  if (about != null && own && !event.involvesUser) score += 15; // someone else's race: theirs count as the driver's own would
  if (options.preset === 'coaching' && event.type === 'overtake' && event.others.includes(about ?? -1)) score += 15; // being passed teaches more
  if (options.preset === 'coaching' && categoryOf(event.type) === 'incident') score += 10;
  return Math.min(120, score);
}

export type Storyboard = { scenes: Scene[]; seconds: number; targetSeconds: number; considered: number; left: number };

export function buildStoryboard(events: ViewEvent[], race: { drivers: RaceDriverInfo[]; playerCarIdx: number | null; summary: Pick<RaceSummary, 'from' | 'to'> }, options: HighlightOptions): Storyboard {
  const about = options.driver ?? race.playerCarIdx;
  const classOf = new Map(race.drivers.map((d) => [d.carIdx, d.classId]));
  const involves = (e: ViewEvent, car: number | null) => car != null && (e.car === car || e.others.includes(car));
  let pool = events.filter((event) => {
    if (event.gone || event.edits.highlight === 'exclude') return false;
    if (event.edits.highlight === 'include') return true;
    const kind = includeOf(event);
    if (kind === null || (kind !== 'always' && !options.include.includes(kind))) return false;
    if (event.edits.verdict === 'wrong' || event.confidence < options.minConfidence) return false;
    // The start is everyone's
    if (options.scope === 'mine' && event.type !== 'raceStart' && !involves(event, about)) return false;
    if (options.classId != null && event.car != null && classOf.get(event.car) !== options.classId) return false;
    // Passing another class's car is traffic
    return !(event.type === 'overtake' && event.subtype === 'otherClass' && !event.edits.bookmarked);
  });
  let lengths = options.lengths;
  if (options.preset === 'bestBattle') {
    const best = pool.filter((e) => e.type === 'battle').sort((a, b) => scoreFor(b, about, options) - scoreFor(a, about, options))[0];
    if (best) {
      const cars = new Set([best.car, ...best.others]);
      pool = pool.filter((e) => e === best || e.edits.highlight === 'include' || (e.t >= best.start - 10 && e.t <= best.end + 15 && cars.has(e.car) && (e.others.length === 0 || e.others.some((o) => cars.has(o)))));
      lengths = { ...lengths, battleMax: Math.max(lengths.battleMax, options.targetSeconds * 0.7) };
    }
  }

  // Moments that are one story: the same cars, seconds apart. Their footage joins up instead of showing twice
  const moments: Moment[] = [];
  const clipped = pool.map((event) => ({ event, ...footage(event, lengths), score: scoreFor(event, about, options), forced: event.edits.highlight === 'include' })).sort((a, b) => a.start - b.start || b.score - a.score);
  const longest = Math.max(60, lengths.battleMax + 15);
  for (const clip of clipped) {
    const into = moments.findLast(
      (m) => clip.start <= m.end + 2 && Math.max(m.end, clip.end) - Math.min(m.start, clip.start) <= longest &&
        ((clip.forced && m.forced) || m.events.some((e) => clip.event.car == null || e.car == null || involves(clip.event, e.car) || e.others.some((o) => involves(clip.event, o))))
    );
    if (!into) {
      moments.push({ events: [clip.event], main: clip.event, start: clip.start, end: clip.end, camera: clip.camera, score: clip.score, forced: clip.forced });
      continue;
    }
    into.events.push(clip.event);
    into.start = Math.min(into.start, clip.start);
    into.end = Math.max(into.end, clip.end);
    into.forced ||= clip.forced;
    const top = Math.max(into.score, clip.score);
    if (clip.score > into.score) [into.main, into.camera] = [clip.event, clip.camera];
    // More happening is worth more, up to a point
    into.score = Math.min(top + 15, top + Math.min(into.score, clip.score) * 0.1);
  }

  // The most important first, while they fit; each one more of the same between the same cars counts a little less
  const seconds = (m: Moment) => m.end - m.start;
  const chosen: Moment[] = [];
  let used = 0;
  const sameAs = (a: Moment, b: Moment) => a.main.type === b.main.type && a.main.car === b.main.car && a.main.others.some((o) => b.main.others.includes(o));
  // Footage only goes forward: another moment at the same time gives way, or what's left of it is shown
  const free = (m: Moment): { start: number; end: number } | null => {
    let { start, end } = m;
    for (const other of chosen) {
      if (other.start >= end || other.end <= start) continue;
      if (m.main.t < other.main.t) end = Math.min(end, other.start);
      else start = Math.max(start, other.end);
    }
    if (start === m.start && end === m.end) return { start, end };
    // What's left must still show the moment itself, unless the driver asked for it
    return end - start >= (m.forced ? 1 : 6) && (m.forced || (start <= m.main.t && m.main.t <= end)) ? { start, end } : null;
  };
  const add = (m: Moment, room: number) => {
    const fits = free(m);
    if (!fits || fits.end - fits.start > room) return false;
    const picked = { ...m, ...fits };
    chosen.push(picked);
    used += seconds(picked);
    return true;
  };
  const left = moments.slice();
  const take = (test: (m: Moment) => boolean, room: () => number) => {
    for (const m of left.filter(test).sort((a, b) => b.score - a.score)) if (add(m, room())) left.splice(left.indexOf(m), 1);
  };
  take((m) => m.forced, () => Infinity);
  // A race's story starts and ends somewhere, when they were asked for and leave room for the rest
  const frames = options.preset !== 'bestBattle' && options.preset !== 'coaching';
  if (frames) {
    take((m) => m.events.some((e) => e.type === 'raceStart'), () => options.targetSeconds * 0.7 - used);
    take((m) => m.events.some((e) => (e.type === 'finish' && (e.subtype === 'winner' ? options.scope === 'field' : true)) || e.type === 'closeFinish') && !chosen.some((c) => c.events.some((e) => e.type === 'finish')), () => options.targetSeconds * 0.9 - used);
  }
  const budget = options.targetSeconds * (options.alternateAngles ? 0.88 : 1);
  while (left.length > 0) {
    const ranked = left.map((m) => ({ m, value: m.score - 7 * chosen.filter((c) => sameAs(c, m)).length })).sort((a, b) => b.value - a.value);
    const next = ranked.find(({ m }) => {
      const fits = free(m);
      return fits != null && fits.end - fits.start <= budget - used + 3;
    });
    if (!next) break;
    add(next.m, Infinity);
    left.splice(left.indexOf(next.m), 1);
  }

  const { from, to } = race.summary;
  const within = (n: number) => Math.min(to, Math.max(from, n));
  let id = 0;
  const scenes: Scene[] = [];
  const again = new Set<Moment>();
  if (options.alternateAngles || options.slowMotion) {
    let room = options.targetSeconds * 1.05 - used;
    const speed = options.slowMotion ? 0.5 : 1;
    for (const m of [...chosen].sort((a, b) => b.score - a.score)) {
      if (!['overtake', 'incident'].includes(categoryOf(m.main.type)) || m.main.type === 'incidentPoints') continue;
      const length = REPLAY.before + REPLAY.after;
      // Without other angles, a slow-motion look is kept for what matters most
      if (length / speed > room || (!options.alternateAngles && m.score < 60)) continue;
      again.add(m);
      room -= length / speed;
    }
  }
  for (const m of chosen.sort((a, b) => a.start - b.start)) {
    // Whoever the video is about, when they're in it
    const car = m.main.edits.preferredCar ?? (options.scope === 'mine' && about != null && m.events.some((e) => e.type === 'raceStart' || involves(e, about)) ? about : m.main.car);
    const camera = options.preset === 'coaching' && m.main.type !== 'raceStart' ? 'onboard' : m.camera;
    const base = { events: m.events.map((e) => e.id), type: m.main.type, car };
    scenes.push({ ...base, id: `s${++id}`, start: tenth(within(m.start)), end: tenth(within(m.end)), camera, speed: 1, replay: false });
    if (again.has(m))
      scenes.push({
        ...base, id: `s${++id}`, start: tenth(within(m.main.t - REPLAY.before)), end: tenth(within(m.main.t + REPLAY.after)), camera: camera === 'onboard' ? 'chase' : options.alternateAngles ? alternate(m.main) : camera,
        speed: options.slowMotion ? 0.5 : 1, replay: true,
      });
  }
  const shown = scenes.filter((s) => s.end - s.start >= 1);
  return { scenes: shown, seconds: Math.round(totalSeconds(shown)), targetSeconds: options.targetSeconds, considered: moments.length, left: left.length };
}

const REPLAY = { before: 3, after: 2.5 };
const alternate = (event: ViewEvent): CameraKind => (categoryOf(event.type) === 'incident' ? 'chase' : 'onboard');
const tenth = (n: number) => Math.round(n * 10) / 10;

// Whether what a page sends is a storyboard of this race: null, or what's wrong
export function sceneProblem(raw: unknown, race: { cars: Set<number>; from: number; to: number; events: Set<string> }): string | null {
  if (!Array.isArray(raw) || raw.length > MAX_SCENES) return 'scenes';
  const ids = new Set<string>();
  for (const s of raw as Partial<Scene>[]) {
    if (!s || typeof s !== 'object') return 'scenes';
    if (typeof s.id !== 'string' || !/^[a-z0-9-]{1,40}$/i.test(s.id) || ids.has(s.id)) return 'id';
    ids.add(s.id);
    if (!Array.isArray(s.events) || s.events.length > 50 || s.events.some((e) => !race.events.has(e))) return 'events';
    if (typeof s.start !== 'number' || typeof s.end !== 'number' || !(s.start >= race.from - 60) || !(s.end <= race.to + 60) || !(s.end - s.start >= 1) || s.end - s.start > 300) return 'time';
    if (s.car !== null && !race.cars.has(s.car as number)) return 'car';
    if (!CAMERA_KINDS.includes(s.camera as CameraKind)) return 'camera';
    if (!(PLAY_SPEEDS as readonly unknown[]).includes(s.speed)) return 'speed';
    if (typeof s.replay !== 'boolean' || typeof s.type !== 'string') return 'scenes';
  }
  return null;
}
export const cleanScenes = (scenes: Scene[]): Scene[] => scenes.map(({ id, events, type, start, end, car, camera, speed, replay }) => ({ id, events, type, start, end, car, camera, speed, replay }));

export function optionsProblem(raw: unknown, race: { cars: Set<number>; classes: Set<number | null> }): string | null {
  const o = raw as Partial<HighlightOptions> | null;
  if (!o || typeof o !== 'object') return 'options';
  if (o.preset !== 'incidentReview' && !(PRESETS as readonly unknown[]).includes(o.preset)) return 'preset';
  if (typeof o.targetSeconds !== 'number' || !(o.targetSeconds >= TARGET_SECONDS.min && o.targetSeconds <= TARGET_SECONDS.max)) return 'targetSeconds';
  if (o.scope !== 'mine' && o.scope !== 'field') return 'scope';
  if (o.driver !== null && !race.cars.has(o.driver as number)) return 'driver';
  if (o.classId !== null && !race.classes.has(o.classId as number)) return 'classId';
  if (!Array.isArray(o.include) || o.include.some((i) => !INCLUDES.includes(i))) return 'include';
  if (typeof o.slowMotion !== 'boolean' || typeof o.alternateAngles !== 'boolean') return 'options';
  if (typeof o.minConfidence !== 'number' || !(o.minConfidence >= 0 && o.minConfidence <= 1)) return 'minConfidence';
  const lengths = o.lengths as Record<string, unknown> | undefined;
  if (!lengths || Object.keys(DEFAULT_LENGTHS).some((k) => typeof lengths[k] !== 'number' || !((lengths[k] as number) >= LENGTH_LIMITS.min && (lengths[k] as number) <= (k === 'battleMax' ? 180 : LENGTH_LIMITS.max)))) return 'lengths';
  if ((lengths.battleMin as number) > (lengths.battleMax as number)) return 'lengths';
  return null;
}
export const cleanOptions = (o: HighlightOptions): HighlightOptions => ({
  preset: o.preset, targetSeconds: Math.round(o.targetSeconds), scope: o.scope, driver: o.driver, classId: o.classId, include: INCLUDES.filter((i) => o.include.includes(i)),
  slowMotion: o.slowMotion, alternateAngles: o.alternateAngles, minConfidence: o.minConfidence,
  lengths: Object.fromEntries(Object.keys(DEFAULT_LENGTHS).map((k) => [k, o.lengths[k as keyof ClipLengths]])) as ClipLengths,
});
