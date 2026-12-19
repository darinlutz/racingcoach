// The Race Engineer's Target Lap facts (src/lib/engineerTargetLap.ts), no database or AI.
//   node --experimental-transform-types --no-warnings --test scripts/engineer-target-lap.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

const t = await import(new URL('../src/lib/engineerTargetLap.ts', import.meta.url).href);

test('no Target Lap is said plainly', () => {
  const target = t.summarizeTargetLap(null, null, null, ['Road Atlanta'], 'standard');
  assert.equal(target.status, 'none');
  assert.match(t.targetLapFacts(target, 'standard').join(' '), /no Target Lap set/);
});

test('a Target Lap of another track gives no targets', () => {
  const parts = { driver: 'Ann', car: 'BMW M4 GT3', track: 'Spa', lapTime: '02.17.500' };
  const target = t.summarizeTargetLap({ fileName: 'x.csv', csv: '' }, parts, null, ['Road Atlanta (Full Course)'], 'standard');
  assert.equal(target.status, 'otherTrack');
  assert.match(t.targetLapFacts(target, 'standard').join(' '), /of Spa in the BMW M4 GT3 \(2:17\.500\), not this track/);
});

test('a Target Lap of this track is described, with its focus areas and the gap to the best lap', () => {
  const facts = t
    .targetLapFacts(
      {
        status: 'set',
        fileName: 'f.csv',
        driver: 'Ann',
        car: 'BMW M4 GT3',
        track: 'Road Atlanta',
        lapSeconds: 78.5,
        areas: [{ name: 'T1', seconds: 4.321, maxBrakePct: 85, minSpeed: 62, exitSpeed: 88, gear: 3 }],
      },
      'standard',
      79.0
    )
    .join(' ');
  assert.match(facts, /has a Target Lap set, a 1:18\.500 driven by Ann in the BMW M4 GT3 at Road Atlanta/);
  assert.match(facts, /0\.500 s slower than the Target Lap/);
  assert.match(facts, /T1 4\.32 s \(peak brake 85%, minimum 62 mph, exit 88 mph, gear 3 at its slowest\)/);
});

test('nothing is said when the Target Lap was not read', () => {
  assert.deepEqual(t.targetLapFacts(undefined, 'metric'), []);
});
