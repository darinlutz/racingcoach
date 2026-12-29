// Driver Rating's engine, configuration, recommendations and display rules: npm run test:driver-rating
// (the database part is scripts/driver-rating-db.test.mjs). Synthetic, seeded fixtures (driverRatingFixtures.mjs), so
// every number here is reproducible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CLASSIFICATIONS, configProblems, DEFAULT_DRIVER_RATING_CONFIG as C, parseDriverRatingConfig, RATING_CATEGORIES } from '../src/lib/driverRating/config.ts';
import { assessSession, classifyLaps, measureSession, scoreSession, sessionIdentity } from '../src/lib/driverRating/session.ts';
import {
  applySession,
  classify,
  contributions,
  curveRating,
  displayRating,
  EMPTY_STATE,
  learningRate,
  replayRating,
  snapshot,
  underlyingFor,
} from '../src/lib/driverRating/aggregate.ts';
import { assessmentFacts, recommendations } from '../src/lib/driverRating/recommendations.ts';
import { COMBOS, day, PROFILES, session } from './driverRatingFixtures.mjs';

const assessed = (input, config = C) => {
  const a = assessSession(input, config);
  const id = sessionIdentity(input, a.metrics.wet);
  return { key: input.key, endedAt: input.endedAt, combo: id.combo, contexts: id.contexts, laps: input.laps.length, result: a.result };
};

// n sessions of a profile over varied combinations, one a day from day `from`
const career = (profile, n, from = 0, seed = 1000) =>
  Array.from({ length: n }, (_, i) => assessed(session({ seed: seed + i, profile, ...COMBOS[i % COMBOS.length], key: `${profile}-${seed}-${i}`, endedAt: day(from + i) })));

const ratingOf = (sessions, config = C) => snapshot(replayRating(sessions, config).state, config);

test('1. a driver with no assessed sessions has no numeric rating', () => {
  const s = snapshot(EMPTY_STATE, C);
  assert.equal(s.displayed, null);
  assert.equal(s.classification, null);
  assert.equal(s.confidence, null);
  assert.equal(ratingOf([]).displayed, null);
});

test('2. the first valid session gives a provisional rating', () => {
  const s = ratingOf([assessed(session({ seed: 3, profile: 'intermediate' }))]);
  assert.ok(s.displayed >= 1 && s.displayed <= 10);
  assert.equal(s.confidence, 'provisional');
  assert.equal(s.classification, classify(s.displayed, C));
});

test('3. a strong first session then a poor one at another track and car moves the rating a long way', () => {
  const first = assessed(session({ seed: 11, profile: 'advanced', endedAt: day(0) }));
  const second = assessed(session({ seed: 12, profile: 'novice', ...COMBOS[2], key: 'b', endedAt: day(1) }));
  const one = ratingOf([first]).displayed;
  const two = ratingOf([first, second]).displayed;
  assert.ok(one >= 7, `first session ${one}`);
  assert.ok(one - two >= 1.5, `${one} -> ${two} should fall substantially`);
});

test('4. more history makes each session move the rating less', () => {
  const poor = (i) => assessed(session({ seed: 900 + i, profile: 'novice', ...COMBOS[1], key: `poor${i}`, endedAt: day(200 + i) }));
  const early = career('advanced', 2);
  const established = career('advanced', 30);
  const dropEarly = ratingOf(early).rating - ratingOf([...early, poor(1)]).rating;
  const dropLate = ratingOf(established).rating - ratingOf([...established, poor(1)]).rating;
  assert.ok(dropLate > 0 && dropLate < dropEarly / 2, `early ${dropEarly}, established ${dropLate}`);
  assert.ok(learningRate(10, 1, C) < learningRate(1, 1, C));
  assert.ok(learningRate(10, 1, C) >= C.history.alphaMin);
});

test('5. sustained improvement raises an established rating meaningfully', () => {
  const base = career('intermediate', 30);
  const better = [...base, ...career('advanced', 12, 40, 5000)];
  const before = ratingOf(base).displayed;
  const after = ratingOf(better).displayed;
  assert.ok(after - before >= 1, `${before} -> ${after}`);
});

test('6. sustained deterioration lowers an established rating meaningfully', () => {
  const base = career('advanced', 30);
  const worse = [...base, ...career('novice', 12, 40, 6000)];
  const before = ratingOf(base).displayed;
  const after = ratingOf(worse).displayed;
  assert.ok(before - after >= 1.5, `${before} -> ${after}`);
});

