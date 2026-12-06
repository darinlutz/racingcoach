// Read aloud (src/lib/readAloud.ts and its route), no database or AI.
//   node --experimental-transform-types --no-warnings --test scripts/read-aloud.test.mjs

import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

let r;
before(async () => {
  r = await import(new URL('../src/lib/readAloud.ts', import.meta.url).href);
});

describe('read aloud text', () => {
  test('Markdown marks go, each paragraph ends a sentence', () => {
    assert.equal(r.readAloudText('**T3**: brake later\n\n- Keep the release\n- Smooth inputs'), 'T3: brake later.\nKeep the release.\nSmooth inputs.');
  });

  test('nothing to say is no parts', () => {
    assert.deepEqual(r.readAloudParts('  \n ** \n'), []);
  });

  test('parts stay under the limit, cut between sentences, and keep decimals whole', () => {
    const text = Array.from({ length: 40 }, (_, i) => `Area ${i} lost 1.23 seconds against the target.`).join(' ');
    const parts = r.readAloudParts(text, 200);
    assert.ok(parts.length > 1);
    assert.ok(parts.every((p) => p.length <= 200));
    assert.ok(parts.every((p) => /\.$/.test(p)));
    assert.equal(parts.join(' '), r.readAloudText(text));
    assert.ok(parts.every((p) => !/1\. 23/.test(p)));
  });

  test('a sentence longer than a part is cut between words', () => {
    const parts = r.readAloudParts('word '.repeat(100).trim(), 50);
    assert.ok(parts.every((p) => p.length <= 50));
    assert.equal(parts.join(' ').split(' ').length, 100);
  });
});

describe('route guards', () => {
  const route = fs.readFileSync(new URL('../src/app/api/read-aloud/route.ts', import.meta.url), 'utf8');
  test('signed in, size-capped body, rate limited per part, refunded on failure', () => {
    assert.match(route, /getCurrentUser\(\)/);
    assert.match(route, /status: 401/);
    assert.match(route, /readJsonLimited\(/);
    assert.doesNotMatch(route, /request\.json\(\)/);
    assert.match(route, /aiRateLimit\(request, 'readAloud', user, parts\.length\)/);
    assert.match(route, /refund\(\)/);
    assert.match(route, /getCoachVoice\(user\.id\)/);
  });
});

describe('speed units spoken in words', () => {
  let v;
  before(async () => {
    const { register } = await import('node:module');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url).href);
    v = await import(new URL('../src/lib/coachVoice.ts', import.meta.url).href);
  });

  test('mph after a number, and on its own', () => {
    assert.equal(v.spokenUnits('Min speed 95 mph, 1 mph slower'), 'Min speed 95 miles per hour, 1 mile per hour slower');
    assert.equal(v.spokenUnits('Speeds are in mph.'), 'Speeds are in miles per hour.');
  });

  test('kmh, kph and km/h, with a number and on its own', () => {
    assert.equal(v.spokenUnits('120 kmh, 130kph and 140 km/h'), '120 kilometers per hour, 130 kilometers per hour and 140 kilometers per hour');
    assert.equal(v.spokenUnits('Speeds are in kmh.'), 'Speeds are in kilometers per hour.');
  });

  test("in the driver's language", () => {
    assert.equal(v.spokenUnits('95 mph', 'de'), '95 Meilen pro Stunde');
    assert.equal(v.spokenUnits('120 km/h', 'pt'), '120 quilômetros por hora');
  });
});
