import type { Storyline as TrackerStoryline } from '../broadcastTracker.ts';

// The Race Storyline Manager (docs/broadcast-intelligence.md): the narratives of a race as they develop, from the
// tracker's measured storylines (recovery, charge, long battle, leader under pressure) and its battle reports, each
// moving through emerging, developing, intensifying, climax and resolved, with what was last said about it, so the
// announcers revisit a story when it moves rather than repeating it when it doesn't. Pure.

export const STORY_STATES = ['emerging', 'developing', 'intensifying', 'climax', 'resolved'] as const;
export type StoryState = (typeof STORY_STATES)[number];

export type StoryKind = TrackerStoryline['kind'] | 'battle' | 'train';

export type Story = {
  id: string;
  kind: StoryKind;
  drivers: string[];
  startedAt: number;
  lastDevelopmentAt: number;
  state: StoryState;
  // The measured values it's made of, newest
  facts: Record<string, number | string | null>;
  // The one number whose movement is its development (places regained, gap...), and its value when last commented
  metric: number | null;
  metricAtComment: number | null;
  stateAtComment: StoryState | null;
  importance: number;
  confidence: 'measured' | 'calculated';
  lastCommentAt: number | null;
  previousCommentary: string[];
  involvesListener: boolean;
  resolvedAt: number | null;
  lastSeenAt: number;
};

export type StorylineBook = { stories: Map<string, Story> };

export const newStorylineBook = (): StorylineBook => ({ stories: new Map() });

// What makes a story's metric move enough to talk about it again, in its own units
const DEVELOPMENT: Record<StoryKind, number> = { recovery: 1, charge: 1, longBattle: 3, leaderPressure: 0.4, battle: 0.4, train: 1 };
// Whether a smaller metric is the story getting tighter (a gap) or a bigger one (places, laps)
const SMALLER_IS_MORE: Record<StoryKind, boolean> = { recovery: false, charge: false, longBattle: false, leaderPressure: true, battle: true, train: false };

const RESOLVED_KEPT_MS = 10 * 60_000;
// Battles and trains come from insights that flicker as gaps move around their thresholds: one is over only once it
// hasn't been seen for this long
const UNSEEN_RESOLVES_MS = 60_000;

function metricOf(kind: StoryKind, facts: Record<string, number | string | null>): number | null {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  switch (kind) {
    case 'recovery':
      return n(facts.regained);
    case 'charge':
      return n(facts.gained);
    case 'longBattle':
      return n(facts.laps);
    case 'leaderPressure':
    case 'battle':
      return n(facts.gap);
    case 'train':
      return n(facts.cars);
  }
}

function importanceOf(s: Pick<Story, 'kind' | 'facts' | 'state' | 'involvesListener'>, significance: number): number {
  const position = typeof s.facts.position === 'number' ? s.facts.position : null;
  const stateWeight: Record<StoryState, number> = { emerging: 0, developing: 1, intensifying: 2, climax: 3, resolved: -2 };
  return Math.max(1, Math.min(10, significance * 2 + (s.involvesListener ? 2 : 0) + (position !== null && position <= 3 ? 2 : 0) + (s.kind === 'leaderPressure' ? 1 : 0) + stateWeight[s.state]));
}

export type StoryInput = {
  id: string;
  kind: StoryKind;
  drivers: string[];
  facts: Record<string, number | string | null>;
  significance: number;
  // The story is at its peak: a gap under half a second for a lead, a car into the top three, a battle very close
  climax: boolean;
  ended: boolean;
};

// The tracker's storylines as inputs
export function fromTracker(s: TrackerStoryline): StoryInput {
  const position = typeof s.facts.position === 'number' ? s.facts.position : null;
  const gap = typeof s.facts.gap === 'number' ? s.facts.gap : null;
  return {
    id: s.id,
    kind: s.kind,
    drivers: s.drivers,
    facts: s.facts,
    significance: s.significance,
    climax: (s.kind === 'leaderPressure' && gap !== null && gap < 0.5) || ((s.kind === 'charge' || s.kind === 'recovery') && position !== null && position <= 3),
    ended: s.status === 'resolved',
  };
}

