// The Trackside & Pit Lane Reporter's pure parts (docs/broadcast-reporter.md): its settings, the desk that finds its
// reports and decides when it may speak, the vocabulary, the prompt, the Director's formats with the reporter, the
// Testing Lab's scenarios and the Admin text in every language. No AI, voice or database.
// npm run test:reporter

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REPORTER_SETTINGS,
  parseReporterSettings,
  REPORT_CATEGORIES,
  REPORT_TRIGGERS,
  reporterFor,
} from '../src/lib/reporter/settings.ts';
import { commitReporter, DESK_CONFIG, newDesk, observeRace, reportCandidates, reporterGate, speakingShares } from '../src/lib/reporter/desk.ts';
import { pickPhrases, repeatedPhrases, seedReporterVocabulary, VOCAB_CATEGORIES } from '../src/lib/reporter/vocabulary.ts';
import { reporterPrompt } from '../src/lib/reporter/prompt.ts';
import { REPORTER_SCENARIOS } from '../src/lib/reporter/scenarios.ts';
import { joinFormat } from '../src/lib/broadcastDirector.ts';
import { reporterAdminEn } from '../src/lib/i18n/dictionaries/reporterAdminText.ts';
import { reporterAdminPt } from '../src/lib/i18n/dictionaries/reporterAdminTextPt.ts';
import { reporterAdminEs } from '../src/lib/i18n/dictionaries/reporterAdminTextEs.ts';
import { reporterAdminDe } from '../src/lib/i18n/dictionaries/reporterAdminTextDe.ts';
import { reporterAdminFr } from '../src/lib/i18n/dictionaries/reporterAdminTextFr.ts';
import { reporterAdminIt } from '../src/lib/i18n/dictionaries/reporterAdminTextIt.ts';

const settings = DEFAULT_REPORTER_SETTINGS;
const fmt = { temperature: (c) => `${c} °C`, temperatureChange: (c) => `${c} °C`, speed: (m) => `${m} m/s` };

// A small race the desk can read: six cars of one class
function fakeTracker(overrides = {}) {
  const cars = [0, 1, 2, 3, 4, 5].map((idx) => ({
    idx,
    driver: `Driver ${idx}`,
    carClass: 'GT3',
    position: idx + 1,
    startPosition: idx + 1,
    gained: 0,
    cleanLaps: 8,
    average: 90 + idx * 0.1,
    consistency: 0.4,
    trend: 0,
    recent: 90 + idx * 0.1,
    paceRank: idx + 1,
    pitStops: 0,
    lastPitSeconds: null,
    ...(overrides[idx] ?? {}),
  }));
  return {
    isRace: true,
    multiClass: false,
    roster: () => cars.map(({ idx, driver, carClass }) => ({ idx, driver, carClass })),
    carStats: (idx) => cars.find((c) => c.idx === idx) ?? null,
    pitReport: () => cars.map(({ idx, carClass, pitStops, lastPitSeconds }) => ({ idx, carClass, pitStops, lastPitSeconds })),
    runningOrder: (n) => [...cars].sort((a, b) => a.position - b.position).slice(0, n).map(({ idx, driver, position }) => ({ idx, driver, position })),
    neighbors: (idx) => {
      const c = cars.find((x) => x.idx === idx);
      const ahead = cars.find((x) => x.position === c.position - 1);
      const behind = cars.find((x) => x.position === c.position + 1);
      return { ahead: ahead ? { idx: ahead.idx, driver: ahead.driver, gap: 1.2 } : null, behind: behind ? { idx: behind.idx, driver: behind.driver, gap: 1.2 } : null };
    },
    lapsRemaining: () => 15,
    cars,
  };
}

const input = (tracker, events, now, extra = {}) => ({
  now,
  tracker,
  events,
  phase: 'midRace',
  weather: null,
  followed: { idx: 0, driver: 'Driver 0', fuel: null, lapsToGo: 15, damage: null },
  settings,
  format: fmt,
  ...extra,
});

