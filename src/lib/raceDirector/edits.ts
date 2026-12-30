import { clipFor, importanceOf } from './importance.ts';
import { categoryOf, EVENT_TYPES, isEventType, type EventType, type RaceEvent } from './types.ts';

// What a driver changes about an event, kept apart from what was detected, so analyzing the race again never loses it. Pure.

export type EventEdits = {
  bookmarked?: boolean;
  highlight?: 'include' | 'exclude';
  type?: EventType;
  subtype?: string | null;
  start?: number; // the footage, in session seconds
  end?: number;
  preferredCar?: number;
  notes?: string;
  verdict?: 'right' | 'wrong'; // someone watched it: the detector's review counts these
};
export const MAX_NOTES = 1000;
export const MAX_CLIP_SECONDS = 180;

export type StoredEvent = { id: string; detected: RaceEvent | null; custom: RaceEvent | null; edits: EventEdits; gone: boolean };
// An event as it now stands, with what was detected beside it
export type ViewEvent = RaceEvent & {
  id: string; custom: boolean; gone: boolean; edits: EventEdits;
  source: { type: EventType; subtype: string | null; importance: number; clip: RaceEvent['clip'] };
};

export function viewEvent(stored: StoredEvent): ViewEvent {
  const base = (stored.detected ?? stored.custom)!;
  const { edits } = stored;
  const type = edits.type ?? base.type;
  const changed = type !== base.type || (edits.subtype !== undefined && edits.subtype !== base.subtype);
  const event = { ...base, type, subtype: changed ? (edits.subtype ?? null) : base.subtype };
  // The driver says what it was, so there's no doubt left in it
  if (changed) event.confidence = 1;
  const importance = changed ? importanceOf(event) : base.importance;
  const clip = changed ? clipFor(event) : base.clip;
  return {
    ...event, importance, clip: { ...clip, start: edits.start ?? clip.start, end: edits.end ?? clip.end },
    id: stored.id, custom: stored.custom != null, gone: stored.gone, edits,
    source: { type: base.type, subtype: base.subtype, importance: base.importance, clip: base.clip },
  };
}

// The edits after a change: null takes a value back to what was detected. Answers the wrong field's name when there is one
export function mergeEdits(stored: StoredEvent, change: Record<string, unknown>, cars: Set<number>): EventEdits | string {
  const next: EventEdits = { ...stored.edits };
  if ('bookmarked' in change) {
    if (change.bookmarked) next.bookmarked = true;
    else delete next.bookmarked;
  }
  for (const [key, allowed] of [['highlight', ['include', 'exclude']], ['verdict', ['right', 'wrong']]] as const) {
    if (!(key in change)) continue;
    const value = change[key];
    if (value === null) delete next[key];
    else if ((allowed as readonly unknown[]).includes(value)) Object.assign(next, { [key]: value });
    else return key;
  }
  if ('type' in change) {
    if (change.type === null) {
      delete next.type;
      delete next.subtype;
    } else {
      if (!isEventType(change.type)) return 'type';
      const subtype = change.subtype ?? null;
      if (subtype !== null && !(EVENT_TYPES[change.type].subtypes as readonly unknown[]).includes(subtype)) return 'subtype';
      next.type = change.type;
      next.subtype = subtype as string | null;
    }
  }
  if ('preferredCar' in change) {
    if (change.preferredCar === null) delete next.preferredCar;
    else if (typeof change.preferredCar === 'number' && cars.has(change.preferredCar)) next.preferredCar = change.preferredCar;
    else return 'preferredCar';
  }
  if ('notes' in change) {
    const notes = typeof change.notes === 'string' ? cleanText(change.notes, MAX_NOTES) : '';
    if (notes) next.notes = notes;
    else delete next.notes;
  }
  for (const key of ['start', 'end'] as const) {
    if (!(key in change)) continue;
    const value = change[key];
    if (value === null) delete next[key];
    else if (typeof value === 'number' && Number.isFinite(value) && value >= 0) next[key] = Math.round(value * 10) / 10;
    else return key;
  }
  const { clip } = viewEvent({ ...stored, edits: next });
  if (clip.end - clip.start < 1 || clip.end - clip.start > MAX_CLIP_SECONDS) return 'end';
  return next;
}

export const hasEdits = (edits: EventEdits) => Object.keys(edits).length > 0;

// Text from outside: no control or direction characters, and no longer than it may be
const UNWANTED = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
export const cleanText = (text: string, max: number) => text.replace(UNWANTED, '').trim().slice(0, max);

// Which newly found event is which old one, so its ID and the driver's changes stay with it: the same type and car (or a
// battle's cars the other way round) at the same moment, nearest first. By the new event's place in the list
export function matchEvents(old: StoredEvent[], found: RaceEvent[]): Map<number, StoredEvent> {
  const byType = new Map<EventType, StoredEvent[]>();
  for (const event of old) {
    if (!event.detected) continue;
    const list = byType.get(event.detected.type);
    if (list) list.push(event);
    else byType.set(event.detected.type, [event]);
  }
  const candidates: { i: number; event: StoredEvent; away: number }[] = [];
  found.forEach((f, i) => {
    for (const event of byType.get(f.type) ?? []) {
      const was = event.detected!;
      const away = Math.abs(was.t - f.t);
      if (away > (f.type === 'battle' ? 10 : 4) || was.subtype !== f.subtype) continue;
      if (was.car !== f.car && !(f.type === 'battle' && was.others.includes(f.car!) && f.others.includes(was.car!))) continue;
      candidates.push({ i, event, away });
    }
  });
  candidates.sort((a, b) => a.away - b.away);
  const matches = new Map<number, StoredEvent>();
  const taken = new Set<string>();
  for (const { i, event } of candidates) {
    if (matches.has(i) || taken.has(event.id)) continue;
    matches.set(i, event);
    taken.add(event.id);
  }
  return matches;
}

// An event the driver adds
export function customEvent(input: { type: EventType; t: number; start: number; end: number; car: number | null; lap: number | null; pct: number | null; isUser: boolean }): RaceEvent {
  const event = {
    type: input.type, subtype: null, t: input.t, start: input.start, end: input.end, lap: input.lap, pct: input.pct, distanceM: null, place: null, turns: [],
    car: input.car, others: [], before: null, after: null, incidentPoints: null, severity: categoryOf(input.type) === 'incident' ? 0.5 : 0, confidence: 1,
    evidence: [], data: {}, tags: [], involvesUser: input.isUser,
  };
  return { ...event, importance: importanceOf(event), clip: { ...clipFor(event), start: input.start, end: input.end } };
}