// Brings the book up to date with the stories seen now; a story no longer seen is resolved. Returns the ids whose
// state changed.
export function updateStories(book: StorylineBook, inputs: StoryInput[], listenerDrivers: string[], now: number, seenKinds: StoryKind[] = ['recovery', 'charge', 'longBattle', 'leaderPressure']): string[] {
  const changed: string[] = [];
  const seen = new Set<string>();
  for (const input of inputs) {
    seen.add(input.id);
    const metric = metricOf(input.kind, input.facts);
    let story = book.stories.get(input.id);
    if (!story) {
      story = {
        id: input.id,
        kind: input.kind,
        drivers: input.drivers,
        startedAt: now,
        lastDevelopmentAt: now,
        state: 'emerging',
        facts: input.facts,
        metric,
        metricAtComment: null,
        stateAtComment: null,
        importance: 1,
        confidence: input.kind === 'battle' || input.kind === 'train' ? 'calculated' : 'measured',
        lastCommentAt: null,
        previousCommentary: [],
        involvesListener: input.drivers.some((d) => listenerDrivers.includes(d)),
        resolvedAt: null,
        lastSeenAt: now,
      };
      book.stories.set(input.id, story);
      changed.push(input.id);
    }
    const before = story.state;
    const previousMetric = story.metric;
    story.lastSeenAt = now;
    story.facts = input.facts;
    story.metric = metric;
    if (input.ended) {
      story.state = 'resolved';
      story.resolvedAt ??= now;
    } else if (input.climax) {
      story.state = 'climax';
    } else if (previousMetric !== null && metric !== null && Math.abs(metric - previousMetric) >= DEVELOPMENT[input.kind] / 2) {
      const tighter = SMALLER_IS_MORE[input.kind] ? metric < previousMetric : metric > previousMetric;
      if (tighter) story.state = 'intensifying';
      else if (story.state === 'intensifying' || story.state === 'climax') story.state = 'developing';
    } else if (story.state === 'resolved') {
      story.state = 'developing';
      story.resolvedAt = null;
    }
    if (story.state !== before) {
      story.lastDevelopmentAt = now;
      changed.push(input.id);
    }
    story.importance = importanceOf(story, input.significance);
  }
  for (const story of book.stories.values()) {
    if (seen.has(story.id)) continue;
    if (!seenKinds.includes(story.kind) && now - story.lastSeenAt < UNSEEN_RESOLVES_MS) continue;
    if (story.state !== 'resolved') {
      story.state = 'resolved';
      story.resolvedAt = now;
      story.lastDevelopmentAt = now;
      changed.push(story.id);
    }
  }
  for (const [id, story] of book.stories) if (story.resolvedAt !== null && now - story.resolvedAt > RESOLVED_KEPT_MS) book.stories.delete(id);
  return changed;
}

// Whether a story has moved since it was last talked about: a new state, or its metric moving its development step
export function meaningfulDevelopment(story: Story): boolean {
  if (story.lastCommentAt === null) return true;
  if (story.stateAtComment !== story.state) return true;
  if (story.metric !== null && story.metricAtComment !== null) return Math.abs(story.metric - story.metricAtComment) >= DEVELOPMENT[story.kind];
  return false;
}

// Whether talking about it now would repeat it: commented within the cooldown with nothing new
export function storyOnCooldown(story: Story, cooldownS: number, now: number): boolean {
  return story.lastCommentAt !== null && now - story.lastCommentAt < cooldownS * 1000 && !meaningfulDevelopment(story);
}

export function markCommented(story: Story, text: string, now: number): void {
  story.lastCommentAt = now;
  story.metricAtComment = story.metric;
  if (story.state === 'emerging') story.state = 'developing';
  story.stateAtComment = story.state;
  story.previousCommentary = [...story.previousCommentary, text].slice(-3);
}

// The stories worth giving the announcers now, most important first
export function activeStories(book: StorylineBook, minImportance: number, max = 4): Story[] {
  return [...book.stories.values()]
    .filter((s) => s.importance >= minImportance || s.state === 'climax')
    .sort((a, b) => b.importance - a.importance || b.lastDevelopmentAt - a.lastDevelopmentAt)
    .slice(0, max);
}

// The stories a set of drivers is in
export const storiesOf = (book: StorylineBook, drivers: string[]) => [...book.stories.values()].filter((s) => s.drivers.some((d) => drivers.includes(d)));
