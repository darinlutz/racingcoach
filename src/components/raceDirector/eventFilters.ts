import type { ViewEvent } from '../../lib/raceDirector/edits.ts';
import { categoryOf, EVENT_CATEGORIES, type EventCategory } from '../../lib/raceDirector/types.ts';

// Which of a race's events the page shows (AI Race Director's race page)
export type EventFilters = { mine: boolean; driver: number | null; kinds: EventCategory[]; confidence: number; importance: number; bookmarked: boolean };

// A big field's race has a thousand events or more: the page starts with what matters
export const startingFilters = (events: ViewEvent[], hasPlayer: boolean): EventFilters => ({
  mine: hasPlayer && events.some((e) => e.involvesUser), driver: null, kinds: [...EVENT_CATEGORIES], confidence: 0, importance: 0, bookmarked: false,
});

export function shownEvents(events: ViewEvent[], f: EventFilters): ViewEvent[] {
  return events.filter((e) => {
    if (f.bookmarked && !e.edits.bookmarked) return false;
    // What the driver added or marked is always theirs to see, and so is what happened to everyone: the start names its
    // leader only so a camera has someone to follow
    if (f.mine && !e.involvesUser && e.type !== 'raceStart' && !e.custom && !e.edits.bookmarked && e.car != null) return false;
    if (f.driver != null && e.car !== f.driver && !e.others.includes(f.driver)) return false;
    return f.kinds.includes(categoryOf(e.type)) && e.confidence >= f.confidence && e.importance >= f.importance;
  });
}
