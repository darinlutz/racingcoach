import { baseName, checkLine, deliveryText, type LineFacts } from '../broadcastValidation.ts';
import { hasTrackPosition } from '../trackPositions.ts';
import { cleanText, type ViewEvent } from './edits.ts';
import { sceneSeconds, type Scene } from './highlights.ts';
import type { RaceMeta } from './schemas.ts';
import { categoryOf, type EventType, type RaceSummary } from './types.ts';

// The commentary of a highlight video (docs/ai-race-director.md, Commentary): when someone speaks and for how long, the
// facts each line may use, the checks a written line must pass, and where the finished voices go. Fixed rules: the AI
// only finds the words (commentaryWriter.ts). Pure: the page, the server and the tests share it.

export const SPEAKERS = ['lead', 'color', 'reporter'] as const;
export type Speaker = (typeof SPEAKERS)[number];

export type Segment = {
  id: string;
  scene: string;
  key: string; // the scene as it was when this was written (sceneKey): it's left out once the scene is another one
  speaker: Speaker;
  text: string;
  spoken: string | null; // what the voice reads, when that's spelled differently
  at: number; // seconds into the scene, as it's played
  intensity: number; // 1-5
  edited: boolean;
};
export const MAX_TEXT = 400;
export const MAX_SEGMENTS = 400;
export const MAX_PER_SCENE = 6;
export const SCENES_A_CALL = 8;

// What of a scene its words depend on. The camera isn't: no line mentions it
export const sceneKey = (s: Scene) => [s.start, s.end, s.car ?? '-', s.speed, s.replay ? 'r' : 'l', s.type, ...s.events].join('|');

// Slower than the live announcers' 2.8 words a second, so a line fits in every language
const WORDS_PER_SECOND = 2.4;
export const wordsFor = (seconds: number) => Math.max(4, Math.floor(seconds * WORDS_PER_SECOND));
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
export const estimateSeconds = (text: string) => words(text) / WORDS_PER_SECOND;

// ------------------------------------------------------------------------------------------------ when someone speaks

export type Slot = { scene: string; speaker: Speaker; at: number; seconds: number; intensity: number; job: string };

const LEAD_IN = 0.6;
const BREATH = 0.6;
const QUIET = 14; // seconds of only engines before somebody speaks again
const SPOKEN_SHARE = 0.72; // of a scene at most: the rest is for the engines
const tenth = (n: number) => Math.round(n * 10) / 10;

export function intensityOf(type: EventType, importance: number, replay: boolean): number {
  if (replay) return 2;
  if (type === 'closeFinish') return 5;
  if (type === 'raceStart' || type === 'finish' || type === 'restart') return 4;
  const byImportance = importance >= 75 ? 4 : importance >= 45 ? 3 : 2;
  return categoryOf(type) === 'pit' ? 2 : byImportance;
}

