import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import { lapSamplesFromText, lapTimeToSeconds } from '../src/lib/lapData.ts';
import { classifyLaps } from '../src/lib/driverRating/session.ts';
import { DEFAULT_DRIVER_RATING_CONFIG } from '../src/lib/driverRating/config.ts';
import { findSessions, decideSessions } from '../src/lib/driverRating/sessionFinder.ts';

register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
const { measureDebriefSession } = await import('../src/lib/debriefSession.ts');

test('real Ferrari exports preserve timing and the Red Bull Ring S0 slow lap is excluded', () => {
  const folder = new URL('../docs/vendor/', import.meta.url);
  const laps = readdirSync(folder)
    .filter((name) => name.startsWith('RacingCoach - ') && name.includes('ks_ferrari_488_gt3') && name.endsWith('.csv'))
    .map((name) => {
      const samples = lapSamplesFromText(readFileSync(new URL(name, folder), 'utf8'));
      const [time, id] = name.split(' - ').slice(-2);
      const lapSeconds = lapTimeToSeconds(time);
      const elapsed = samples.sessionTimes.at(-1) - samples.sessionTimes[0];
      assert.ok(Math.abs(elapsed - lapSeconds) < 0.1);
      return { name, samples, lapSeconds, id };
    });
  const spa = laps.filter((lap) => lap.name.includes(' - spa - '));
  assert.equal(spa.length, 3);
  for (const lap of spa) assert.ok(!lap.samples.steerings.some(Number.isFinite));
  const ring = laps.filter((lap) => lap.name.includes('ks_red_bull_ring') && lap.id.startsWith('S0'));
  assert.equal(ring.length, 3);
  const classified = classifyLaps(
    ring.map((lap) => ({ ...lap, flags: [], wet: null, incidents: null })),
    DEFAULT_DRIVER_RATING_CONFIG
  );
  assert.deepEqual(
    classified.filter((l) => l.class === 'slow').map((l) => l.lapSeconds),
    [81.75]
  );
  // Diagnostic window around the first braking event, never saved as track data.
  const measured = measureDebriefSession(
    { name: 'Red Bull Ring', areas: [{ name: 'Window', start: 0.01, end: 0.18 }] },
    'ks_ferrari_488_gt3',
    ring
  );
  assert.equal(measured.areas[0].runs.length, 3);
  assert.ok(measured.areas[0].runs.every((run) => run.maxBrakePct > 20 && run.steering));
});

test('separate online sessions can overlap, and position upgrades retrigger assessment once', () => {
  const lap = {
    id: 1,
    simulator: 'iRacing',
    track: 'Track',
    car: 'Car',
    lapNumber: 1,
    sessionNum: 1,
    subsessionId: 1,
    completedAt: new Date(0),
    uploadedAt: new Date(0),
    hasPosition: false,
  };
  const prior = findSessions([lap])[0];
  const found = findSessions([
    { ...lap, hasPosition: true },
    { ...lap, id: 2, subsessionId: 2 },
  ]);
  const options = { now: new Date(1000), settleMs: 500, activatedAt: null, maxAttempts: 5 };
  const known = [{ ...prior, status: 'assessed', attempts: 0 }];
  const decisions = decideSessions(found, known, options);
  assert.deepEqual(
    decisions.map((d) => d.why),
    ['morePositions', 'new']
  );
  assert.equal(decideSessions(found, [{ ...known[0], positionLaps: 1 }], options)[0].why, 'unchanged');
});