describe('settings', () => {
  test('defaults: Admins first, shares 50/30/20, every category on', () => {
    assert.equal(settings.rollout, 'admins');
    assert.deepEqual(settings.shares, { lead: 50, color: 30, reporter: 20 });
    for (const c of REPORT_CATEGORIES) assert.equal(settings.categories[c].enabled, true);
  });
  test('parse clamps, drops unknown models and keeps defaults for garbage', () => {
    const s = parseReporterSettings({ rollout: 'nobody', temperature: 9, model: 'gpt-x', fallbackModel: 'gpt-4o-mini', categories: { fuel: { enabled: false, priority: 7, threshold: 99 } } }, ['gpt-4o-mini']);
    assert.equal(s.rollout, 'admins');
    assert.equal(s.temperature, 1.2);
    assert.equal(s.model, null);
    assert.equal(s.fallbackModel, 'gpt-4o-mini');
    assert.equal(s.categories.fuel.enabled, false);
    assert.equal(s.categories.fuel.priority, settings.categories.fuel.priority);
    assert.equal(s.categories.fuel.threshold, 10);
    assert.deepEqual(parseReporterSettings(null), settings);
  });
  test('rollout', () => {
    assert.equal(reporterFor('off', true), false);
    assert.equal(reporterFor('admins', true), true);
    assert.equal(reporterFor('admins', false), false);
    assert.equal(reporterFor('everyone', false), true);
  });
  test('every unavailable trigger says why, and ids are unique', () => {
    const ids = REPORT_TRIGGERS.map((t) => t.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const t of REPORT_TRIGGERS) if (t.availability === 'unavailable') assert.ok(t.reason);
    assert.ok(REPORT_TRIGGERS.length >= 24);
  });
});

describe('desk', () => {
  test('a long pit stop against the class median is reported, once', () => {
    const tracker = fakeTracker({ 1: { lastPitSeconds: 40, pitStops: 1 }, 2: { lastPitSeconds: 42, pitStops: 1 }, 3: { lastPitSeconds: 41, pitStops: 1 } });
    const desk = newDesk();
    const stop = { type: 'pitStop', phase: 'out', idx: 4, driver: 'Driver 4', position: 6, positionBefore: 5, seconds: 55 };
    observeRace(desk, input(tracker, [stop], 1_000_000));
    const long = desk.pending.filter((p) => p.report.trigger === 'longPitStop');
    assert.equal(long.length, 1);
    assert.equal(long[0].report.facts.extraSeconds, 14);
    assert.equal(long[0].report.confidence, 'calculated');
    observeRace(desk, input(tracker, [stop], 1_010_000));
    assert.equal(desk.pending.filter((p) => p.report.trigger === 'longPitStop').length, 1);
  });

  test('a normal stop is not news', () => {
    const tracker = fakeTracker({ 1: { lastPitSeconds: 40 }, 2: { lastPitSeconds: 42 }, 3: { lastPitSeconds: 41 } });
    const desk = newDesk();
    observeRace(desk, input(tracker, [{ type: 'pitStop', phase: 'out', idx: 4, driver: 'Driver 4', position: 5, positionBefore: 5, seconds: 43 }], 1_000_000));
    assert.equal(desk.pending.filter((p) => p.report.trigger === 'longPitStop').length, 0);
  });

  test('a closing gap is a story: initial, then the pass concludes it only once told', () => {
    const tracker = fakeTracker();
    const desk = newDesk();
    const now = 2_000_000;
    observeRace(desk, input(tracker, [{ type: 'battle', phase: 'closing', aheadIdx: 1, ahead: 'Driver 1', behindIdx: 2, behind: 'Driver 2', position: 2, gap: 2.4, closingPerLap: 0.5 }], now));
    const initial = desk.pending.find((p) => p.report.trigger === 'closingGap');
    assert.equal(initial.report.story.stage, 'initial');
    // not told yet: the pass concludes nothing
    observeRace(desk, input(tracker, [{ type: 'overtake', idx: 2, driver: 'Driver 2', passedIdx: 1, passed: 'Driver 1', position: 2 }], now + 1000));
    assert.equal(desk.pending.filter((p) => p.report.story?.stage === 'conclusion').length, 0);
    // told, then the pass
    commitReporter(desk, { now: now + 2000, lines: [{ speaker: 'reporter', ms: 8000, text: 'Driver 2 is reeling in Driver 1.' }], reporterCategory: 'battles', report: initial.report, aiCall: true });
    observeRace(desk, input(tracker, [{ type: 'overtake', idx: 2, driver: 'Driver 2', passedIdx: 1, passed: 'Driver 1', position: 2 }], now + 60_000));
    const conclusion = desk.pending.find((p) => p.report.story?.stage === 'conclusion');
    assert.ok(conclusion);
    assert.deepEqual(conclusion.report.story.previously, ['Driver 2 is reeling in Driver 1.']);
  });

  test('a disabled category finds nothing', () => {
    const off = parseReporterSettings({ categories: { battles: { enabled: false } } });
    const desk = newDesk();
    observeRace(desk, input(fakeTracker(), [{ type: 'battle', phase: 'closing', aheadIdx: 1, ahead: 'Driver 1', behindIdx: 2, behind: 'Driver 2', position: 2, gap: 2.4, closingPerLap: 0.5 }], 1_000_000, { settings: off }));
    assert.equal(desk.pending.filter((p) => p.report.category === 'battles').length, 0);
  });

  test('restart after a caution', () => {
    const desk = newDesk();
    const tracker = fakeTracker();
    observeRace(desk, input(tracker, [{ type: 'flag', flag: 'caution' }], 1_000_000));
    observeRace(desk, input(tracker, [{ type: 'flag', flag: 'green' }], 1_180_000));
    const r = desk.pending.find((p) => p.report.trigger === 'restart');
    assert.ok(r);
    assert.equal(r.report.facts.cautionMinutes, 3);
  });
});