export function planScene(scene: Scene, main: { t: number; importance: number } | null, where: { first: boolean; last: boolean }, voices: { color: boolean; reporter: boolean }, moments: number[] = []): Slot[] {
  const length = sceneSeconds(scene);
  const from = where.first ? 1.2 : LEAD_IN;
  const to = length - (where.last ? 1 : 0.4);
  const room = to - from;
  if (room < 2.5) return [];
  const intensity = intensityOf(scene.type, main?.importance ?? 40, scene.replay);
  const slots: Slot[] = [];
  const add = (speaker: Speaker, at: number, seconds: number, job: string, level = intensity) => slots.push({ scene: scene.id, speaker, at: tenth(at), seconds: tenth(seconds), intensity: level, job });
  const opening = where.first ? ' This opens the video: bring the viewer in with the race, the track and the driver it follows.' : '';
  const closing = where.last ? ' This ends the video: close it with the result, when the facts give one.' : '';
  const second: Speaker = voices.color ? 'color' : 'lead';

  if (scene.replay) {
    add(second, from, Math.min(room, 7), `A second look at the moment just shown${scene.speed < 1 ? ', in slow motion' : ''}. Add something new about it from the facts.${closing}`);
  } else if (categoryOf(scene.type) === 'pit') {
    add(voices.reporter ? 'reporter' : 'lead', from, Math.min(room * 0.7, 9), `Report the pit lane story and what it did to the race.${opening}${closing}`);
  } else if (scene.type === 'battle') {
    const first = Math.min(room * 0.6, 6);
    add('lead', from, first, `Introduce this battle: who, and for what.${opening}`);
    if (length >= 14) add(second, from + first + 2.5, Math.min(6.5, to - (from + first + 2.5)), 'Add what makes this battle interesting, from its measurements or the race so far.', Math.min(intensity, 3));
    if (length >= 26) add('lead', to - 5, 5, `Say how it stands at the end of this footage.${closing}`);
  } else {
    // The moment itself is called as it happens, after a few words that set it up
    const moment = main && main.t > scene.start && main.t < scene.end ? (main.t - scene.start) / scene.speed : null;
    if (moment !== null && moment - from >= 5 && to - moment >= 2.5) {
      const setUp = Math.min(5, moment - from - 1);
      add('lead', from, setUp, `Set the scene for what is about to happen, without giving it away.${opening}`, Math.min(intensity, 3));
      add('lead', moment, Math.min(4.5, to - moment), `Call the moment as it happens.${closing}`);
    } else {
      add('lead', from, Math.min(room * 0.65, 7), `Call what is happening.${opening}${closing}`);
    }
    const free = slots.at(-1)!.at + slots.at(-1)!.seconds + BREATH;
    if (voices.color && to - free >= 3) add('color', free, Math.min(6, to - free), 'Add insight to what was just shown, from the facts.', Math.min(intensity, 3));
  }
  // A long stretch with nobody speaking: the passes and trouble seen in it are called as they happen, else one more thought
  if (!scene.replay)
    for (let i = 0; i < slots.length && slots.length < MAX_PER_SCENE; i++) {
      const [open, close] = [slots[i].at + slots[i].seconds + BREATH, (slots[i + 1]?.at ?? to) - BREATH];
      if (close - open < QUIET) continue;
      const moment = moments.find((m) => m >= open + 2 && m <= close - 4);
      const at = moment ?? open + Math.min(QUIET, (close - open) / 2) - 3;
      const other: Speaker = slots[i].speaker === 'lead' ? second : 'lead';
      slots.splice(i + 1, 0, { scene: scene.id, speaker: moment === undefined ? other : 'lead', at: tenth(at), seconds: moment === undefined ? 5 : 4, intensity: moment === undefined ? Math.min(intensity, 2) : intensity,
        job: moment === undefined ? 'Carry the story on with one fact not said yet, or leave this empty.' : 'Call what happens at this second, from the event with this atSecond.' });
    }
  // Leave the engines their share: the second voice goes first, then the lines get shorter
  const spoken = () => slots.reduce((n, s) => n + s.seconds, 0);
  while (slots.length > 1 && spoken() > length * SPOKEN_SHARE) {
    const extra = slots.findLastIndex((s) => s.speaker === 'color');
    slots.splice(extra >= 0 ? extra : 0, 1);
  }
  if (spoken() > length * SPOKEN_SHARE) slots[0].seconds = tenth(length * SPOKEN_SHARE);
  return slots.filter((s) => s.seconds >= 1.6);
}

// ------------------------------------------------------------------------------------------------ what may be said