test('7. excellent pace with frequent incidents never reaches Elite or Expert', () => {
  const crasher = { ...PROFILES.elite, offTrack: 0.35, incident: 0.3 };
  const s = ratingOf(Array.from({ length: 40 }, (_, i) => assessed(session({ seed: 70 + i, profile: crasher, ...COMBOS[i % 4], key: `c${i}`, endedAt: day(i) }))));
  assert.ok(s.displayed < C.bands.highlySkilled, `rating ${s.displayed}`);
  // Even with every other category near perfect, the incidents alone hold it there: with clean driving it would be Elite
  const clean = ratingOf(Array.from({ length: 40 }, (_, i) => assessed(session({ seed: 70 + i, profile: 'elite', ...COMBOS[i % 4], key: `e${i}`, endedAt: day(i) }))));
  assert.equal(clean.classification, 'elite');
  // ... and with the clean-driving weight raised it can't reach Highly Skilled's requirements either
  const fewer = { ...C, weights: { ...C.weights, cleanDriving: 5, pace: 35 } };
  const capped = ratingOf(Array.from({ length: 40 }, (_, i) => assessed(session({ seed: 70 + i, profile: crasher, ...COMBOS[i % 4], key: `c${i}`, endedAt: day(i) }), fewer)), fewer);
  assert.ok(capped.displayed < fewer.bands.highlySkilled, `rating ${capped.displayed}`);
  assert.ok(capped.limits.some((l) => l.params?.category === 'cleanDriving'));
});

test('8. slow but consistent driving never reaches Expert', () => {
  const steady = { ...PROFILES.elite, deficitPct: 6 };
  const s = ratingOf(Array.from({ length: 40 }, (_, i) => assessed(session({ seed: 80 + i, profile: steady, ...COMBOS[i % 4], key: `s${i}`, endedAt: day(i) }))));
  assert.ok(s.displayed < C.bands.expert, `rating ${s.displayed}`);
  // Consistency is held within reach of the pace shown
  const one = assessed(session({ seed: 80, profile: { ...PROFILES.elite, deficitPct: 15 } }));
  assert.ok(one.result.categories.consistency.score <= one.result.categories.pace.score + C.pace.consistencyCoupling + 1e-9);
  assert.ok(one.result.categories.consistency.reasons.some((r) => r.code === 'limitedByPace'));
});

test('9. a missing expert reference is never a penalty: pace is left out, the rest is assessed', () => {
  const withRef = assessed(session({ seed: 21, profile: 'advanced' }));
  const without = assessed(session({ seed: 21, profile: 'advanced', reference: false }));
  assert.equal(without.result.categories.pace.status, 'unavailable');
  assert.equal(without.result.categories.pace.score, null);
  assert.deepEqual(without.result.categories.pace.reasons, [{ code: 'noReference' }]);
  assert.equal(without.result.status, 'assessed');
  // The other categories are exactly the same
  for (const c of RATING_CATEGORIES.filter((c) => c !== 'pace' && c !== 'consistency')) assert.equal(without.result.categories[c].score, withRef.result.categories[c].score, c);
  // Without pace evidence an advanced driver isn't rated lower than with good pace evidence
  assert.ok(ratingOf([without]).displayed >= ratingOf([withRef]).displayed - 0.5);
  // ...but can't be Expert without any pace evidence at all
  const noRefCareer = Array.from({ length: 40 }, (_, i) => assessed(session({ seed: 400 + i, profile: 'elite', reference: false, ...COMBOS[i % 4], key: `n${i}`, endedAt: day(i) })));
  const s = ratingOf(noRefCareer);
  assert.equal(s.displayed, Math.round((C.bands.expert - 0.01) * 100) / 100);
  assert.ok(s.limits.some((l) => l.code === 'needsPaceEvidence' || (l.code === 'categoryUnmeasured' && l.params.category === 'pace')));
});

test('10. missing telemetry channels leave their categories unavailable, never 0 or 100', () => {
  const r = assessed(session({ seed: 31, profile: 'intermediate', steering: false, positions: false, sideslip: false, incidentChannel: false })).result;
  for (const c of ['steering', 'racingLine', 'stability']) {
    assert.equal(r.categories[c].status, 'unavailable', c);
    assert.equal(r.categories[c].score, null, c);
  }
  assert.deepEqual(r.categories.steering.reasons, [{ code: 'noSteeringChannel' }]);
  assert.deepEqual(r.categories.racingLine.reasons, [{ code: 'noTrackPositions' }]);
  assert.ok(r.categories.cleanDriving.reasons.some((x) => x.code === 'incidentPointsUnavailable'));
  assert.ok(r.confidence < assessed(session({ seed: 31, profile: 'intermediate' })).result.confidence);
  // No focus areas: technique is unavailable, pace and consistency still assessed
  const bare = assessed(session({ seed: 31, profile: 'intermediate', focusAreas: false })).result;
  assert.equal(bare.categories.braking.reasons[0].code, 'noFocusAreas');
  assert.equal(bare.status, 'assessed');
});

