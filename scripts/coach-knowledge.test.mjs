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

  test('a live update carries the collector’s telemetry adjustment, shown only while it’s live and makes sense', async () => {
    const { liveUpdateSchema } = await load('liveRacing.ts');
    const { ADJUSTMENT_PROFILES, adjustmentLabel, adjustmentView } = await load('telemetryAdjustment.ts');
    const base = { track: 'T', car: 'C', onTrack: true };
    // As LiveRacing.cs's AdjustmentPayload sends it
    const sent = {
      event: 'telemetryAdjustmentChanged',
      previousProfile: 'Push +',
      currentProfile: 'Push + 2',
      profileIndex: 9,
      source: 'rotaryEncoder',
      direction: 'increase',
      sequence: 4,
      timestamp: '2027-01-01T12:30:00.250Z',
    };
    const parse = (telemetryAdjustment) => liveUpdateSchema.parse({ ...base, telemetryAdjustment }).telemetryAdjustment;
    assert.deepEqual(parse(sent), sent);
    assert.deepEqual(parse({ ...sent, previousProfile: null, direction: null, source: 'startup' }).previousProfile, null);
    for (const odd of [{ ...sent, profileIndex: 10 }, { ...sent, currentProfile: 'Turbo' }, { ...sent, source: 'keyboard' }, 'Push'])
      assert.equal(parse(odd), null);
    assert.equal(adjustmentView({ offline: false, telemetryAdjustment: sent }).name, 'Push + 2');
    assert.equal(adjustmentView({ offline: true, telemetryAdjustment: sent }), null);
    assert.equal(adjustmentView({ offline: false }), null);
    // Collector 1.154.0's names, by the same distance from Target
    for (const [before, now, index] of [['Cold', 'Cold 1', 0], ['Warm', 'Warm 1', 1], ['Target', 'Target', 2], ['Push', 'Push 2', 3], ['Push Plus', 'Push +', 4]]) {
      const old = parse({ ...sent, previousProfile: null, currentProfile: before, profileIndex: index });
      assert.equal(adjustmentView({ offline: false, telemetryAdjustment: old }).name, now);
    }
    const words = { wet: 'Wet', cold: 'Cold', warm: 'Warm', target: 'Target', push: 'Push', pushPlus: 'Push +' };
    assert.deepEqual(ADJUSTMENT_PROFILES.map((p) => adjustmentLabel(p, words[p.word])), ['Wet (-25)', 'Cold 1 (-20)', 'Cold 2 (-15)',
      'Warm 1 (-10)', 'Warm 2 (-5)', 'Target', 'Push 1 (+5)', 'Push 2 (+10)', 'Push + (+15)', 'Push + 2 (+20)']);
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
      for (const shared of [/createTools\(/, /expertReferenceTool\(/, /engineeringKnowledgeTool\(/, /fieldTool\(/, /EVENT_RULE/, /memoryRule\(/, /(driver|written)InstructionsRule\(/, /targetLapFacts\(/, /engineerFacts\(/, /roundedBrakeFigures\(/, /checkedAnswer\(/]) {
        assert.match(s, shared);
      }
    }
  });

  test('Talk to Coach’s message starts with the memories, as memoryRule says', () => {
    assert.match(source('src/lib/aiCoach.ts'), /const content = \[\s*\.\.\.\(file\.memory\.trim\(\)/);
  });

  test('the Debrief Coach reads the driver file too, and its route reads nothing around it', () => {
    const knowledge = source('src/lib/debriefKnowledge.ts');
    const coach = source('src/lib/debriefCoach.ts');
    const route = source('src/app/api/debrief-coach/route.ts');
    assert.match(knowledge, /readDriverFile\(user, \{/);
    assert.match(route, /readDebriefKnowledge\(user, /);
    for (const s of [knowledge, coach, route]) {
      assert.doesNotMatch(s, /coachMemory\(|ratingCoachContext\(|getInCarCoachInstructions\(|readTargetLap\(/);
    }
    for (const shared of [/memoryRule\(/, /writtenInstructionsRule\(/, /targetLapFacts\(/, /expertReferenceTool\(/, /engineeringKnowledgeTool\(/]) {
      assert.match(coach, shared);
    }
  });

  test('another driver’s laps get nothing personal of the signed-in user’s', () => {
    const knowledge = source('src/lib/debriefKnowledge.ts');
    assert.match(knowledge, /instructions: ownLaps \? /);
    assert.match(knowledge, /memory: ownLaps \? /);
    for (const read of ['readRecentDebriefAdvice', 'readPastDebriefs', 'readLatestProgressNote']) {
      assert.match(knowledge, new RegExp(`ownLaps \\? orElse\\([^)]*${read}`));
    }
  });
});

describe('practice follow-up', () => {
  const past = (over = {}) => ({
    createdAt: new Date('2026-12-20T10:00:00Z'),
    practice: [{ area: 'T1', text: 'Brake 10 ft later.' }, { area: 'T9', text: 'Look ahead.' }],
    session: { laps: [{ lapTime: 91.5 }], areas: [{ name: 'T1', runs: [{ seconds: 5.2 }, { seconds: 5.0 }, { seconds: 9 }] }] },
    ...over,
  });
  const now = { laps: [{ id: 'Lap 1', lapTime: 90.2 }], areas: [{ name: 't1', runs: [{ seconds: 4.9 }, { seconds: 5.1 }] }] };

  test('gives each item its area’s times then and now, and says when there are none', async () => {
    const { practiceFollowUp } = await load('practiceFollowUp.ts');
    const lines = practiceFollowUp([past()], now);
    assert.match(lines[0], /2026-12-20/);
    assert.match(lines[1], /T1: "Brake 10 ft later\."/);
    assert.match(lines[1], /best 5\.000 s then, 4\.900 s now; typical 5\.200 s then, 5\.000 s now/);
    assert.match(lines[2], /T9.*not measured both times/);
    assert.deepEqual(practiceFollowUp([], now), []);
    assert.equal(practiceFollowUp([past({ session: null })], now).length, 3);
  });

  test('a debrief of the same laps is passed over for the one before it', async () => {
    const { practiceFollowUp } = await load('practiceFollowUp.ts');
    const same = past({ createdAt: new Date('2026-12-28T10:00:00Z'), session: { laps: [{ lapTime: 90.2 }], areas: [] } });
    assert.match(practiceFollowUp([same, past()], now)[0], /2026-12-20/);
    assert.deepEqual(practiceFollowUp([same], now), []);
  });
});

describe('a change measured against the slowest runs', () => {
  const verdicts = { brake: 'later', throttle: 'earlier' };
  test('is never said against the fastest lap, in any language', async () => {
    const { withoutFastestLapMixup: fix } = await load('fastestLapReference.ts');
    assert.equal(
      fix('Brake 35 ft later than your fastest lap in T5, and put the throttle on 30 ft earlier than your fastest run.', verdicts, 'en'),
      'Brake 35 ft later than your slowest laps in T5, and put the throttle on 30 ft earlier than your slowest laps.'
    );
    assert.equal(fix('Brems 10 m später als deine schnellste Runde.', verdicts, 'de'), 'Brems 10 m später als in deinen langsamsten Runden.');
    assert.equal(fix('Frena 10 m más tarde que en tu vuelta más rápida.', verdicts, 'es'), 'Frena 10 m más tarde que en tus vueltas más lentas.');
    assert.equal(fix('Freie 10 m mais tarde do que na sua volta mais rápida.', verdicts, 'pt'), 'Freie 10 m mais tarde do que nas suas voltas mais lentas.');
    assert.equal(fix('Freine 10 m plus tard que dans ton tour le plus rapide.', verdicts, 'fr'), 'Freine 10 m plus tard que dans les tours les plus lents.');
    assert.equal(fix('Frena 10 m più tardi rispetto al tuo giro più veloce.', verdicts, 'it'), 'Frena 10 m più tardi rispetto ai tuoi giri più lenti.');
  });

  test('what is true, or has no verdict, is left alone', async () => {
    const { withoutFastestLapMixup: fix } = await load('fastestLapReference.ts');
    for (const text of [
      'Your slowest lap braked 35 ft earlier than your fastest lap.',
      'You put the throttle on 30 ft later than your fastest run.',
      'Brake 35 ft later than your slowest laps, as your fastest lap did.',
      'Brake 10 ft later than the Target Lap.',
    ]) assert.equal(fix(text, verdicts, 'en'), text);
    const text = 'Brake 10 ft later than your fastest lap.';
    assert.equal(fix(text, { brake: null, throttle: null }, 'en'), text);
  });
});