const WHAT: Record<EventType, string> = {
  formationLap: 'formation lap', raceStart: 'the start of the race', firstLap: 'the end of the first lap', whiteFlag: 'the white flag', finalLap: 'the final lap', checkeredFlag: 'the checkered flag',
  finish: 'the finish', closeFinish: 'a close finish', leadChange: 'a change of lead', joinedLate: 'recording began late', recordingGap: 'a gap in the recording', driverChange: 'a driver change',
  overtake: 'an overtake', possibleOvertakeAttempt: 'what may have been an attempt to pass', multipleOvertakes: 'several overtakes in a row', positionChange: 'a change of position',
  battle: 'a battle', incidentPoints: 'incident points', offTrack: 'a car leaving the track', possibleSpin: 'a possible spin', suddenSlowdown: 'a car suddenly slowing', stoppedOnTrack: 'a car stopped on track',
  possibleContact: 'possible contact', possibleMultiCarIncident: 'a possible incident with several cars', possibleNearMiss: 'a possible near miss', towOrReset: 'a car towed or reset', leftTheWorld: 'a car leaving the session',
  pitStop: 'a pit stop', possibleStrategyGain: 'places possibly gained by pit strategy', fastestLap: 'a fastest lap', personalBest: 'a personal best lap', yellowFlag: 'a yellow flag', fullCourseCaution: 'a full course caution',
  redFlag: 'a red flag', restart: 'the restart', custom: 'a moment the driver picked',
};
const SUBTYPES: Record<string, string> = {
  standing: 'standing start', rolling: 'rolling start', otherClass: 'a car of another class or a lap down, not for position', afterTrouble: 'the car passed was in trouble', underCaution: 'under caution', group: 'more than two cars',
  driveThrough: 'drove through without stopping', unfinished: 'did not come back out', overall: 'fastest of the whole race so far', class: 'fastest in class so far', winner: 'the winner',
};
const TAGS: Record<string, string> = {
  lead: 'for the lead', classLead: 'for the class lead', podium: 'for a podium place', firstLap: 'on the first lap', finalLap: 'on the final lap', repeatedExchanges: 'they traded places more than once',
  possiblySideBySide: 'possibly side by side, not certain', underCaution: 'under caution', raceFastest: 'fastest of the race', photoFinish: 'photo finish',
};
export const lapTime = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(3).padStart(6, '0')}`;

export type CommentaryRace = { meta: RaceMeta; summary: RaceSummary; events: ViewEvent[] };

export function raceFacts({ meta, summary, events }: CommentaryRace, about: number | null) {
  const drivers = new Map(meta.drivers.map((d) => [d.carIdx, d]));
  const byId = new Map(events.map((e) => [e.id, e]));
  const multiclass = new Set(meta.drivers.map((d) => d.classId)).size > 1;
  const name = (car: number | null) => (car === null ? null : (drivers.has(car) ? baseName(drivers.get(car)!.name) : null) || null);
  const names = (cars: number[]) => cars.map(name).filter((n): n is string => n !== null);
  const grid = new Map(meta.grid.map((g) => [g.carIdx, g.classPosition ?? g.position]));
  const results = new Map(meta.results.map((r) => [r.carIdx, r]));
  const progress = new Map(summary.progress.cars.map((c) => [c.car, c]));
  // Its running place in class at the end of the leader's last lap before t
  const placeAt = (car: number, t: number): number | null => {
    const at = summary.progress.t.findLastIndex((when) => when <= t);
    return at < 0 ? (grid.get(car) ?? null) : (progress.get(car)?.inClass[at] ?? null);
  };

  const describe = (e: ViewEvent, scene?: Scene) => {
    const d = e.data;
    const n = (key: string, digits = 1) => (typeof d[key] === 'number' ? Number((d[key] as number).toFixed(digits)) : undefined);
    return {
      what: WHAT[e.type],
      detail: e.subtype ? SUBTYPES[e.subtype] : undefined,
      // An inference is never to be told as something seen
      certainty: e.type.startsWith('possible') ? 'inferred' : e.confidence >= 0.75 ? 'observed' : 'likely',
      atSecond: scene ? tenth(Math.max(0, (e.t - scene.start) / scene.speed)) : undefined,
      lap: e.lap ?? undefined,
      corner: e.place ?? undefined,
      driver: name(e.car) ?? undefined,
      others: e.others.length ? names(e.others) : undefined,
      placeBefore: e.before?.inClass ?? undefined,
      placeAfter: e.after?.inClass ?? undefined,
      notes: e.tags.map((t) => TAGS[t]).filter(Boolean),
      battleLasted: e.type === 'battle' && typeof d.seconds === 'number' ? (d.seconds < 90 ? `${Math.round(d.seconds)} seconds` : `about ${Math.round(d.seconds / 60)} minutes`) : undefined,
      closestGapSeconds: typeof d.closestGap === 'number' && d.closestGap >= 0.1 ? n('closestGap') : typeof d.closestGap === 'number' ? 'less than a tenth' : undefined,
      timesTheyTradedPlaces: n('exchanges', 0) || undefined,
      pitRoadSeconds: n('pitRoadSeconds'),
      stoppedSeconds: n('stoppedSeconds'),
      winningMarginSeconds: n('margin'),
      placesGained: e.type !== 'battle' ? n('places', 0) : undefined,
      lapTime: typeof d.lapMs === 'number' ? lapTime(d.lapMs / 1000) : undefined,
      incidentPoints: e.incidentPoints ?? undefined,
    };
  };

  const shown = (scene: Scene) => scene.events.map((id) => byId.get(id)).filter((e): e is ViewEvent => e != null && e.edits.verdict !== 'wrong').sort((a, b) => a.t - b.t);
  // What else can be seen to happen to the scene's car in its footage, though the scene isn't about it
  const seen = (scene: Scene) =>
    scene.replay ? [] : events.filter((e) => !scene.events.includes(e.id) && !e.gone && e.edits.verdict !== 'wrong' && e.t > scene.start && e.t < scene.end && scene.car !== null && (e.car === scene.car || e.others.includes(scene.car)) && ['overtake', 'incident', 'pit'].includes(categoryOf(e.type)));
  // Seconds into the scene at which something happens
  const moments = (scene: Scene) => [...shown(scene), ...seen(scene)].filter((e) => e.type !== 'battle' && e.t > scene.start && e.t < scene.end).map((e) => tenth((e.t - scene.start) / scene.speed)).sort((a, b) => a - b);
  const main = (scene: Scene) => {
    const all = shown(scene);
    return all.find((e) => e.type === scene.type) ?? [...all].sort((a, b) => b.importance - a.importance)[0] ?? null;
  };
  const carsOf = (scene: Scene) => [...new Set([scene.car, ...[...shown(scene), ...seen(scene)].flatMap((e) => [e.car, ...e.others])])].filter((c): c is number => c !== null && drivers.has(c)).slice(0, 8);

  const sceneFacts = (scene: Scene) => ({
    scene: scene.id,
    footageSeconds: tenth(sceneSeconds(scene)),
    footage: scene.replay ? (scene.speed < 1 ? 'the same moment again, in slow motion' : 'the same moment again') : scene.speed < 1 ? 'in slow motion' : 'as it happened',
    events: [...shown(scene), ...seen(scene)].slice(0, 10).sort((a, b) => a.t - b.t).map((e) => describe(e, scene)),
    drivers: carsOf(scene).map((car) => {
      const info = drivers.get(car)!;
      const now = placeAt(car, scene.start);
      const started = grid.get(car) ?? null;
      const before = events.filter((e) => e.end < scene.start && !e.gone && e.edits.verdict !== 'wrong' && (e.car === car || e.others.includes(car)) && e.importance >= 35 && e.type !== 'raceStart');
      return {
        name: name(car),
        carNumber: info.carNumber ?? undefined,
        car: info.car ?? undefined,
        class: multiclass ? (info.className ?? undefined) : undefined,
        followedDriver: car === about || undefined,
        startedPlace: started ?? undefined,
        placeNow: now ?? undefined,
        placesGainedSinceStart: started && now ? started - now : undefined,
        earlier: before.slice(-3).map((e) => describe(e)),
      };
    }),
  });

  const winner = meta.results.find((r) => r.position === 1);
  const own = about === null ? null : results.get(about);
  const race = {
    track: [meta.track, meta.trackConfig].filter(Boolean).join(', '),
    laps: summary.laps || undefined,
    cars: summary.cars,
    followedDriver: name(about) ?? undefined,
    places: multiclass ? 'Several classes: every place here is a place in class' : 'One class: every place is overall',
    joinedLate: summary.joinedLate || undefined,
  };
  // Only the ending may tell it
  const result = {
    status: meta.resultsOfficial ? 'final' : 'provisional',
    winner: winner ? name(winner.carIdx) : undefined,
    followedDriverFinished: own?.classPosition ?? own?.position ?? summary.finishPosition?.inClass ?? undefined,
    followedDriverStarted: (about !== null ? grid.get(about) : null) ?? undefined,
    followedDriverBestLap: own?.bestLapSeconds ? lapTime(own.bestLapSeconds) : undefined,
  };
  return { race, result, sceneFacts, main, moments, shown, carsOf, name, fieldNames: meta.drivers.map((d) => d.name) };
}
export type RaceFacts = ReturnType<typeof raceFacts>;

// ------------------------------------------------------------------------------------------------ checking what was written

export function numbersIn(value: unknown, whole: Set<number>, decimals: Set<string>): void {
  if (typeof value === 'number') {
    if (Number.isInteger(value)) whole.add(Math.abs(value));
    decimals.add(String(Math.abs(value)));
  } else if (typeof value === 'string') {
    for (const m of value.matchAll(/\d+(?:[.:]\d+)*/g)) {
      if (/[.:]/.test(m[0])) decimals.add(m[0]);
      else whole.add(Number(m[0]));
    }
  } else if (value && typeof value === 'object') Object.values(value).forEach((v) => numbersIn(v, whole, decimals));
}

// Cars touching: iRacing never says so, so only where the detector thought it possible
export const CONTACT = /\b(?:contact|collisions?|collid\w*|crash\w* into|Kontakt|Kollision\w*|kollidier\w*|Berührung\w*|contacto|colisi[oó]n\w*|chocan?|chocó|contato|colis(?:ão|ões)|bate(?:u|ram)?|accroch\w*|percut\w*|contatto|collisione|tampona\w*)\b/iu;

export function lineProblem(line: { text: string; spoken: string | null }, scene: Scene, facts: RaceFacts, given: unknown): string | null {
  const text = line.text.trim();
  if (!text) return 'empty';
  if (text.length > MAX_TEXT) return 'long';
  if (hasTrackPosition(text)) return 'trackPosition';
  const whole = new Set<number>();
  const decimals = new Set<string>();
  numbersIn(given, whole, decimals);
  const events = facts.shown(scene);
  const check: LineFacts = {
    allowedNames: facts.carsOf(scene).map((c) => facts.name(c)!).concat(facts.race.followedDriver ?? [], facts.result.winner ?? []),
    fieldNames: facts.fieldNames,
    allowedNumbers: [...whole],
    allowedDecimals: [...decimals],
    allowFastestLap: events.some((e) => e.type === 'fastestLap'),
  };
  for (const said of [text, line.spoken]) {
    if (!said) continue;
    const checked = checkLine(said, check);
    if (!checked.ok) return `${checked.reason}: ${checked.detail}`;
    if (CONTACT.test(said) && !events.some((e) => e.type === 'possibleContact' || e.type === 'possibleMultiCarIncident')) return 'unsupportedContact';
  }
  return null;
}

// What the voice reads must be the same line, spelled otherwise; else it reads the line itself
export function spokenFor(text: string, spoken: string | null | undefined): string | null {
  const said = spoken?.trim();
  if (!said || said === text) return null;
  return said.length <= MAX_TEXT && words(said) <= words(text) * 2 + 4 && words(said) >= words(text) * 0.6 ? said : null;
}
export const delivered = (text: string, intensity: number) => deliveryText(text, intensity);

// ------------------------------------------------------------------------------------------------ the driver's changes

// The script the page sends, checked and cleaned, or the name of what's wrong with it. A line keeps the scene it was
// written for, unless the driver wrote or kept it as the scene now is
export function mergeSegments(raw: unknown, old: Segment[], scenes: Scene[]): Segment[] | string {
  if (!Array.isArray(raw) || raw.length > MAX_SEGMENTS) return 'segments';
  const keys = new Map(scenes.map((s) => [s.id, sceneKey(s)]));
  const before = new Map(old.map((s) => [s.id, s]));
  const out: Segment[] = [];
  const count = new Map<string, number>();
  for (const s of raw as (Partial<Segment> & { keep?: unknown })[]) {
    if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !/^[a-z0-9-]{1,60}$/i.test(s.id) || out.some((o) => o.id === s.id)) return 'segments';
    if (typeof s.scene !== 'string' || (!keys.has(s.scene) && !before.has(s.id))) return 'scene';
    if (!SPEAKERS.includes(s.speaker as Speaker)) return 'speaker';
    const text = typeof s.text === 'string' ? cleanText(s.text, MAX_TEXT + 1) : '';
    if (!text || text.length > MAX_TEXT) return 'text';
    const spoken = typeof s.spoken === 'string' ? cleanText(s.spoken, MAX_TEXT + 1) : '';
    if (spoken.length > MAX_TEXT) return 'spoken';
    if (typeof s.at !== 'number' || !(s.at >= 0 && s.at <= 1200)) return 'at';
    if (!Number.isInteger(s.intensity) || s.intensity! < 1 || s.intensity! > 5) return 'intensity';
    count.set(s.scene, (count.get(s.scene) ?? 0) + 1);
    if (count.get(s.scene)! > MAX_PER_SCENE) return 'segments';
    const was = before.get(s.id);
    const changed = !was || was.text !== text || (was.spoken ?? '') !== spoken || was.scene !== s.scene;
    out.push({
      id: s.id, scene: s.scene, speaker: s.speaker!, text, spoken: spoken && spoken !== text ? spoken : null, at: tenth(s.at), intensity: s.intensity!,
      key: changed || s.keep === true ? (keys.get(s.scene) ?? was?.key ?? '') : was.key,
      edited: changed || was.edited,
    });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ where the voices go

export type Placed = {
  id: string;
  scene: string;
  start: number; // seconds into the video, and into the scene
  at: number;
  seconds: number;
  measured: boolean; // from the voice itself, else an estimate from the words
  problem: 'sceneGone' | 'sceneChanged' | 'tooLong' | null; // left out of the video
  over: number; // how much too long
};
const GAP = 0.35;
// A line may run on this far over the next scene's pictures, as on television
const RUN_ON = 1.5;

export function placeScript(scenes: Scene[], segments: Segment[], measured: ReadonlyMap<string, number>): Placed[] {
  const out: Placed[] = [];
  const known = new Set(scenes.map((s) => s.id));
  for (const s of segments) if (!known.has(s.scene)) out.push({ id: s.id, scene: s.scene, start: 0, at: s.at, seconds: measured.get(s.id) ?? estimateSeconds(s.text), measured: measured.has(s.id), problem: 'sceneGone', over: 0 });
  let sceneStart = 0;
  let busy = 0; // the video's voice is free from here
  scenes.forEach((scene, i) => {
    const end = sceneStart + sceneSeconds(scene);
    const last = i === scenes.length - 1;
    const key = sceneKey(scene);
    const lines = segments.filter((s) => s.scene === scene.id).map((s) => ({ s, seconds: measured.get(s.id) ?? estimateSeconds(s.spoken ?? s.text) })).sort((a, b) => a.s.at - b.s.at);
    lines.forEach(({ s, seconds }, j) => {
      const placed: Placed = { id: s.id, scene: s.scene, start: 0, at: s.at, seconds, measured: measured.has(s.id), problem: null, over: 0 };
      out.push(placed);
      if (s.key !== key) {
        placed.problem = 'sceneChanged';
        return;
      }
      const latestEnd = last ? end - 0.2 : end + RUN_ON;
      // A little earlier when it's longer than planned, so what follows still fits
      const after = lines.slice(j + 1).filter((l) => l.s.key === key).reduce((n, l) => n + l.seconds + GAP, 0);
      const start = Math.max(busy + (busy > 0 ? GAP : 0), sceneStart + 0.2, Math.min(sceneStart + s.at, latestEnd - seconds - after));
      if (start + seconds > latestEnd + 0.05) {
        placed.problem = 'tooLong';
        placed.over = tenth(start + seconds - latestEnd);
        return;
      }
      placed.start = Math.round(start * 100) / 100;
      placed.at = Math.round((start - sceneStart) * 100) / 100;
      busy = start + seconds;
    });
    sceneStart = end;
  });
  return out;
}
