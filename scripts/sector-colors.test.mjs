// The recorded laps' sector box colors (src/lib/sectorColors.ts): npm run test:lap-events

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sectorColors } from '../src/lib/sectorColors.ts';

test('the first lap is green, or purple where it is the stint best', () => {
  const colors = sectorColors([
    [30.1, 40.2, 50.3],
    [30.5, 40.0, 50.0],
  ]);
  assert.deepEqual(colors[0], ['purple', 'green', 'green']);
  assert.deepEqual(colors[1], ['grey', 'purple', 'purple']);
});

test('a later lap is green only when faster than the lap before', () => {
  const colors = sectorColors([
    [31, 41],
    [32, 40.5],
    [31.5, 40.8],
    [30, 40.9],
  ]);
  assert.deepEqual(colors, [
    ['green', 'green'],
    ['grey', 'purple'],
    ['green', 'grey'],
    ['purple', 'grey'],
  ]);
});

test('missing sectors and laps without sector times', () => {
  const colors = sectorColors([[null, 20, 25], null, [15, 21, 24], [14, null]]);
  assert.deepEqual(colors, [
    ['none', 'purple', 'green'],
    ['none', 'none', 'none'],
    ['green', 'green', 'purple'], // no time the lap before: green
    ['purple', 'none', 'none'],
  ]);
  assert.deepEqual(sectorColors([]), []);
  assert.deepEqual(sectorColors([null]), [[]]);
});

test('every lap tying the best is purple', () => {
  assert.deepEqual(sectorColors([[10], [10]]), [['purple'], ['purple']]);
});
