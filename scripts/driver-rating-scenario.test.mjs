import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DRIVER_RATING_CONFIG as config } from '../src/lib/driverRating/config.ts';
import { initialScenario as input, runScenario } from '../src/lib/driverRating/scenario.ts';

test('a first perfect session is capped by the actual evidence requirements', () => {
  const scores = Object.fromEntries(Object.keys(input.scores).map((key) => [key, 100]));
  const { before, after, result } = runScenario({ ...input, scores, incidentLaps: 0, sessions: 0, priorLaps: 0, combos: 0 }, config);
  assert.equal(before.rating, null);
  assert.equal(result.performance, 100);
  assert.equal(after.displayed, 8.49);
  assert.ok(after.limits.some((limit) => limit.code === 'needsSessions'));
});

test('incident rules, pace coupling and evidence confidence affect the comparison', () => {
  const active = runScenario(input, config);
  const candidate = runScenario(input, { ...config, incidents: { ...config.incidents, decay: config.incidents.decay * 2 } });
  assert.ok(candidate.result.performance < active.result.performance);
  assert.deepEqual(candidate.before, active.before);
  const uncertain = runScenario({ ...input, confidence: 10 }, config);
  assert.ok(uncertain.after.underlying < active.after.underlying);
  const slow = runScenario({ ...input, scores: { ...input.scores, pace: 5 } }, config);
  assert.equal(slow.result.categories.consistency.score, 5 + config.pace.consistencyCoupling);
});

test('insufficient sessions leave historical performance and confidence unchanged', () => {
  const { before, after, result } = runScenario({ ...input, laps: 1 }, config);
  assert.equal(result.performance, null);
  assert.deepEqual(after, before);
});
