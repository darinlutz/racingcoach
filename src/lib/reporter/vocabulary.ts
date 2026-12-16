// The Trackside & Pit Lane Reporter's vocabulary library: phrases by category (A-K of the specification) and the
// transitions between the reporter and the commentators. It guides the AI's register and is never a script: a few
// phrases that fit the moment are offered with each report (pickPhrases), not the same ones twice in a while, and the
// AI adapts them to the broadcast's language. Seeded into racingcoach."ReporterVocabulary" (src/lib/reporter/store.ts),
// where an Admin adds, edits, turns off, imports and generates more; raise SEED_VERSION when the seed changes. Pure,
// no imports, so Node's tests use it directly.

import type { ReportCategory } from './settings';

export const VOCAB_GROUPS = ['transition', 'handover', 'reply'] as const;
// A phrase is for a category's reports, or a transition: the reporter coming in (handover), or answering the
// commentators (reply), or moving the story on (transition)
export type ReporterVocabCategory = ReportCategory | (typeof VOCAB_GROUPS)[number];

export type ReporterPhrase = {
  id: string;
  category: ReporterVocabCategory;
  phrase: string;
  enabled: boolean;
  source: 'seed' | 'admin' | 'import' | 'generated';
  usageCount?: number;
  lastUsedAt?: string | null;
};

export const SEED_VERSION = 1;

const SEED: Record<ReporterVocabCategory, string[]> = {
  // A. Pit strategy
  pitStrategy: [
    'the team has elected to bring them in early',
    'that looks like an undercut attempt',
    'they are trying to get the jump through the stops',
    'that stop was longer than the crew would have wanted',
    'they are now running off sequence to the cars around them',
    'the pit window is open',
    'we will know whether it worked once the leaders have stopped',
    'track position over tire life',
    'they have committed to a different strategy',
    'the stop has dropped them into traffic',
  ],
  // B. Tires
  tirePerformance: [
    'the lap times are starting to fall away',
    'that could point to the tires going off',
    'the pace has come back after the stop',
    'possibly the benefit of fresher rubber',
    'the drop-off has been gradual but steady',
    'managing the tires through this stint',
    'the performance window seems to be closing',
    'we cannot see the tires themselves, but the times tell a story',
  ],
  // C. Trackside observations (from the timing, never claimed as seen)
  trackside: [
    'the timing tells us they are finding time somewhere',
    'quicker than the leaders right now',
    'the pace through this phase is remarkable',
    'they are on a charge through the order',
    'this is the fastest car on track at the moment',
    'watch the timing screens on this one',
  ],
  // D. Weather and track conditions
  weather: [
    'the track temperature has moved since the start',
    'grip levels will be changing',
    'the conditions are evolving',
    'a cooler track could suit some cars better than others',
    'the rain is changing the picture',
    'the wind has shifted, and that matters on the straights',
    'the track is starting to come back to the cars',
  ],
  // E. Mechanical and damage (always hedged: the data only suggests)
  mechanical: [
    'there may be a problem with the car',
    'the pace suggests something is not right',
    'we are seeing signs of damage on the data',
    'they could be nursing an issue',
    'it is too early to say how serious it is',
    'the lap times will tell us more',
  ],
  // F. Incidents and race control
  incidents: [
    'the caution changes everything for the strategists',
    'the field will close up behind the safety car',
    'a chance for those who had lost time to recover it',
    'the restart will be crucial',
    'the gaps they built have been wiped out',
    'cars are bunched up again',
  ],
  // G. Driver performance
  driverPerformance: [
    'metronomic lap after lap',
    'a remarkably consistent run',
    'they have come through from well down the grid',
    'making up places steadily',
    'a quietly impressive drive',
    'outperforming where they started',
  ],
  // H. Battles and racing
  battles: [
    'the gap is coming down lap after lap',
    'they have been reeling them in',
    'that gap has gone in just a few laps',
    'a train of cars nose to tail',
    'the pressure is building on the car ahead',
    'this has been building for a while',
    'held them off for now',
  ],
  // I. Fuel and endurance
  fuel: [
    'the fuel numbers are tight',
    'they may need to save fuel to make the finish',
    'by our numbers it is going to be marginal',
    'lifting and coasting to stretch the fuel',
    'the fuel window will decide when they stop',
    'one more stop looks necessary',
  ],
  // J. Pre-race
  preRace: [
    'the strategists have their plans ready',
    'conditions on the grid',
    'the opening laps will set the tone',
    'everyone is watching the track temperature',
    'a long race, and a lot can change',
  ],
  // K. Final laps
  finalLaps: [
    'into the closing stages now',
    'every tenth matters from here',
    'the strategies are all playing out',
    'no more stops for the leaders',
    'this is where the race is decided',
  ],
  // Transitions
  handover: [
    'let us go down to pit lane',
    'what are you seeing from the pit wall',
    'over to our reporter in the pits',
    'there is something developing in pit lane',
  ],
  reply: [
    'that is right, and the numbers back it up',
    'interesting you say that',
    'from down here, it looks a little different',
    'good question, and the timing gives us a clue',
  ],
  transition: [
    'keep an eye on this one',
    'that could become a story later on',
    'we will come back to this',
    'it is worth watching over the next few laps',
    'the picture should be clearer soon',
  ],
};

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

export function seedReporterVocabulary(): ReporterPhrase[] {
  return (Object.entries(SEED) as [ReporterVocabCategory, string[]][]).flatMap(([category, phrases]) =>
    phrases.map((phrase) => ({ id: `${category}.${slug(phrase)}`, category, phrase, enabled: true, source: 'seed' as const }))
  );
}

export const VOCAB_CATEGORIES: ReporterVocabCategory[] = [...(Object.keys(SEED) as ReporterVocabCategory[])];
export const isVocabCategory = (v: unknown): v is ReporterVocabCategory => typeof v === 'string' && (VOCAB_CATEGORIES as string[]).includes(v);

// A cheap, stable hash, so the phrases offered vary from report to report without randomness in tests
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// The phrases to offer with a report: enabled ones of its category, then a transition or two, none used in the last
// cooldownMs (recent: phrase id to when it was offered), in an order that changes with seed
export function pickPhrases(
  entries: ReporterPhrase[],
  input: { category: ReportCategory; handover: boolean; reply: boolean; recent: Map<string, number>; now: number; cooldownMs: number; count: number; seed: string }
): ReporterPhrase[] {
  if (input.count <= 0) return [];
  const fresh = (e: ReporterPhrase) => e.enabled && input.now - (input.recent.get(e.id) ?? -Infinity) >= input.cooldownMs;
  const order = (list: ReporterPhrase[]) => [...list].sort((a, b) => hash(input.seed + a.id) - hash(input.seed + b.id));
  const own = order(entries.filter((e) => e.category === input.category && fresh(e)));
  const extras = order(
    entries.filter((e) => fresh(e) && (e.category === 'transition' || (input.handover && e.category === 'handover') || (input.reply && e.category === 'reply')))
  );
  const ownCount = Math.max(1, Math.ceil(input.count * 0.7));
  return [...own.slice(0, ownCount), ...extras.slice(0, input.count - Math.min(ownCount, own.length))].slice(0, input.count);
}

// Repeated phrases: how many times each was offered recently, most first (the Admin's frequently repeated list)
export function repeatedPhrases(log: { phrase: string }[], min = 3): { phrase: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const l of log) counts.set(l.phrase, (counts.get(l.phrase) ?? 0) + 1);
  return [...counts.entries()]
    .filter(([, n]) => n >= min)
    .sort((a, b) => b[1] - a[1])
    .map(([phrase, count]) => ({ phrase, count }));
}