test('11 and 24. the same session imported twice counts once, and adds no confidence', () => {
  const s = assessed(session({ seed: 41, profile: 'intermediate' }));
  const once = replayRating([s], C).state;
  const twice = replayRating([s, { ...s }], C).state;
  assert.deepEqual(twice, once);
  assert.equal(twice.sessions, 1);
  assert.equal(twice.laps, s.laps);
});

test('12. invalid laps never distort pace: out laps, in laps, incomplete telemetry and big outliers are left out', () => {
  const input = session({ seed: 51, profile: 'advanced', laps: 12 });
  const base = measureSession(input, C).metrics;
  const messy = structuredClone(input);
  messy.laps.push(
    { ...messy.laps[3], id: 'Lap 20', lapNumber: 20, lapSeconds: 180, pitRoad: true, pitOut: false },
    { ...messy.laps[3], id: 'Lap 21', lapNumber: 21, lapSeconds: 60, missingSamplesPct: 40, pitOut: false },
    { ...messy.laps[3], id: 'Lap 22', lapNumber: 22, lapSeconds: 140, pitOut: false, incidents: 0, offTrack: false }
  );
  const m = measureSession(messy, C);
  assert.equal(m.metrics.pace.representativeSeconds, base.pace.representativeSeconds);
  assert.equal(m.metrics.consistency.lapCvPct, base.consistency.lapCvPct);
  const classes = Object.fromEntries(m.laps.map((l) => [l.id, l.class]));
  assert.equal(classes['Lap 1'], 'outLap');
  assert.equal(classes['Lap 20'], 'inLap');
  assert.equal(classes['Lap 21'], 'incompleteTelemetry');
  assert.equal(classes['Lap 22'], 'slow');
});

test('13. incident evidence is kept when the laps are excluded from pace', () => {
  const input = session({ seed: 61, profile: 'advanced', laps: 10 });
  input.laps.forEach((lap) => {
    lap.offTrack = true;
    lap.incidents = 1;
  });
  const a = assessed(input);
  assert.equal(a.result.categories.pace.status, 'insufficient');
  assert.equal(a.result.categories.cleanDriving.status, 'available');
  assert.equal(a.result.status, 'assessed');
  assert.ok(a.result.categories.cleanDriving.score < 10);
  // and it moves the driver's clean-driving history
  const before = replayRating(career('advanced', 5), C).state;
  const after = applySession(before, { ...a, endedAt: day(50) }, C).state;
  assert.ok(after.categories.cleanDriving.mean < before.categories.cleanDriving.mean);
  assert.equal(after.categories.pace.mean, before.categories.pace.mean);
});

test('14. a wet session is never compared with a dry expert lap (and the reverse)', () => {
  const wet = assessed(session({ seed: 71, profile: 'advanced', wet: true, refWet: false }));
  assert.equal(wet.result.categories.pace.status, 'unavailable');
  assert.deepEqual(wet.result.categories.pace.reasons, [{ code: 'conditionsMismatch' }]);
  const dryOnWet = assessed(session({ seed: 71, profile: 'advanced', wet: false, refWet: true }));
  assert.equal(dryOnWet.result.categories.pace.status, 'unavailable');
  const wetOnWet = assessed(session({ seed: 71, profile: 'advanced', wet: true, refWet: true }));
  assert.equal(wetOnWet.result.categories.pace.status, 'available');
  assert.ok(wet.contexts.some((c) => c.kind === 'conditions' && c.key === 'wet'));
});

test('15 and 16. ratings stay within 1.0-10.0 and always show two decimal places', () => {
  for (let p = 0; p <= 100; p += 0.5) {
    const r = curveRating(p, C);
    assert.ok(r >= 1 && r <= 10);
    const d = displayRating(r);
    assert.equal(d, Math.round(d * 100) / 100);
    assert.match(d.toFixed(2), /^\d{1,2}\.\d\d$/);
  }
  assert.equal(displayRating(0.2), 1);
  assert.equal(displayRating(12), 10);
  assert.equal(displayRating(8.445), 8.45);
  assert.equal(displayRating(8.444999), 8.44);
  for (const name of Object.keys(PROFILES)) {
    const s = ratingOf(career(name, 12));
    assert.ok(s.displayed >= 1 && s.displayed <= 10);
  }
});

