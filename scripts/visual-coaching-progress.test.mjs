// Visual Coaching's progress, practice and teaching levels (src/lib/visualCoaching/progressRules.ts, Phase 6), and the
// guards around them. npm run test:visual-coaching. Synthetic values only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_LEVEL_BANDS, PRACTICE_PLANS, completionPct, evaluatePractice, gapOf, lessonKeyOf, lessonLevel, levelBandProblems, levelFit,
  levelFor, median, nextLesson, parseLevelBands, spreadOf,
} from '../src/lib/visualCoaching/progressRules.ts';
import { formatGap, formatters } from '../src/lib/visualCoaching/format.ts';
import { generatorPrompt } from '../src/lib/visualCoaching/generatorRules.ts';

const lap = (i, driverValue, referenceValue = 10, extra = {}) => ({
  lapId: i, completedAt: `2026-12-${String(10 + i).padStart(2, '0')}T12:00:00.000Z`, driverValue, referenceValue, conditions: 'comparable', setupChanged: false, ...extra,
});
const plan = { laps: 5, closeShare: 0.5 };

test('lesson keys name a corner lesson by track, car, corner and kind, never the lap', () => {
  const a = lessonKeyOf({ kind: 'template', trackKey: 'PaulRicard GP', car: 'Ferrari 296 GT3', areaIndex: 2, lapId: 11, template: 'trail-braking' });
  const b = lessonKeyOf({ kind: 'template', trackKey: 'paulricard gp', car: 'Ferrari 296 GT3', areaIndex: 2, lapId: 99, template: 'trail-braking' });
  assert.equal(a, b);
  assert.equal(lessonKeyOf({ kind: 'generated', id: 7 }), 'g:7');
});

test('Driver Rating picks the teaching level by the configurable bands; no rating, no level', () => {
  assert.equal(levelFor(null), null);
  assert.equal(levelFor(1.0), 'foundation');
  assert.equal(levelFor(2.9), 'foundation');
  assert.equal(levelFor(3.0), 'developing');
  assert.equal(levelFor(6.9), 'intermediate');
  assert.equal(levelFor(8.4), 'advanced');
  assert.equal(levelFor(8.5), 'expert');
  assert.equal(levelFor(10), 'expert');
  assert.equal(levelFor(4, { ...DEFAULT_LEVEL_BANDS, developing: 4.5, intermediate: 6.0 }), 'foundation');
});

test('level bands must rise from 1.0 with one decimal place', () => {
  assert.deepEqual(levelBandProblems(DEFAULT_LEVEL_BANDS), []);
  assert.ok(levelBandProblems({ ...DEFAULT_LEVEL_BANDS, developing: 6 }).length > 0);
  assert.ok(levelBandProblems({ ...DEFAULT_LEVEL_BANDS, expert: 8.55 }).length > 0);
  assert.ok(levelBandProblems({ ...DEFAULT_LEVEL_BANDS, foundation: 1.5 }).length > 0);
  assert.ok(levelBandProblems({ ...DEFAULT_LEVEL_BANDS, extra: 2 }).length > 0);
  assert.deepEqual(parseLevelBands('nonsense'), DEFAULT_LEVEL_BANDS);
});

test('a lesson is never hidden by level: fit only orders and labels it', () => {
  assert.equal(lessonLevel('trail-braking', 'noTrail'), 'intermediate');
  assert.equal(lessonLevel('steering-comparison', 'corrections'), 'foundation');
  assert.equal(levelFit('intermediate', 'developing'), 'stretch');
  assert.equal(levelFit('advanced', 'foundation'), 'beyond');
  assert.equal(levelFit('foundation', 'expert'), 'review');
  assert.equal(levelFit('developing', null), 'unknown');
  // Higher levels ask for more of the gap, on at least as many laps
  const levels = Object.values(PRACTICE_PLANS);
  for (let i = 1; i < levels.length; i++) {
    assert.ok(levels[i].closeShare > levels[i - 1].closeShare);
    assert.ok(levels[i].laps >= levels[i - 1].laps);
  }
});

test('gaps: time lower, speed higher, the rest closer to the reference', () => {
  assert.equal(gapOf('lower', 12, 11.5), 0.5);
  assert.equal(gapOf('higher', 30, 32), 2);
  assert.equal(gapOf('closer', 8, 10), 2);
  assert.equal(gapOf('closer', 12, 10), 2);
  assert.ok(gapOf('lower', 11, 11.5) < 0);
});

