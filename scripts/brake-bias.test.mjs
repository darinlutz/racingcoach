import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brakeBiasDiffers, brakeBiasKind, formatBrakeBias } from '../src/lib/brakeBiasDisplay.ts';
import { brakingWindowSpans } from '../src/lib/brakingWindow.ts';
import { areaTrace, lapSamplesFromText } from '../src/lib/lapData.ts';

test('front percent and iRacing offset display differently', () => {
  assert.equal(brakeBiasKind(62), 'percent');
  assert.equal(brakeBiasKind(0.4), 'offset');
  assert.equal(brakeBiasKind(-0.2), 'offset');
  assert.equal(formatBrakeBias(62.04, 'en-US'), '62.0%');
  assert.equal(formatBrakeBias(0.4, 'en-US'), '+0.4');
  assert.equal(formatBrakeBias(-0.2, 'en-US'), '−0.2');
  assert.equal(brakeBiasDiffers(62.04, 62.01), false);
  assert.equal(brakeBiasDiffers(62, 61.5), true);
});

test('BrakeBias parses by name, empty stays NaN, and a mid-lap step survives', () => {
  const none = lapSamplesFromText('LapDistPct,Brake,Throttle,Speed\n0.1,0,1,40\n0.2,0,1,40\n');
  assert.ok(none.brakeBiases.every(Number.isNaN));
  const lap = lapSamplesFromText(
    'LapDistPct,Brake,Throttle,Speed,BrakeBias\n0.10,0,1,40,54.0\n0.20,0,1,40,54.0\n0.30,0,1,40,\n0.40,0,1,40,52.5\n0.50,0,1,40,52.5\n'
  );
  assert.deepEqual(lap.brakeBiases, [54, 54, NaN, 52.5, 52.5]);
  const area = areaTrace(lap, 90, 0.1, 0.5);
  assert.equal(area.brakeBiases[0], 54);
  assert.equal(area.brakeBiases.at(-1), 52.5);
  assert.ok(area.brakeBiases.includes(52.5));
});

test('braking window is the union of the laps, with a trail shade', () => {
  const pcts = [0.1, 0.2, 0.3, 0.4, 0.5];
  const brakes = [
    [0, 80, 80, 0, 0],
    [0, 0, 80, 80, 0],
  ];
  const steerings = [
    [0, 0, 20, 0, 0],
    [0, 0, 0, 0, 0],
  ];
  const spans = brakingWindowSpans(pcts, brakes, steerings);
  const brake = spans.filter((s) => s.kind === 'brake');
  const trail = spans.filter((s) => s.kind === 'trail');
  assert.deepEqual(
    brake.map((s) => [s.from, s.to]),
    [
      [0.2, 0.2],
      [0.4, 0.4],
    ]
  );
  assert.deepEqual(
    trail.map((s) => [s.from, s.to]),
    [[0.3, 0.3]]
  );
});