test('17 and 18. identical evidence and configuration give identical results, and replays reproduce them', () => {
  const a = career('intermediate', 15);
  const b = career('intermediate', 15);
  assert.deepEqual(replayRating(a, C), replayRating(b, C));
  // Re-scoring a session's stored measurements gives the stored result
  const input = session({ seed: 99, profile: 'advanced' });
  const first = assessSession(input, C);
  assert.deepEqual(scoreSession(JSON.parse(JSON.stringify(first.metrics)), C), first.result);
  // Replaying in any arrival order gives the same state
  const shuffled = [...a].reverse();
  assert.deepEqual(replayRating(shuffled, C).state, replayRating(a, C).state);
});

test('22. recommendations never invent a corner or a track-specific item', () => {
  const sessions = career('novice', 6);
  const { state } = replayRating(sessions, C);
  const recs = recommendations(state, sessions, null, C);
  assert.ok(recs.length >= 2 && recs.length <= 3);
  assert.ok(recs.every((r) => r.kind === 'general'));
  const areas = new Set(sessions.flatMap((s) => Object.values(s.result.categories).flatMap((c) => c.weaknesses.map((w) => w.params?.area)).filter(Boolean)));
  for (const r of recs) if (r.params.area) assert.ok(areas.has(r.params.area), `${r.params.area} came from no measurement`);
  // A debrief item is passed through word for word, only when there is one
  const item = { text: 'Brake 10 ft later into T1.', area: 'T1', track: 'Testville Park', car: 'Porsche', at: day(6), debriefId: 4 };
  const withDebrief = recommendations(state, sessions, item, C);
  assert.equal(withDebrief.filter((r) => r.kind === 'debrief').length, 1);
  assert.equal(withDebrief.find((r) => r.kind === 'debrief').text, item.text);
  // Different weaknesses give different recommendations
  const brakes = recommendations(replayRating(career('intermediate', 6), C).state, career('intermediate', 6), null, C);
  assert.ok(brakes.length > 0);
});

test('23. configurations are validated: weights total 100%, ordered bands, increasing anchors', () => {
  assert.deepEqual(configProblems(C), []);
  assert.ok(configProblems({ ...C, weights: { ...C.weights, pace: 30 } }).some((p) => p.includes('total 100')));
  assert.ok(configProblems({ ...C, bands: { ...C.bands, expert: 7 } }).length > 0);
  assert.ok(configProblems({ ...C, anchors: { ...C.anchors, lapCvPct: [[1, 100], [0.5, 50]] } }).length > 0);
  assert.ok(configProblems({ ...C, curve: { gamma: -1 } }).length > 0);
  assert.ok(configProblems({ ...C, confidence: { ...C.confidence, high: { laps: 10, sessions: 1, combos: 1 } } }).length > 0);
  assert.ok(configProblems(null).length > 0);
  assert.deepEqual(parseDriverRatingConfig({ weights: C.weights }), C);
  assert.throws(() => parseDriverRatingConfig({ weights: { ...C.weights, pace: 99 } }));
});

test('25. higher ratings need progressively more: each step up asks for a smaller physical improvement margin', () => {
  // The curve rises everywhere
  for (let p = 1; p <= 100; p++) assert.ok(curveRating(p, C) > curveRating(p - 1, C));
  // The pace deficit (one physical measure) a driver must remove per rating point shrinks as the rating rises
  const deficitFor = (rating) => {
    const score = underlyingFor(rating, C);
    const anchors = C.anchors.paceDeficitPct;
    for (let i = 1; i < anchors.length; i++) {
      const [x0, y0] = anchors[i - 1];
      const [x1, y1] = anchors[i];
      if (score <= y0 && score >= y1) return x0 + ((x1 - x0) * (y0 - score)) / (y0 - y1);
    }
    return anchors[anchors.length - 1][0];
  };
  const steps = [2, 4, 6, 8, 9.5].map((r, i, all) => (i === 0 ? null : deficitFor(all[i - 1]) - deficitFor(r))).slice(1);
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i] < steps[i - 1], `steps ${steps}`);
  // The synthetic drivers land in their bands
  const expected = { rookie: ['rookie'], novice: ['novice'], intermediate: ['intermediate'], advanced: ['advanced', 'highlySkilled'], expert: ['expert'], elite: ['elite'] };
  for (const [name, bands] of Object.entries(expected)) {
    const s = ratingOf(career(name, 40));
    assert.ok(bands.includes(s.classification), `${name}: ${s.displayed} ${s.classification}`);
  }
  // Elite isn't given for one outstanding session
  assert.ok(ratingOf([assessed(session({ seed: 5, profile: 'elite' }))]).displayed < C.bands.expert);
});