test('medians and spread ignore one wild lap', () => {
  assert.equal(median([1, 2, 100]), 2);
  assert.ok(spreadOf([1, 1.1, 0.9, 1, 50]) < 0.5);
});

test('practice is judged on medians of enough laps, never one lap', () => {
  const baseline = [lap(1, 14), lap(2, 14.2), lap(3, 13.8)];
  // One brilliant lap isn't enough
  const one = evaluatePractice(baseline, [lap(5, 10)], { goal: 'closer', unit: 'm', plan });
  assert.equal(one.verdict, 'collecting');
  assert.equal(one.lapsNeeded, 4);
  // Five laps at the reference: target reached
  const good = evaluatePractice(baseline, [5, 6, 7, 8, 9].map((i) => lap(i, 10.5)), { goal: 'closer', unit: 'm', plan });
  assert.equal(good.verdict, 'achieved');
  assert.equal(good.confidence, 'high');
  assert.equal(good.gapClosedPct, 88);
  // A small improvement within the noise is no change
  const noisy = evaluatePractice(baseline, [5, 6, 7, 8, 9].map((i) => lap(i, 13.7)), { goal: 'closer', unit: 'm', plan });
  assert.equal(noisy.verdict, 'noChange');
  // Further away is said as such
  const worse = evaluatePractice(baseline, [5, 6, 7, 8, 9].map((i) => lap(i, 17)), { goal: 'closer', unit: 'm', plan });
  assert.equal(worse.verdict, 'regressed');
  // Part of the way is improving, not achieved
  const part = evaluatePractice(baseline, [5, 6, 7, 8, 9].map((i) => lap(i, 12.8)), { goal: 'closer', unit: 'm', plan });
  assert.equal(part.verdict, 'improving');
});

test('conditions, setup and a thin baseline lower confidence', () => {
  const baseline = [lap(1, 14), lap(2, 14)];
  const laps = [5, 6, 7, 8, 9].map((i) => lap(i, 10.5, 10, { conditions: 'different', setupChanged: true }));
  const e = evaluatePractice(baseline, laps, { goal: 'closer', unit: 'm', plan });
  assert.equal(e.verdict, 'achieved');
  assert.equal(e.confidence, 'low');
  for (const c of ['conditions', 'setup', 'fewBaselineLaps']) assert.ok(e.caveats.includes(c), c);
});

test('the next lesson: keep practicing, then step up at the same corner, else the biggest loss', () => {
  const cards = [
    { key: 'a', areaIndex: 0, template: 'brake-throttle-comparison', level: 'developing', deltaSeconds: 0.1, completed: false },
    { key: 'b', areaIndex: 0, template: 'trail-braking', level: 'intermediate', deltaSeconds: 0.1, completed: false },
    { key: 'c', areaIndex: 1, template: 'corner-time-loss', level: 'advanced', deltaSeconds: 0.4, completed: false },
    { key: 'd', areaIndex: 2, template: 'steering-comparison', level: 'developing', deltaSeconds: 0.3, completed: true },
  ];
  assert.deepEqual(nextLesson(cards, { areaIndex: 0, template: 'brake-throttle-comparison', verdict: 'improving' }, 'developing'), { key: 'a', reason: 'continue' });
  assert.deepEqual(nextLesson(cards, { areaIndex: 0, template: 'brake-throttle-comparison', verdict: 'achieved' }, 'developing'), { key: 'b', reason: 'achieved' });
  // Without a practice, the driver's level first, completed ones last
  assert.equal(nextLesson(cards, null, 'developing').key, 'a');
  assert.equal(nextLesson(cards, null, 'advanced').key, 'c');
  assert.equal(nextLesson([], null, null), null);
});

test('completion and gap formatting', () => {
  assert.equal(completionPct(45_000, 60_000), 75);
  assert.equal(completionPct(70_000, 60_000), 100);
  assert.equal(completionPct(1000, 0), 0);
  const f = formatters('metric', 'en-US');
  assert.equal(formatGap('s', -0.21, f), '0.21 s');
  assert.equal(formatGap('pct', 0.12, f), '10 %');
  assert.equal(formatGap('position', 7.4, f), '7 m');
});

