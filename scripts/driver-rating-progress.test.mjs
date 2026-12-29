import { test } from 'node:test';
import assert from 'node:assert/strict';
import { driverRatingEn } from '../src/lib/i18n/dictionaries/driverRatingText.ts';
import { driverRatingDe } from '../src/lib/i18n/dictionaries/driverRatingTextDe.ts';
import { practiceProblem, practiceSentences } from '../src/lib/practiceItems.ts';
import { fallbackNote, fallbackPractice, noteNumbers, practiceAreasOf, progressFacts, spokenNote } from '../src/lib/progressNotes/rules.ts';

// The progress note's rules (src/lib/progressNotes/rules.ts): what a settled session is compared with, which areas the
// practice items are about, and the fixed words used when the AI's are refused.

const metrics = (over = {}) => ({
  methodology: '1.0',
  wet: false,
  laps: { total: 12, clean: 10, pace: 10, excluded: {} },
  pace: { status: 'measured', laps: 10, referenceId: null, referenceLabel: null, referenceSeconds: null, representativeSeconds: 92, medianSeconds: 92.4, bestSeconds: 91.8, deficitPct: null, referenceConfidence: 0, trackTempDiffC: null, unknownReferenceConditions: false, areaLosses: [], minSpeedDeltaMph: null, exitSpeedDeltaMph: null, ...over.pace },
  consistency: { status: 'measured', laps: 10, lapCvPct: 0.8, lapSdPct: 0.7, areaCvPct: 1.2, worstArea: { area: 'T3', cvPct: 2.4 }, mistakeRate: 0, longestCleanRun: 6, degradationSecondsPerLap: null, ...over.consistency },
  cleanDriving: { status: 'measured', laps: 12, offTrackLaps: 0, incidentPoints: 4, contactLaps: 0, penaltyPerLap: 0.1, distanceKm: 50, incidentsPer100Km: 8, incidentChannel: true, ...over.cleanDriving },
  braking: { status: 'measured', runs: 30, areas: 3, brakepointSdFt: 12, peakBrakeSdPct: 4, coastSeconds: 0.1, trailBrakeShare: 0.5, worstArea: { area: 'T1', brakepointSdFt: 21 }, ...over.braking },
  throttle: { status: 'measured', runs: 30, corrections: 0.5, pickupSdFt: 10, timeToFullSeconds: 0.8, worstArea: null },
  steering: { status: 'measured', runs: 30, corrections: 1, angleCvPct: 5, worstArea: { area: 'T3', corrections: 2 } },
  racingLine: { status: 'unavailable', runs: 0, lineOffsetM: null, worstArea: null },
  stability: { status: 'unavailable', runs: 0, slideRate: null, worstArea: null },
});

const cat = (score) => ({ status: 'available', score, confidence: 1, evidenceLaps: 10, subScores: {}, reasons: [], strengths: [], weaknesses: [] });
const result = (scores) => ({
  status: 'assessed',
  reasons: [],
  performance: 70,
  confidence: 0.8,
  categories: Object.fromEntries(['pace', 'consistency', 'cleanDriving', 'braking', 'throttle', 'steering', 'racingLine', 'stability'].map((c) => [c, cat(scores[c] ?? null)])),
});

const session = (key, endedAt, over = {}) => ({
  key,
  endedAt,
  simulator: 'iracing',
  car: 'Ferrari 296 GT3',
  track: 'Spa',
  laps: 12,
  metrics: metrics(over.metrics),
  result: result(over.scores ?? { consistency: 70, braking: 60, cleanDriving: 80 }),
  ...over.session,
});

const now = session('b', '2026-12-28T12:00:00Z', {
  metrics: { pace: { bestSeconds: 91.4 }, consistency: { lapCvPct: 0.6 }, cleanDriving: { incidentPoints: 2 } },
  scores: { consistency: 76, braking: 55, cleanDriving: 80 },
});
const before = session('a', '2026-12-20T12:00:00Z');
const otherCar = session('c', '2026-12-27T12:00:00Z', { session: { car: 'BMW M4 GT3' }, metrics: { pace: { bestSeconds: 80 } } });