describe('gate', () => {
  const base = { settings, category: 'pitStrategy', priority: 2, lastMajorAt: 0, frequencyScale: 1 };
  test('on-track action holds medium reports, not high ones', () => {
    const desk = newDesk();
    desk.lastActionAt = 1_000_000;
    assert.deepEqual(reporterGate(desk, { ...base, now: 1_010_000 }), { ok: false, reason: 'onTrackAction' });
    assert.deepEqual(reporterGate(desk, { ...base, now: 1_010_000, priority: 1 }), { ok: true });
    assert.deepEqual(reporterGate(desk, { ...base, now: 1_000_000 + DESK_CONFIG.actionHoldMs + 1 }), { ok: true });
  });
  test('interval, cooldown, budget and category', () => {
    const desk = newDesk();
    desk.lastReportAt = 1_000_000;
    assert.equal(reporterGate(desk, { ...base, now: 1_030_000 }).reason, 'interval');
    desk.lastReportAt = 0;
    desk.lastByCategory.pitStrategy = 1_000_000;
    assert.equal(reporterGate(desk, { ...base, now: 1_030_000 }).reason, 'cooldown');
    desk.lastByCategory = {};
    desk.aiCalls = Array.from({ length: settings.aiBudget }, (_, i) => 1_000_000 + i);
    assert.equal(reporterGate(desk, { ...base, now: 1_030_000 }).reason, 'budget');
    desk.aiCalls = [];
    const off = parseReporterSettings({ categories: { pitStrategy: { enabled: false } } });
    assert.equal(reporterGate(desk, { ...base, settings: off, now: 1_030_000 }).reason, 'categoryOff');
  });
  test('speaking shares hold the reporter back when it has said more than its share', () => {
    const desk = newDesk();
    const now = 5_000_000;
    desk.spoken = [
      { speaker: 'lead', ms: 30_000, at: now - 60_000 },
      { speaker: 'reporter', ms: 40_000, at: now - 50_000 },
    ];
    const shares = speakingShares(desk, now);
    assert.ok(shares.reporter > 0.5);
    assert.equal(reporterGate(desk, { ...base, now }).reason, 'share');
  });
  test('candidates are ready best first, the rest held with a reason', () => {
    const desk = newDesk();
    const tracker = fakeTracker({ 1: { lastPitSeconds: 40 }, 2: { lastPitSeconds: 42 }, 3: { lastPitSeconds: 41 } });
    observeRace(desk, input(tracker, [{ type: 'pitStop', phase: 'out', idx: 4, driver: 'Driver 4', position: 6, positionBefore: 5, seconds: 60 }], 1_000_000));
    const { ready } = reportCandidates(desk, { now: 1_000_000, settings, lastMajorAt: 0, frequencyScale: 1 });
    assert.ok(ready.length >= 1);
    assert.equal(ready[0].report.trigger, 'longPitStop');
  });
});