test('the AI lesson writer is told the teaching level, and never to say it', () => {
  const input = { candidates: [], evidence: [], track: 'Paul Ricard', car: 'Ferrari 296 GT3', area: 'T1', template: null, formatters: formatters('metric', 'en-US'), language: 'en' };
  assert.ok(!generatorPrompt(input).content.includes('teaching level'));
  const prompt = generatorPrompt({ ...input, driverLevel: 'advanced' }).content;
  assert.ok(prompt.includes('teaching level is advanced'));
  assert.ok(prompt.includes('Never mention the level or any rating'));
});

test('Visual Coaching never writes Driver Rating', () => {
  for (const file of ['src/lib/visualCoaching/progressStore.ts', 'src/lib/visualCoaching/progressRules.ts']) {
    const source = readFileSync(file, 'utf8');
    assert.ok(!/(INSERT INTO|UPDATE|DELETE FROM)\s+racingcoach\."(DriverRating|DriverSession|DriverContext|DriverCoaching)/.test(source), file);
    assert.ok(!/rebuildRating|processDriver|saveRatingSettings/.test(source), file);
  }
});

test('Visual Coaching is for Gold members and Admins; a Gold member never reaches the Library or the teaching levels', () => {
  // roles.ts imports without extensions, so it's read rather than run: Visual Coaching follows the Gold rule exactly
  const roles = readFileSync('src/lib/roles.ts', 'utf8');
  assert.match(roles, /export const canUseVisualCoaching = canUseGoldVoices;/);
  assert.match(roles, /canUseGoldVoices = \(user: \{ membershipLevel: string; role: string \}\) =>\s*user\.role === ROLES\.admin \|\| user\.membershipLevel === MEMBERSHIP_LEVEL\.gold;/);
  const guard = readFileSync('src/app/api/visual-coaching/guard.ts', 'utf8');
  assert.match(guard, /canUseVisualCoaching\(user\)/);
  assert.match(readFileSync('src/app/api/visual-coaching/levels/route.ts', 'utf8'), /if \(!ctx\.admin\) return NextResponse\.json\(\{ error: 'Forbidden' \}, \{ status: 403 \}\)/);
  const source = readFileSync('src/lib/visualCoaching/lessonSource.ts', 'utf8');
  assert.match(source, /listCoachingReferences/);
  assert.match(source, /readCoachingReferenceCsv/);
  assert.doesNotMatch(source, /readReferenceFile|getReference\(/, 'never the Library’s own readers');
  const store = readFileSync('src/lib/expertReferences/store.ts', 'utf8');
  assert.match(store, /const coachingWhere = \(viewer: Viewer\) => \(isAdmin\(viewer\.role\) \? VISIBLE : `\(\$\{PUBLIC_LAP\}/);
});

test('the new routes are Gold members and Admins only and read the driver from the session', () => {
  for (const file of [
    'src/app/api/visual-coaching/progress/route.ts', 'src/app/api/visual-coaching/saved/route.ts', 'src/app/api/visual-coaching/practice/route.ts',
    'src/app/api/visual-coaching/practice/[id]/route.ts', 'src/app/api/visual-coaching/levels/route.ts',
  ]) {
    const source = readFileSync(file, 'utf8');
    assert.ok(source.includes('visualCoachingViewer()'), file);
    assert.ok(!/request\.(json|formData|text|arrayBuffer)\(/.test(source), file);
    assert.ok(!/userId['"]?\s*:\s*body|body\??\.userId/.test(source), file);
  }
});

test('progress and practice tables cascade with the account and are in the privacy inventory, export and erasure', () => {
  const schema = readFileSync('src/lib/visualLessonSchema.ts', 'utf8');
  for (const table of ['VisualLessonProgress', 'VisualCoachingPractice']) {
    const block = schema.slice(schema.indexOf(`"${table}" (`));
    assert.ok(/user_id INTEGER NOT NULL REFERENCES racingcoach\."Users"\(id\) ON DELETE CASCADE/.test(block.slice(0, 400)), table);
    for (const file of ['src/lib/personalDataInventory.ts', 'src/lib/personalDataExport.ts', 'src/lib/dataErasure.ts']) {
      assert.ok(readFileSync(file, 'utf8').includes(table), `${table} in ${file}`);
    }
  }
  assert.ok(readFileSync('src/lib/privacyJobs.ts', 'utf8').includes('purgeVisualCoachingProgress'));
});
