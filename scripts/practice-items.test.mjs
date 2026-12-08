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
