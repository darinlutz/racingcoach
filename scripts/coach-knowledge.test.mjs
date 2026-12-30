// What the coaches share: the event the driver is in (src/lib/eventFacts.ts) and the driver file (src/lib/driverFile.ts).
// No database, network or model.
//   node --experimental-transform-types --no-warnings --test scripts/coach-knowledge.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { describe, test } from 'node:test';

register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
const load = (path) => import(new URL(`../src/lib/${path}`, import.meta.url).href);
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const { eventFactLines, fieldTable, strengthOfField } = await load('eventFacts.ts');

const car = (idx, name, number, iRating, carClass, classPosition, over = {}) => ({
  idx,
  position: idx,
  classPosition,
  bestLapTime: 90 + idx,
  details: { idx, name, number, iRating, carClass, car: `${carClass} car`, license: 'A 3.50', flair: 'Brazil', countryCode: 'br' },
  ...over,
});
const snapshot = (over = {}, update = {}) => ({
  update: { track: 'Test', car: 'GT3 car', onTrack: true, sessionType: 'Race', ...update },
  field: {
    subSessionId: 1,
    myCarIdx: 2,
    cars: [car(1, 'Ana Souza', '7', 4000, 'GT3', 1), car(2, 'Me Driver', '12', 2000, 'GT3', 2), car(3, 'José Prado', '99', 1500, 'GT4', 1)],
  },
  events: [], radio: [], weatherTrend: null, receivedAt: Date.now(), pits: [], averageLapTime: null,
  ...over,
});

describe('the event', () => {
  test('strength of field is iRacing’s formula, as the collector’s overlay has it', () => {
    assert.equal(strengthOfField([]), null);
    assert.equal(strengthOfField([0, null, undefined]), null);
    assert.equal(strengthOfField([2000, 2000]), 2000);
    // ratings a doubling apart: k ln(2 / (1/2 + 1/4)) for 1600 and 3200, below the plain average of 2400
    assert.equal(strengthOfField([1600, 3200]), Math.round((1600 / Math.LN2) * Math.log(2 / 0.75)));
    const cs = source('collector/RacingCoach.Collector.Core/DriverBadges.cs');
    assert.match(cs, /1600/);
  });

  test('the facts give the field, each class, and the driver’s rating among them', () => {
    const facts = eventFactLines(snapshot(), 'standard').join('\n');
    assert.match(facts, new RegExp(`3 cars entered.*\\(SOF\\): ${strengthOfField([4000, 2000, 1500])}`));
    assert.match(facts, /GT4 1 car, SOF 1500/);
    assert.match(facts, /Your iRating going into this session is 2000, license A 3\.50: ranked 2 of 2/);
    assert.match(facts, /Ana Souza at 4000/);
  });

  test('what is not known is said or left out, never guessed', () => {
    assert.deepEqual(eventFactLines(snapshot({ field: null }), 'standard'), []);
    const unrated = snapshot();
    for (const c of unrated.field.cars) c.details.iRating = null;
    assert.match(eventFactLines(unrated, 'standard')[0], /No iRatings are known/);
  });

  test('the event’s rules, in the driver’s units', () => {
    const event = { official: true, fixedSetup: false, incidentLimit: '17', fastRepairs: 'unlimited', standingStart: false, pitSpeedLimit: '72.42 kph', turns: 12 };
    const facts = eventFactLines(snapshot({}, { event }), 'standard').join('\n');
    assert.match(facts, /an official event, open setups/);
    assert.match(facts, /incident limit 17x; unlimited fast repairs; rolling start; pit road speed limit 45 mph; 12 turns/);
    assert.match(eventFactLines(snapshot({}, { event }), 'metric').join('\n'), /72 km\/h/);
  });

  test('any car can be looked up by name, number, place or class', () => {
    const s = snapshot();
    assert.equal(fieldTable(s).split('\n').length, 4);
    assert.match(fieldTable(s, 'jose'), /José Prado, #99.*iRating 1500/);
    assert.match(fieldTable(s, '#7'), /Ana Souza/);
    assert.match(fieldTable(s, '12'), /Me Driver \(the driver you are talking to\)/);
    // P1 is the driver's own class's, and overall
    assert.match(fieldTable(s, 'P1').split('\n')[1], /Ana Souza/);
    assert.doesNotMatch(fieldTable(s, 'GT4'), /Ana/);
    assert.match(fieldTable(s, 'Nobody'), /No car in the field matches/);
    assert.match(fieldTable({ ...s, field: null }), /not known/);
  });

  test('the Race Engineer’s facts have it, and so does Live Radio, which is given the same facts', async () => {
    const { engineerFacts } = await load('raceEngineer.ts');
    assert.match(engineerFacts(snapshot(), 'standard').join('\n'), /Strength of field \(SOF\)/);
    assert.match(source('src/lib/liveRadio/context.ts'), /engineerFacts\(input\.engineer/);
  });

  test('a live update keeps the event, and a malformed one never costs the update', async () => {
    const { liveUpdateSchema } = await load('liveRacing.ts');
    const base = { track: 'T', car: 'C', onTrack: true };
    assert.equal(liveUpdateSchema.parse({ ...base, event: { incidentLimit: '17' } }).event.incidentLimit, '17');
    assert.equal(liveUpdateSchema.parse({ ...base, event: { turns: 'many' } }).event, null);
    assert.equal(liveUpdateSchema.safeParse(base).success, true);
  });

  test('get_field’s schema is one OpenAI takes: every property required', async () => {
    const { convertToOpenAITool } = await import('@langchain/core/utils/function_calling');
    const { fieldTool } = await load('fieldTool.ts');
    assert.deepEqual(convertToOpenAITool(fieldTool(snapshot())).function.parameters.required, ['who']);
  });
});

describe('one pool of knowledge', () => {
  test('the Race Engineer and Talk to Coach read the same driver file, facts, laps and tools', () => {
    const coach = source('src/lib/aiCoach.ts');
    const team = source('src/lib/engineeringTeam.ts');
    const engineer = source('src/lib/raceEngineer.ts');
    for (const s of [coach, team]) {
      assert.match(s, /readDriverFile\(user, \{/);
      assert.match(s, /measureCollectorSession\(user\.id, lapIds, user\.role\)/);
      // Read through the file, never around it
      assert.doesNotMatch(s, /coachMemory\(|ratingCoachContext\(|getInCarCoachInstructions\(|readTargetLap\(/);
    }
    for (const s of [coach, engineer]) {
      for (const shared of [/createTools\(/, /expertReferenceTool\(/, /engineeringKnowledgeTool\(/, /fieldTool\(/, /EVENT_RULE/, /memoryRule\(/, /driverInstructionsRule\(/, /targetLapFacts\(/, /engineerFacts\(/, /roundedBrakeFigures\(/, /checkedAnswer\(/]) {
        assert.match(s, shared);
      }
    }
  });

  test('Talk to Coach’s message starts with the memories, as memoryRule says', () => {
    assert.match(source('src/lib/aiCoach.ts'), /const content = \[\s*\.\.\.\(file\.memory\.trim\(\)/);
  });
});