describe('vocabulary', () => {
  const seed = seedReporterVocabulary();
  test('every category is seeded, ids unique, no numbers', () => {
    for (const c of VOCAB_CATEGORIES) assert.ok(seed.some((p) => p.category === c), c);
    assert.equal(new Set(seed.map((p) => p.id)).size, seed.length);
    for (const p of seed) assert.ok(!/\d/.test(p.phrase), p.phrase);
  });
  test('pickPhrases offers its category first and skips phrases in their cooldown', () => {
    const recent = new Map();
    const first = pickPhrases(seed, { category: 'fuel', handover: true, reply: false, recent, now: 1000, cooldownMs: 60_000, count: 6, seed: 'a' });
    assert.equal(first.length, 6);
    assert.equal(first[0].category, 'fuel');
    for (const p of first) recent.set(p.id, 1000);
    const second = pickPhrases(seed, { category: 'fuel', handover: true, reply: false, recent, now: 2000, cooldownMs: 60_000, count: 6, seed: 'b' });
    for (const p of second) assert.ok(!first.some((f) => f.id === p.id));
    assert.deepEqual(pickPhrases(seed, { category: 'fuel', handover: false, reply: false, recent, now: 0, cooldownMs: 0, count: 0, seed: 'c' }), []);
  });
  test('repeated phrases', () => {
    assert.deepEqual(repeatedPhrases([{ phrase: 'a' }, { phrase: 'a' }, { phrase: 'a' }, { phrase: 'b' }], 3), [{ phrase: 'a', count: 3 }]);
  });
});

describe('prompt and formats', () => {
  test('the prompt carries the accuracy rules, the phrases and the producer direction', () => {
    const p = reporterPrompt({ ...settings, systemPrompt: 'Mention the pit crews.' }, ['the pit window is open'], 'Trackside Reporter');
    assert.match(p, /Never invent team radio/);
    assert.match(p, /the pit window is open/);
    assert.match(p, /<reporter_direction>Mention the pit crews\.<\/reporter_direction>/);
    assert.doesNotMatch(reporterPrompt(settings, [], 'X'), /reporter_direction/);
  });
  test('joinFormat adds the reporter to the announcers’ formats', () => {
    assert.equal(joinFormat('lead', ['lead', 'color', 'reporter']), 'leadReporter');
    assert.equal(joinFormat('leadColor', ['lead', 'color', 'reporter']), 'leadReporterColor');
  });
});

describe('Testing Lab and Admin text', () => {
  test('14 scenarios with unique ids, each named in the Admin text', () => {
    assert.equal(REPORTER_SCENARIOS.length, 14);
    const ids = REPORTER_SCENARIOS.map((s) => s.id);
    assert.equal(new Set(ids).size, 14);
    for (const id of ids) assert.ok(reporterAdminEn.lab.scenarios[id], id);
    for (const s of REPORTER_SCENARIOS) assert.ok(REPORT_CATEGORIES.includes(s.report.category));
  });
  test('every trigger has a name in the Admin text', () => {
    for (const t of REPORT_TRIGGERS) assert.ok(reporterAdminEn.triggers.names[t.id], t.id);
  });
  const shape = (o) => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, shape(v)])) : typeof o);
  const placeholders = (o, path = '') =>
    o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => placeholders(v, `${path}.${k}`)) : [[path, [...String(o).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')]];
  for (const [lang, text] of Object.entries({ pt: reporterAdminPt, es: reporterAdminEs, de: reporterAdminDe, fr: reporterAdminFr, it: reporterAdminIt })) {
    test(`${lang} has the English shape and placeholders`, () => {
      assert.deepEqual(shape(text), shape(reporterAdminEn));
      assert.deepEqual(placeholders(text), placeholders(reporterAdminEn));
    });
  }
});
