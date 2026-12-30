import { categoryOf, type CameraKind, type EventType, type RaceEvent } from './types.ts';

// How much an event matters, 0-100, and the footage that shows it. Fixed rules, no AI. Pure.

export type ClipWindow = { before: number; after: number };
// Seconds of footage before and after; a battle's or a pit stop's own length is cut to its max (see clipFor)
export const CLIP_WINDOWS: Partial<Record<EventType, ClipWindow>> & { default: ClipWindow } = {
  default: { before: 6, after: 6 },
  overtake: { before: 8, after: 5 },
  possibleOvertakeAttempt: { before: 6, after: 5 },
  multipleOvertakes: { before: 6, after: 5 },
  raceStart: { before: 5, after: 25 },
  firstLap: { before: 0, after: 5 },
  finalLap: { before: 0, after: 5 },
  finish: { before: 15, after: 10 },
  closeFinish: { before: 15, after: 10 },
  checkeredFlag: { before: 10, after: 5 },
  battle: { before: 3, after: 3 },
  pitStop: { before: 3, after: 5 },
  restart: { before: 5, after: 20 },
  fastestLap: { before: 8, after: 4 },
  personalBest: { before: 8, after: 4 },
};
export const INCIDENT_WINDOW: ClipWindow = { before: 10, after: 8 };
export const BATTLE_CLIP = { min: 15, max: 45 };
const LONGEST_CLIP = 45;

const CAMERAS: Partial<Record<EventType, CameraKind>> = {
  raceStart: 'tvWide', restart: 'tvWide', formationLap: 'overhead', possibleMultiCarIncident: 'tvWide', pitStop: 'pit', fastestLap: 'onboard', personalBest: 'onboard',
};

export function clipFor(event: Pick<RaceEvent, 'type' | 't' | 'start' | 'end'>, windows: typeof CLIP_WINDOWS = CLIP_WINDOWS, incident: ClipWindow = INCIDENT_WINDOW, battle: { min: number; max: number } = BATTLE_CLIP): RaceEvent['clip'] {
  const window = windows[event.type] ?? (categoryOf(event.type) === 'incident' ? incident : windows.default);
  let start = event.start - window.before;
  let end = event.end + window.after;
  if (event.type === 'battle') {
    // The end of a battle says how it was settled
    const length = Math.min(battle.max, Math.max(battle.min, end - start));
    start = end - length;
  } else if (end - start > LONGEST_CLIP) {
    // Round the moment itself
    start = Math.max(start, event.t - window.before);
    end = Math.min(end, Math.max(event.t + window.after, start + 10));
  }
  return { start: Math.max(0, round(start)), end: round(end), camera: CAMERAS[event.type] ?? 'tv' };
}

const BASE: Record<EventType, number> = {
  formationLap: 8, raceStart: 70, firstLap: 40, whiteFlag: 15, finalLap: 45, checkeredFlag: 25, finish: 65, closeFinish: 80, leadChange: 55,
  joinedLate: 0, recordingGap: 0, driverChange: 20, overtake: 45, possibleOvertakeAttempt: 25, multipleOvertakes: 55, positionChange: 12,
  battle: 40, incidentPoints: 35, offTrack: 20, possibleSpin: 45, suddenSlowdown: 25, stoppedOnTrack: 35, possibleContact: 50,
  possibleMultiCarIncident: 65, possibleNearMiss: 35, towOrReset: 25, leftTheWorld: 12, pitStop: 18, possibleStrategyGain: 30, fastestLap: 30,
  personalBest: 20, yellowFlag: 15, fullCourseCaution: 45, redFlag: 55, restart: 55, custom: 60,
};

export function importanceOf(event: Omit<RaceEvent, 'importance' | 'clip'>): number {
  let score = BASE[event.type];
  const tag = (name: RaceEvent['tags'][number]) => event.tags.includes(name);
  const contest = ['overtake', 'battle', 'incident'].includes(categoryOf(event.type)) || event.type === 'leadChange';
  if (contest) {
    if (tag('lead')) score += 25;
    else if (tag('classLead')) score += 18;
    else if (tag('podium')) score += 12;
    if (tag('finalLap')) score += 15;
    else if (tag('firstLap')) score += 6;
  }
  if (event.involvesUser) score += event.type === 'pitStop' || event.type === 'personalBest' ? 8 : 15;
  else if (categoryOf(event.type) === 'pit' || event.type === 'offTrack' || event.type === 'towOrReset') score -= 8;
  if (event.type === 'overtake' && event.subtype === 'otherClass') score -= 30;
  if (event.type === 'overtake' && event.subtype === 'afterTrouble') score -= 15;
  if (tag('repeatedExchanges')) score += 12;
  if (tag('possiblySideBySide')) score += 6;
  if (tag('raceFastest')) score += 12;
  if (event.type === 'battle') {
    score += Math.min(12, Number(event.data.seconds ?? 0) / 10);
    score += Math.min(8, Math.max(0, event.others.length - 1) * 4);
  }
  if (categoryOf(event.type) === 'incident') {
    score += event.severity * 20 + Math.min(15, Math.max(0, event.others.length - 1) * 5);
    if (tag('positionsLost')) score += 8;
  }
  if (event.type === 'firstLap' || event.type === 'finalLap' || event.type === 'multipleOvertakes') score += Math.min(20, Math.abs(Number(event.data.places ?? 0)) * 3);
  // Something doubtful counts for less, never for nothing
  score *= 0.55 + 0.45 * event.confidence;
  return Math.round(Math.min(100, Math.max(0, score)));
}

const round = (n: number) => Math.round(n * 10) / 10;
