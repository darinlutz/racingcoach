import type { DriverRatingText } from '../i18n/dictionaries/driverRatingText.ts';
import { fmt } from '../i18n/languages.ts';
import { practiceAreasFor, type PracticeItem } from '../practiceItems.ts';
import type { RatingCategory } from '../driverRating/config.ts';
import type { SessionMetrics, SessionResult } from '../driverRating/session.ts';

// The progress note written after each settled session (docs/driver-rating.md, Progress notes): what changed against
// the driver's earlier sessions of the same car and track and their last saved debrief, the rating after it, and two
// practice items. Everything here is decided by rules from stored measurements; the AI (progressNote.ts) only words
// the facts, and these fixed words stand in when it can't. Pure, no I/O.

export type NoteSession = {
  key: string;
  endedAt: string;
  simulator: string;
  car: string;
  track: string;
  laps: number;
  metrics: SessionMetrics;
  result: SessionResult | null;
};

export type DebriefPractice = { at: string; items: { area: string; text: string }[] } | null;

export type ProgressFacts = {
  track: string;
  car: string;
  laps: number;
  // Earlier assessed sessions of the same simulator, car and track (0: the first here)
  earlierHere: number;
  rating: { now: number; change: number } | null;
  // Seconds, now minus the previous session here (negative is faster); null without both
  bestLapChange: number | null;
  bestLap: number | null;
  // Lap-time variation in % of the lap, now and the previous session here
  consistency: { now: number; before: number } | null;
  // Incident points per lap, now and before
  incidents: { now: number; before: number } | null;
  // Category scores (0-100) that moved 3 or more points against the previous session here
  improved: { category: RatingCategory; change: number }[];
  declined: { category: RatingCategory; change: number }[];
  // The last saved debrief's practice areas at this car and track, and whether each is still a practice area now
  lastDebrief: { at: string; areas: { area: string; stillAnIssue: boolean }[] } | null;
  // The areas the practice items are about, in order, with what this session measured there
  practiceAreas: { area: string; evidence: string }[];
};

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
const MOVE_MIN = 3;
const BEST_SAME = 0.05;

// Where this session lost the most: time to the reference by focus area when there is one, else the worst areas the
// weakest measured categories name, distinct, two at most
export function practiceAreasOf(session: NoteSession): { area: string; evidence: string }[] {
  const m = session.metrics;
  const losses = m.pace.areaLosses ?? [];
  if (losses.length > 0) {
    const names = practiceAreasFor(losses.map((l) => ({ name: l.area, secondsDiff: l.seconds })));
    return names.map((name) => {
      const loss = losses.find((l) => l.area.trim().toLowerCase() === name.toLowerCase())!;
      return { area: name, evidence: loss.seconds >= 0 ? `${round(loss.seconds, 2)} s lost to the reference lap per lap` : `${round(-loss.seconds, 2)} s faster than the reference lap` };
    });
  }
  const worst: { category: RatingCategory; area: string; evidence: string }[] = [];
  if (m.consistency.worstArea) worst.push({ category: 'consistency', area: m.consistency.worstArea.area, evidence: `area time varies ${round(m.consistency.worstArea.cvPct, 1)}% lap to lap` });
  if (m.braking.worstArea) worst.push({ category: 'braking', area: m.braking.worstArea.area, evidence: `brakepoint varies by ${Math.round(m.braking.worstArea.brakepointSdFt)} ft` });
  if (m.throttle.worstArea) worst.push({ category: 'throttle', area: m.throttle.worstArea.area, evidence: `${round(m.throttle.worstArea.corrections, 1)} throttle corrections a run` });
  if (m.steering.worstArea) worst.push({ category: 'steering', area: m.steering.worstArea.area, evidence: `${round(m.steering.worstArea.corrections, 1)} steering corrections a run` });
  if (m.racingLine.worstArea) worst.push({ category: 'racingLine', area: m.racingLine.worstArea.area, evidence: `line varies by ${round(m.racingLine.worstArea.offsetM, 1)} m` });
  if (m.stability.worstArea) worst.push({ category: 'stability', area: m.stability.worstArea.area, evidence: `${m.stability.worstArea.slides} slides` });
  const score = (c: RatingCategory) => session.result?.categories[c]?.score ?? 100;
  worst.sort((a, b) => score(a.category) - score(b.category));
  const seen = new Set<string>();
  const out: { area: string; evidence: string }[] = [];
  for (const w of worst) {
    const key = w.area.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ area: w.area.trim(), evidence: w.evidence });
    if (out.length === 2) break;
  }
  return out;
}

const sameCombo = (a: NoteSession, b: NoteSession) =>
  a.simulator === b.simulator && a.car.trim().toLowerCase() === b.car.trim().toLowerCase() && a.track.trim().toLowerCase() === b.track.trim().toLowerCase();

const incidentsPerLap = (m: SessionMetrics) =>
  m.cleanDriving.incidentPoints !== null && m.cleanDriving.laps > 0 ? m.cleanDriving.incidentPoints / m.cleanDriving.laps : null;

