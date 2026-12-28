import { test } from 'node:test';
import assert from 'node:assert/strict';
import { practiceAreasFor, practiceProblem, checkedPractice, practiceSentences } from '../src/lib/practiceItems.ts';

test('selects two distinct largest losses, ignoring invalid measurements and duplicate areas', () => {
  assert.deepEqual(practiceAreasFor([
    { name: 'T1', secondsDiff: 0.3 }, { name: 'T2', secondsDiff: 1.2 },
    { name: 'T3', secondsDiff: -0.1 }, { name: 't2', secondsDiff: 0.9 },
    { name: 'T4', secondsDiff: NaN },
  ]), ['T2', 'T1']);
});
test('selects smallest advantages when all areas beat the target, and handles fewer than two', () => {
  assert.deepEqual(practiceAreasFor([{ name: 'T1', secondsDiff: -1 }, { name: 'T2', secondsDiff: -0.2 }, { name: 'T3', secondsDiff: -0.5 }]), ['T2', 'T3']);
  assert.deepEqual(practiceAreasFor([{ name: 'T1', secondsDiff: 0 }]), ['T1']);
  assert.deepEqual(practiceAreasFor([]), []);
});
test('exactly two sentences preserve decimals and units in each supported language', () => {
  const texts = {
    en: 'Release the brake 0.4 s more gradually. Practice this for three laps.',
    pt: 'Solte o freio 0,4 s mais gradualmente. Pratique isso por três voltas.',
    es: 'Suelta el freno 0,4 s más progresivamente. Practica esto durante tres vueltas.',
    de: 'Löse die Bremse 0,4 s langsamer. Übe das drei Runden lang.',
    fr: 'Relâchez le frein sur 0,4 s de plus. Répétez cet exercice pendant trois tours.',
    it: 'Rilascia il freno più gradualmente per 0,4 s. Ripeti per tre giri.',
  };
  for (const [language, text] of Object.entries(texts)) {
    assert.equal(practiceSentences(text, language).length, 2);
    assert.equal(practiceProblem([{ area: 'T1', text }], ['T1'], language), '');
  }
});
test('rejects missing, extra, repeated, wrong-order and unknown areas instead of mislabelling advice', () => {
  const text = 'Release the brake smoothly. Repeat for three laps.';
  const good = [{ area: 'T1', text }, { area: 'T2', text }];
  assert.deepEqual(checkedPractice(good, ['T1', 'T2']), good);
  for (const bad of [undefined, [], good.slice(0, 1), [...good, good[0]], [good[0], good[0]], [...good].reverse(), [{ area: 'T9', text }, good[1]]]) {
    assert.ok(practiceProblem(bad, ['T1', 'T2']));
    assert.throws(() => checkedPractice(bad, ['T1', 'T2']));
  }
});
test('rejects one or three sentences and incomplete final sentences, including after a safety filter', () => {
  for (const text of ['Brake earlier.', 'Brake earlier. Practice this. Check your times.', 'Brake earlier. Then practice']) {
    assert.ok(practiceProblem([{ area: 'T1', text }], ['T1']));
  }
});

import { targetBriefing, weatherBriefing, targetGains } from '../src/lib/targetBriefing.ts';

test('pit exit compares only significant known readings in the preferred units', () => {
  const target = { airTempC: 20.556, humidityPct: 50 };
  const compare = (params, metric = false) => weatherBriefing('en', metric, target, new URLSearchParams(params));
  assert.deepEqual(compare('airC=22.778&humidityPct=65'), [
    'Compared with your target lap: Air temperature 73 degrees, 4 degrees warmer. Humidity 15 percentage points higher.',
  ]);
  assert.deepEqual(compare('airC=21&humidityPct=59&wind=30'), []);
  assert.deepEqual(compare(''), []);
  assert.match(compare('airC=17', true)[0], /17 degrees, 4 degrees cooler/);
  assert.match(compare('humidityPct=40')[0], /10 percentage points lower/);
});

test('debrief reports gains against the target independently for the lap and each area', () => {
  const laps = [{ id: 'Lap 1', lapTime: 80 }, { id: 'Lap 2', lapTime: 79 }];
  const runs = [{ lap: 'Lap 1', seconds: 6 }, { lap: 'Lap 2', seconds: 7 }];
  const gains = targetGains('en', 81, laps, [
    { name: 'T1', targetSeconds: 6.2, runs }, { name: 'T2', targetSeconds: 6, runs },
  ]);
  assert.match(gains.headline, /slower by 2.000 s \(Lap 2\)/);
  assert.match(gains.keep[0], /T1 \(Lap 1, −0.200 s\)/);
  assert.doesNotMatch(gains.keep[0], /T2/);
  assert.deepEqual(targetGains('en', 78, laps, []), { headline: '', keep: [] });
});

test('pit exit names only known target differences before weather', () => {
  const params = new URLSearchParams({ car: 'Ferrari 296 GT3', sim: 'acc', airC: '22' });
  const speak = (changes, query = params) => targetBriefing('en', true, query, {
    simulator: 'acc', car: 'Ferrari 296 GT3', track: 'Spa', sameTrack: true, weather: null, ...changes,
  });
  assert.deepEqual(speak({}), []);
  assert.deepEqual(speak({ car: 'FERRARI 296-GT3' }), []);
  assert.deepEqual(speak({ simulator: 'iracing' }), ['Your target lap is from a different simulator.']);
  assert.deepEqual(speak({ sameTrack: false }), ['Your target lap is from Spa.']);
  assert.deepEqual(speak({ car: 'BMW M4 GT3' }), ['Your target lap was in the BMW M4 GT3.']);
  const weather = { airTempC: 18, humidityPct: null };
  assert.deepEqual(speak({ simulator: 'iracing', car: 'BMW M4 GT3', weather }), [
    'Your target lap is from iRacing in the BMW M4 GT3.',
    'Compared with your target lap: Air temperature 22 degrees, 4 degrees warmer.',
  ]);
  assert.deepEqual(speak({ simulator: 'iracing', car: 'BMW M4 GT3', sameTrack: false, weather }),
    ['Your target lap is from iRacing at Spa in the BMW M4 GT3.']);
  assert.deepEqual(speak({ simulator: 'iracing' }, new URLSearchParams()), []);
});

test('the pit briefing never says the area twice', async () => {
  const { withoutLeadingArea } = await import('../src/lib/practiceItems.ts');
  assert.equal(withoutLeadingArea('Turn 3-6', 'Turn 3-6: brake 10 ft later.'), 'Brake 10 ft later.');
  assert.equal(withoutLeadingArea('Turn 3-6', 'turn 3-6, carry more speed.'), 'Carry more speed.');
  assert.equal(withoutLeadingArea('T3', 'T3: T3 — release smoothly.'), 'Release smoothly.');
  assert.equal(withoutLeadingArea('T3', 'T34 is not this area.'), 'T34 is not this area.');
  assert.equal(withoutLeadingArea('Turn 3-6', 'Turn 3-6'), '');
  assert.equal(withoutLeadingArea('Turn 3-6', 'Brake later.'), 'Brake later.');
});