test('compares with the previous session of the same car and track only', () => {
  const facts = progressFacts(now, [before, otherCar], { now: 5.23, previous: 5.11 }, null);
  assert.equal(facts.earlierHere, 1);
  assert.equal(facts.bestLapChange, -0.4);
  assert.deepEqual(facts.consistency, { now: 0.6, before: 0.8 });
  assert.equal(facts.rating.change, 0.12);
  assert.deepEqual(facts.improved, [{ category: 'consistency', change: 6 }]);
  assert.deepEqual(facts.declined, [{ category: 'braking', change: -5 }]);
});

test('a first session here compares with nothing', () => {
  const facts = progressFacts(now, [otherCar], null, null);
  assert.equal(facts.earlierHere, 0);
  assert.equal(facts.bestLapChange, null);
  assert.equal(facts.consistency, null);
  assert.match(fallbackNote(facts, { t: driverRatingEn.progress, locale: 'en' }), /first assessed session/);
});

test('practice areas: time lost to the reference first, else the weakest categories’ worst areas, distinct', () => {
  const withLosses = session('x', '2026-12-28T12:00:00Z', { metrics: { pace: { areaLosses: [{ area: 'T5', seconds: 0.1 }, { area: 'T2', seconds: 0.31 }, { area: 'T9', seconds: -0.05 }] } } });
  assert.deepEqual(practiceAreasOf(withLosses).map((a) => a.area), ['T2', 'T5']);
  // Braking (55) is weaker than consistency (76); T3 is named by consistency and steering, once
  assert.deepEqual(practiceAreasOf(now).map((a) => a.area), ['T1', 'T3']);
});

test('the last debrief’s areas are checked against this session’s', () => {
  const facts = progressFacts(now, [before], null, { at: '2026-12-21T00:00:00Z', items: [{ area: 'T1', text: 'x. y.' }, { area: 'T8', text: 'x. y.' }] });
  assert.deepEqual(facts.lastDebrief.areas, [{ area: 'T1', stillAnIssue: true }, { area: 'T8', stillAnIssue: false }]);
});

test('fixed words: rating to two decimals, and two-sentence practice items that pass the AI’s own check', () => {
  const facts = progressFacts(now, [before], { now: 5.23, previous: 5.11 }, null);
  const note = fallbackNote(facts, { t: driverRatingEn.progress, locale: 'en' });
  assert.match(note, /now 5\.23, up 0\.12\./);
  assert.match(note, /0\.40 seconds faster/);
  assert.match(note, /more consistent/);
  assert.match(note, /fewer incidents/);
  for (const [t, language] of [[driverRatingEn.progress, 'en'], [driverRatingDe.progress, 'de']]) {
    const items = fallbackPractice(facts, t);
    assert.equal(practiceProblem(items, facts.practiceAreas.map((a) => a.area), language), '');
  }
  assert.match(fallbackNote(facts, { t: driverRatingDe.progress, locale: 'de' }), /5,23/);
});

test('the AI may write only the facts’ numbers', () => {
  const facts = progressFacts(now, [before], { now: 5.23, previous: 5.11 }, null);
  const allowed = noteNumbers(facts);
  for (const n of ['5.23', '0.12', '0.4', '0.40', '91.4', '1', '31.400']) assert.ok(allowed.has(n), n);
  assert.ok(!allowed.has('7.77'));
});

test('the radio says the note, then each item’s drill', () => {
  const facts = progressFacts(now, [before], { now: 5.23, previous: 5.11 }, null);
  const lines = spokenNote('Good session. Rating up.', fallbackPractice(facts, driverRatingEn.progress), (t) => practiceSentences(t));
  assert.equal(lines.length, 4);
  assert.match(lines[2], /^Next session, spend five laps on T1/);
});