// earlier: the driver's earlier sessions, any order (only those before this one, of the same car and track, count)
export function progressFacts(
  session: NoteSession,
  earlier: readonly NoteSession[],
  rating: { now: number; previous: number | null } | null,
  debrief: DebriefPractice
): ProgressFacts {
  const here = earlier.filter((e) => e.key !== session.key && sameCombo(e, session) && Date.parse(e.endedAt) < Date.parse(session.endedAt))
    .sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt));
  const previous = here[0];
  const best = session.metrics.pace.bestSeconds;
  const bestBefore = previous?.metrics.pace.bestSeconds ?? null;
  const cvNow = session.metrics.consistency.lapCvPct;
  const cvBefore = previous?.metrics.consistency.lapCvPct ?? null;
  const incNow = incidentsPerLap(session.metrics);
  const incBefore = previous ? incidentsPerLap(previous.metrics) : null;
  const improved: ProgressFacts['improved'] = [];
  const declined: ProgressFacts['declined'] = [];
  if (previous?.result && session.result) {
    for (const [category, r] of Object.entries(session.result.categories) as [RatingCategory, { score: number | null }][]) {
      const before = previous.result.categories[category]?.score;
      if (r.score === null || before === null || before === undefined) continue;
      const change = round(r.score - before, 1);
      if (change >= MOVE_MIN) improved.push({ category, change });
      else if (change <= -MOVE_MIN) declined.push({ category, change });
    }
    improved.sort((a, b) => b.change - a.change);
    declined.sort((a, b) => a.change - b.change);
  }
  const practiceAreas = practiceAreasOf(session);
  const nowAreas = new Set(practiceAreas.map((a) => a.area.toLowerCase()));
  return {
    track: session.track,
    car: session.car,
    laps: session.laps,
    earlierHere: here.length,
    rating: rating ? { now: rating.now, change: rating.previous === null ? 0 : round(rating.now - rating.previous, 2) } : null,
    bestLapChange: best !== null && bestBefore !== null ? round(best - bestBefore, 3) : null,
    bestLap: best,
    consistency: cvNow !== null && cvBefore !== null ? { now: round(cvNow, 2), before: round(cvBefore, 2) } : null,
    incidents: incNow !== null && incBefore !== null ? { now: round(incNow, 2), before: round(incBefore, 2) } : null,
    improved: improved.slice(0, 2),
    declined: declined.slice(0, 2),
    lastDebrief: debrief && debrief.items.length > 0
      ? { at: debrief.at, areas: debrief.items.slice(0, 2).map((i) => ({ area: i.area, stillAnIssue: nowAreas.has(i.area.trim().toLowerCase()) })) }
      : null,
    practiceAreas,
  };
}

export type FixedContext = { t: DriverRatingText['progress']; locale: string };

const num = (n: number, locale: string, digits: number) => n.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });

// The note in fixed words, from the facts alone
export function fallbackNote(facts: ProgressFacts, { t, locale }: FixedContext): string {
  const s: string[] = [];
  if (facts.rating) {
    const rating = num(facts.rating.now, locale, 2);
    const n = num(Math.abs(facts.rating.change), locale, 2);
    s.push(facts.rating.change > 0 ? fmt(t.ratingUp, { rating, n }) : facts.rating.change < 0 ? fmt(t.ratingDown, { rating, n }) : fmt(t.ratingFlat, { rating }));
  }
  if (facts.earlierHere === 0) s.push(t.firstHere);
  if (facts.bestLapChange !== null) {
    const n = num(Math.abs(facts.bestLapChange), locale, 2);
    s.push(Math.abs(facts.bestLapChange) < BEST_SAME ? t.bestSame : facts.bestLapChange < 0 ? fmt(t.bestFaster, { n }) : fmt(t.bestSlower, { n }));
  }
  if (facts.consistency && Math.abs(facts.consistency.now - facts.consistency.before) >= 0.1)
    s.push(facts.consistency.now < facts.consistency.before ? t.steadier : t.lessSteady);
  if (facts.incidents && Math.abs(facts.incidents.now - facts.incidents.before) >= 0.05)
    s.push(facts.incidents.now < facts.incidents.before ? t.cleaner : t.lessClean);
  return s.join(' ');
}

// Practice items in fixed words: two sentences each, as the AI's must be
export function fallbackPractice(facts: ProgressFacts, t: DriverRatingText['progress']): PracticeItem[] {
  return facts.practiceAreas.map(({ area }) => ({ area, text: `${fmt(t.itemFirst, { area })} ${fmt(t.itemDrill, { area })}` }));
}

// Every number the AI may write: those in the facts, in the forms they're likely written in
export function noteNumbers(facts: ProgressFacts): Set<string> {
  const set = new Set<string>(['1', '2', '5', '10']);
  const add = (v: number) => {
    for (const d of [0, 1, 2, 3]) set.add(Math.abs(v).toFixed(d));
    set.add(String(Math.abs(v)));
  };
  const walk = (value: unknown) => {
    if (typeof value === 'number') add(value);
    else if (typeof value === 'string') for (const n of value.match(/\d+(?:\.\d+)?/g) ?? []) add(Number(n));
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(facts);
  if (facts.bestLap !== null) {
    // A lap time may be written as m:ss.sss
    const minutes = Math.floor(facts.bestLap / 60);
    const seconds = facts.bestLap - minutes * 60;
    set.add(String(minutes));
    for (const d of [1, 2, 3]) set.add(seconds.toFixed(d).padStart(d + 3, '0'));
  }
  return set;
}

// The note as said over the radio at the start of the next session: its sentences, then each practice item's drill
export function spokenNote(note: string, practice: PracticeItem[], sentences: (text: string) => string[]): string[] {
  const lines = sentences(note);
  for (const item of practice.slice(0, 2)) {
    const drill = sentences(item.text).at(-1);
    if (drill) lines.push(drill.toLowerCase().includes(item.area.trim().toLowerCase()) ? drill : `${item.area}: ${drill}`);
  }
  return lines;
}
