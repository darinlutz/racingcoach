// The coaches' brake figures (src/lib/brakeFigures.ts): unhedged, pressure to the nearest 5%, feet to the nearest 5,
// meters whole, in every language, never brake bias. Run with npm run test:coaching.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { roundedBrakeFigures: r, withRoundedBrakeFigures } = await import('../src/lib/brakeFigures.ts');

test('brake pressure is rounded to the nearest 5% and never hedged', () => {
  assert.equal(r('Brake at about 62% pressure.'), 'Brake at 60% pressure.');
  assert.equal(r('Brake at around 74% pressure.'), 'Brake at 75% pressure.');
  assert.equal(r('Brake at roughly 72.5 percent pressure.'), 'Brake at 75 percent pressure.');
  assert.equal(r('Use 2% more brake pressure.'), 'Use 5% more brake pressure.', 'a change is never rounded to 0');
});

test('brakepoint changes: feet to the nearest 5, meters whole, never hedged', () => {
  assert.equal(r('Brake about 22 ft later than your fastest lap.'), 'Brake 20 ft later than your fastest lap.');
  assert.equal(r('Brake approximately 48 feet earlier.'), 'Brake 50 feet earlier.');
  assert.equal(r('Brake ~13 ft later.'), 'Brake 15 ft later.');
  assert.equal(r('Brake approx. 3 ft later.'), 'Brake 5 ft later.');
  assert.equal(r('Brake about 2.6 m later.'), 'Brake 3 m later.');
  assert.equal(r('Brake 8.2 meters earlier or so.'), 'Brake 8 meters earlier.');
});

test('the six languages', () => {
  assert.equal(r('Freine environ 3,4 m plus tard et freine à 62 % de pression.'), 'Freine 3 m plus tard et freine à 60 % de pression.');
  assert.equal(r('Bremse etwa 7 Meter später, mit ungefähr 83 % Bremsdruck.'), 'Bremse 7 Meter später, mit 85 % Bremsdruck.');
  assert.equal(r('Bremse 22 Fuß später.'), 'Bremse 20 Fuß später.');
  assert.equal(r('Frena intorno al 62% di pressione, circa 4,4 metri più tardi.'), 'Frena al 60% di pressione, 4 metri più tardi.');
  assert.equal(r('Frena unos 2,6 metros más tarde, alrededor del 71 % de presión.'), 'Frena 3 metros más tarde, al 70 % de presión.');
  assert.equal(r('Freie cerca de 23 pés mais tarde, a aproximadamente 58% de pressão.'), 'Freie 25 pés mais tarde, a 60% de pressão.');
});

test('left alone: brake bias, sentences not about braking, speeds, times and hedges before other numbers', () => {
  assert.equal(r('Move the brake bias to 54.5% and brake 48 feet later.'), 'Move the brake bias to 54.5% and brake 50 feet later.');
  assert.equal(r('Brake 20 ft later. Your throttle was 62% at the exit.'), 'Brake 20 ft later. Your throttle was 62% at the exit.');
  assert.equal(r('Brake later and carry 122 km/h, 3.2 m/s and 76 mph.'), 'Brake later and carry 122 km/h, 3.2 m/s and 76 mph.');
  assert.equal(r('Brake later: about 0.3 s is there.'), 'Brake later: about 0.3 s is there.');
  assert.equal(r('Your braking costs about 0.2 s; run 1:42.3.'), 'Your braking costs about 0.2 s; run 1:42.3.');
});

test('every string of a structured answer', () => {
  const debrief = { headline: 'T3: brake about 22 ft later', fixes: [{ area: 'T3', fix: 'Brake at about 62% pressure.', timeGain: 0.2 }] };
  assert.deepEqual(withRoundedBrakeFigures(debrief), {
    headline: 'T3: brake 20 ft later',
    fixes: [{ area: 'T3', fix: 'Brake at 60% pressure.', timeGain: 0.2 }],
  });
});
