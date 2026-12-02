// Session Debrief's Fuel & Tires (src/lib/stintFuelTires.ts): npm run test:lap-events

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fuelInUnits, fuelSummary, lapFuelTires, tempInUnits } from '../src/lib/stintFuelTires.ts';

const corners = ['LF', 'RF', 'LR', 'RR'];
const carcassHeader = corners.flatMap((c) => [`${c}tempCL`, `${c}tempCM`, `${c}tempCR`]);
const surfaceHeader = corners.flatMap((c) => [`${c}tempL`, `${c}tempM`, `${c}tempR`]);

test('a lap uses what its FuelLevel fell by, not counting fuel added', () => {
  const csv = ['Speed,FuelLevel', '40,50', '40,49.5', '0,49', '0,80', '40,79.5', ''].join('\n');
  const lap = lapFuelTires(csv);
  assert.equal(lap.startLiters, 50);
  assert.equal(lap.endLiters, 79.5);
  assert.ok(Math.abs(lap.usedLiters - 1.5) < 1e-9);
});

test('a lap without FuelLevel has no fuel', () => {
  const lap = lapFuelTires('Speed,Brake\n40,0\n41,0\n');
  assert.equal(lap.usedLiters, null);
  assert.equal(lap.endLiters, null);
  assert.equal(lap.endTempsC, null);
});

test('the end temperatures are the surface ones when the lap has them, else the carcass ones', () => {
  const carcass = carcassHeader.map((_, i) => 70 + i);
  const surface = surfaceHeader.map((_, i) => 90 + i);
  const withBoth = [['FuelLevel', ...carcassHeader, ...surfaceHeader].join(','), ['10', ...carcass, ...surface].join(',')].join('\n');
  const both = lapFuelTires(withBoth);
  assert.equal(both.endTempsKind, 'surface');
  assert.deepEqual(both.endTempsC.lf, [90, 91, 92]);
  assert.deepEqual(both.endTempsC.rr, [99, 100, 101]);

  // Live laps leave the surface columns empty until the .ibt fills them in
  const empty = surfaceHeader.map(() => '');
  const live = lapFuelTires([['FuelLevel', ...carcassHeader, ...surfaceHeader].join(','), ['10', ...carcass, ...empty].join(',')].join('\n'));
  assert.equal(live.endTempsKind, 'carcass');
  assert.deepEqual(live.endTempsC.rf, [73, 74, 75]);
});

test('the stint sums every lap and the clean laps apart, with the first lap of a tie', () => {
  const summary = fuelSummary([
    { lapNumber: 2, clean: false, usedLiters: 6, endLiters: 40 },
    { lapNumber: 3, clean: true, usedLiters: 3.5, endLiters: 36.5 },
    { lapNumber: 4, clean: true, usedLiters: 3.5, endLiters: 33 },
    { lapNumber: 5, clean: false, usedLiters: 3, endLiters: 30 },
    { lapNumber: 6, clean: true, usedLiters: null, endLiters: null },
  ]);
  assert.equal(summary.all.total, 16);
  assert.equal(summary.all.laps, 4);
  assert.equal(summary.all.average, 4);
  assert.deepEqual(summary.all.min, { liters: 3, lap: 5 });
  assert.deepEqual(summary.all.max, { liters: 6, lap: 2 });
  assert.equal(summary.clean.total, 7);
  assert.deepEqual(summary.clean.min, { liters: 3.5, lap: 3 });
  assert.equal(summary.remainingLiters, 30);
  assert.deepEqual(fuelSummary([]), { all: null, clean: null, remainingLiters: null });
});

test('units follow the Preferred Units', () => {
  assert.ok(Math.abs(fuelInUnits(3.785411784, false) - 1) < 1e-12);
  assert.equal(fuelInUnits(10, true), 10);
  assert.equal(tempInUnits(100, false), 212);
  assert.equal(tempInUnits(100, true), 100);
});