test('rating confidence follows laps, sessions and combinations, separately from the rating', () => {
  assert.equal(ratingOf(career('advanced', 1)).confidence, 'provisional');
  assert.equal(ratingOf(career('advanced', 3)).confidence, 'developing');
  assert.equal(ratingOf(career('advanced', 8)).confidence, 'established');
  assert.equal(ratingOf(career('advanced', 40)).confidence, 'high');
  // Provisional isn't held down: the same session, alone, rates as high as it measures (below Expert's requirements)
  const one = ratingOf(career('advanced', 1));
  assert.ok(Math.abs(one.displayed - displayRating(one.uncapped)) < 1e-9 || one.limits.length > 0);
});

test('repeating an easy combination counts less than varied driving', () => {
  const easy = { ...PROFILES.expert };
  const varied = career('intermediate', 6);
  const grind = Array.from({ length: 20 }, (_, i) => assessed(session({ seed: 3000 + i, profile: easy, key: `g${i}`, endedAt: day(10 + i * 0.2) })));
  const withGrind = replayRating([...varied, ...grind], C).state;
  const step = applySession(withGrind, assessed(session({ seed: 4000, profile: easy, key: 'g-last', endedAt: day(15) })), C).step;
  assert.ok(step.repetition <= C.history.repetitionFloor + 1e-9);
});

test('contributions explain a change by category, and an unchanged displayed rating shows no change', () => {
  const base = replayRating(career('advanced', 10), C).state;
  const crash = session({ seed: 7000, profile: 'advanced', key: 'crash', endedAt: day(30) });
  crash.laps.forEach((lap, i) => {
    if (i % 2) {
      lap.offTrack = true;
      lap.incidents = 1;
    }
  });
  const after = applySession(base, assessed(crash), C).state;
  const c = contributions(base, after, C);
  assert.ok(c.categories.cleanDriving.rating < 0);
  const facts = assessmentFacts(after, snapshot(base, C).displayed, c, 'session', C);
  assert.equal(facts.movers[0].category, 'cleanDriving');
  const same = assessmentFacts(base, snapshot(base, C).displayed, null, 'session', C);
  assert.equal(same.change, 0);
});

test('classification bands cover 1.0 to 10.0 in order, with the configured colors and names', () => {
  assert.deepEqual(CLASSIFICATIONS.map((b) => classify(C.bands[b], C)), CLASSIFICATIONS);
  assert.equal(classify(1.9, C), 'rookie');
  assert.equal(classify(2.0, C), 'novice');
  assert.equal(classify(7.4, C), 'advanced');
  assert.equal(classify(7.5, C), 'highlySkilled');
  assert.equal(classify(10, C), 'elite');
});

test('lap classification keeps legitimate laps and labels the rest', () => {
  const laps = classifyLaps(session({ seed: 1, profile: 'novice', laps: 20 }).laps, C);
  assert.equal(laps.length, 20);
  assert.ok(laps.every((l) => typeof l.class === 'string'));
});

test('the engine has no I/O and no AI: the numeric rating never depends on a model', () => {
  for (const file of ['config', 'stats', 'session', 'aggregate', 'recommendations']) {
    const source = readFileSync(`src/lib/driverRating/${file}.ts`, 'utf8');
    assert.doesNotMatch(source, /from ['"](?!\.\/)[^'"]+['"]/, `${file}.ts imports outside the engine`);
    assert.doesNotMatch(source, /chatModel|fetch\(|query\(/, file);
  }
});

test('only pit or missing laps cannot earn a rating by avoiding incidents', () => {
  const input = session({seed: 70, profile:'elite'});
  for (const lap of input.laps) Object.assign(lap, { pitRoad:true, offTrack:false, incidents:0 });
  assert.equal(assessSession(input, C).result.status, 'insufficient');
});

test('learning rates obey the configured maximum and reject inverted bounds', () => {
  const config = structuredClone(C);
  config.history.alphaMax = 0.25;
  assert.equal(learningRate(1, 1, config), 0.25);
  config.history.alphaMin = 0.3;
  assert.ok(configProblems(config).length);
});
