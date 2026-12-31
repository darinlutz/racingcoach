// AI Race Director: the timeline format, what the race event detector finds and what it doesn't (npm run test:race-director).
// Every race here is simulated (scripts/lib/simulatedRace.mjs). docs/ai-race-director.md
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { detectRace } from '../src/lib/raceDirector/detect.ts';
import { emptyTimeline, readChunk } from '../src/lib/raceDirector/timelineFormat.ts';
import { contextOf, FLAGS, read, simulate } from './lib/simulatedRace.mjs';

const run = (options, context = {}) => detectRace(read(simulate(options)), contextOf(options.cars, context));
const of = (result, type) => result.events.filter((e) => e.type === type);
const show = (result) => result.events.map((e) => `${e.t} ${e.type}/${e.subtype} ${e.car}>${e.others} ${e.confidence}`).join('\n');
const far = (idx, n) => ({ idx, grid: 0.002, lap: 90 + n });

test('the chunk the collector writes is read exactly', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/race-timeline-v1.json', import.meta.url), 'utf8'));
  const bytes = Buffer.from(fixture.base64, 'base64');
  const timeline = emptyTimeline();
  assert.deepEqual(readChunk(bytes, timeline), { fromMs: 1000, toMs: 301600, records: 7 });
  for (const [idx, samples] of Object.entries(fixture.cars)) {
    const track = timeline.cars.get(Number(idx));
    assert.equal(track.n, samples.length);
    samples.forEach((s, i) => {
      assert.equal(track.t[i], s.t);
      assert.equal(track.surface(i), s.surface);
      assert.equal(track.pit(i), s.pit);
      assert.equal(track.present(i), s.pct != null);
      if (s.pct == null) return;
      assert.ok(Math.abs(track.pct[i] / 1e6 - s.pct) < 1e-9);
      assert.deepEqual([track.lap[i], track.done[i], track.pos[i], track.classPos[i]], [s.lap, s.done, s.pos, s.classPos]);
    });
  }
  assert.deepEqual(timeline.cars.get(5).lastLaps, [{ t: 1000, ms: 91234 }]);
  assert.deepEqual(timeline.player, fixture.player);
  assert.deepEqual(timeline.session, fixture.session);
  assert.deepEqual(timeline.markers, fixture.markers);
  for (let cut = 4; cut < bytes.length; cut++) assert.ok(readChunk(bytes.subarray(0, cut), emptyTimeline()).records < 7);
  assert.throws(() => readChunk(Buffer.from('hello'), emptyTimeline()));
  assert.throws(() => readChunk(Buffer.concat([bytes, Buffer.from([9, 0])]), emptyTimeline()));
});

test('a clean overtake is one overtake, with its place, positions and evidence', () => {
  // The driver, 1.5% quicker, catches the car 0.6 s ahead about 40 s in
  const result = run({ cars: [{ idx: 0, grid: 0.012, lap: 90 }, { idx: 1, grid: 0.002, lap: 92 }, far(2, 6)], laps: 4 });
  const passes = of(result, 'overtake').filter((e) => e.t > 30 && e.others.includes(1));
  assert.equal(passes.length, 1, show(result));
  const [pass] = passes;
  assert.equal(pass.car, 0);
  assert.equal(pass.subtype, 'position');
  assert.ok(pass.involvesUser && pass.confidence > 0.75 && pass.confidence < 1);
  assert.ok(pass.evidence.includes('runningOrder') && pass.evidence.includes('officialOrder'));
  assert.equal(pass.before.inClass - pass.after.inClass, 1);
  assert.ok(pass.clip.start < pass.t && pass.clip.end > pass.t);
  assert.ok(pass.tags.includes('lead'));
  assert.equal(result.summary.overtaken, 0);
});

test('getting ahead for a moment is an attempt, not an overtake', () => {
  const result = run({
    cars: [{ idx: 0, grid: 0.0035, lap: 90, does: [{ from: 60, to: 61.4, pace: 1.25 }, { from: 61.4, to: 65, pace: 0.8 }] }, { idx: 1, grid: 0.002, lap: 90 }], laps: 3, hz: 5,
  });
  assert.equal(of(result, 'overtake').length, 0, show(result));
  assert.equal(of(result, 'possibleOvertakeAttempt').length, 1, show(result));
});

test('a pass and a repass are two overtakes and a battle with exchanges', () => {
  const result = run({
    cars: [{ idx: 0, grid: 0.0045, lap: 90, does: [{ from: 60, to: 65, pace: 1.09 }, { from: 72, to: 78, pace: 0.91 }] }, { idx: 1, grid: 0.002, lap: 90 }], laps: 3, hz: 5,
  });
  assert.deepEqual(of(result, 'overtake').map((e) => e.car), [0, 1], show(result));
  assert.equal(result.summary.overtakes, 1);
  assert.equal(result.summary.overtaken, 1);
  const [battle] = of(result, 'battle');
  assert.ok(battle.tags.includes('repeatedExchanges'), show(result));
});

test('passing a car of another class is not a pass for class position', () => {
  const result = run({ cars: [{ idx: 0, grid: 0.02, lap: 80, classId: 1 }, { idx: 1, grid: 0.002, lap: 100, classId: 2 }], laps: 3 });
  const [pass] = of(result, 'overtake');
  assert.equal(pass.subtype, 'otherClass');
  assert.equal(pass.before.inClass, 1);
  assert.equal(pass.after.inClass, 1);
  assert.equal(result.summary.overtakes, 0);
});

test('lapping a slower car is no overtake', () => {
  const result = run({ cars: [{ idx: 0, grid: 0.002, lap: 80 }, { idx: 1, grid: 0.01, lap: 110 }], laps: 8 });
  assert.equal(of(result, 'overtake').length, 0, show(result));
});

test('a place gained while the other car is in the pits is a pit stop, not an overtake', () => {
  const result = run({ cars: [{ idx: 0, grid: 0.012, lap: 90 }, { idx: 1, grid: 0.002, lap: 90, does: [{ from: 100, pit: 25 }] }], laps: 4 });
  assert.equal(of(result, 'overtake').length, 0, show(result));
  const [stop] = of(result, 'pitStop');
  assert.equal(stop.car, 1);
  assert.equal(stop.subtype, 'stop');
  assert.ok(Math.abs(stop.data.pitRoadSeconds - 45) < 2 && Math.abs(stop.data.stoppedSeconds - 25) < 2, JSON.stringify(stop.data));
  assert.equal(stop.after.inClass, 2);
  assert.ok(of(result, 'leadChange').some((e) => e.data.leaderPitted));
});

test('a possible undercut: both stopped, and came out the other way round', () => {
  const result = run({ cars: [{ idx: 0, grid: 0.012, lap: 90, does: [{ from: 200, pit: 10 }] }, { idx: 1, grid: 0.002, lap: 90, does: [{ from: 290, pit: 18 }] }], laps: 6 });
  const [gain] = of(result, 'possibleStrategyGain');
  assert.equal(gain?.car, 0, show(result));
  assert.ok(gain.data.stoppedFirst);
  assert.equal(of(result, 'overtake').length, 0);
});

test('crossing the line, alone or many at once, changes nobody\'s place', () => {
  const cars = Array.from({ length: 12 }, (_, i) => ({ idx: i, grid: 0.002 + i * 0.00005, lap: 90 }));
  const result = run({ cars, laps: 4 });
  assert.equal(of(result, 'overtake').length, 0, show(result));
  assert.equal(of(result, 'positionChange').length, 0);
  assert.equal(result.summary.laps, 4);
});

test('a pass right on the start/finish line counts once', () => {
  const result = run({ cars: [{ idx: 0, grid: 0.006, lap: 90, does: [{ from: 109, to: 116, pace: 1.12 }] }, { idx: 1, grid: 0.002, lap: 90 }], laps: 4, hz: 5 });
  const passes = of(result, 'overtake');
  assert.equal(passes.length, 1, show(result));
});

test('a disconnected car is gone, not overtaken', () => {
  const result = run({ cars: [{ idx: 0, grid: 0.02, lap: 90 }, { idx: 1, grid: 0.002, lap: 90, does: [{ from: 120, gone: true }] }], laps: 4 });
  assert.equal(of(result, 'leftTheWorld')[0]?.car, 1, show(result));
  assert.equal(of(result, 'overtake').length, 0, show(result));
});

test('a tow is a tow, and nobody overtook the towed car', () => {
  const result = run({ cars: [{ idx: 0, grid: 0.02, lap: 90 }, { idx: 1, grid: 0.002, lap: 90, does: [{ from: 130, moveTo: 0.98 }] }], laps: 4 });
  assert.equal(of(result, 'towOrReset')[0]?.car, 1, show(result));
  assert.equal(of(result, 'overtake').length, 0, show(result));
});

test('a standing start and a rolling start after a formation lap', () => {
  const cars = [{ idx: 0, grid: 0.02, lap: 90 }, { idx: 1, grid: 0.01, lap: 92 }];
  const standing = run({ cars, laps: 3 });
  assert.equal(of(standing, 'raceStart')[0].subtype, 'standing');
  assert.ok(Math.abs(of(standing, 'raceStart')[0].t - 20) < 0.2);
  const rolling = run({ cars: cars.map((c) => ({ ...c, grid: c.grid + 0.35 })), rolling: true, green: 95, laps: 3 });
  assert.equal(of(rolling, 'raceStart')[0].subtype, 'rolling', show(rolling));
  const [formation] = of(rolling, 'formationLap');
  assert.ok(formation.start < 1 && Math.abs(formation.end - 95) < 0.2);
  assert.ok(rolling.events.every((e) => e.type === 'formationLap' || e.t >= 94));
});

test('a caution: the flag, the restart, and passes under it are not overtakes', () => {
  const result = run({
    cars: [{ idx: 0, grid: 0.01, lap: 90, does: [{ from: 100, to: 130, pace: 0.6 }] }, { idx: 1, grid: 0.002, lap: 90, does: [{ from: 100, to: 130, pace: 0.45 }] }], laps: 4,
    flags: [{ from: 95, to: 140, bits: FLAGS.caution }],
  });
  assert.equal(of(result, 'fullCourseCaution').length, 1);
  assert.ok(Math.abs(of(result, 'restart')[0].t - 140) < 0.5);
  assert.equal(of(result, 'overtake').length, 0, show(result));
  assert.equal(of(result, 'positionChange')[0]?.subtype, 'underCaution');
  assert.equal(of(result, 'suddenSlowdown').length, 0);
  const local = run({ cars: [far(0, 0), far(1, 3)], laps: 3, flags: [{ from: 95, to: 110, bits: FLAGS.yellow }] });
  assert.equal(of(local, 'yellowFlag').length, 1);
});

const incidentCars = (does) => [{ idx: 0, grid: 0.03, lap: 90, does }, { idx: 1, grid: 0.002, lap: 90 }, { idx: 2, grid: 0.07, lap: 90 }, { idx: 3, grid: 0.12, lap: 90 }];

test('the driver\'s spin, from how fast the car turned and its incident points', () => {
  const result = run({ cars: incidentCars([{ from: 150, to: 158, pace: 0.05 }]), laps: 4, hz: 5, yaw: [{ from: 149, to: 152, rate: 2.6 }], incidents: [{ t: 151, add: 2 }] });
  const spins = of(result, 'possibleSpin');
  assert.equal(spins.length, 1, show(result));
  assert.equal(spins[0].incidentPoints, 2);
  assert.ok(spins[0].confidence >= 0.9 && spins[0].evidence.includes('incidentCount'));
  assert.equal(of(result, 'incidentPoints').length, 0);
});

test('another car rolling backwards may have spun; one that only stops has stopped', () => {
  const spin = run({ cars: incidentCars([]).map((c) => (c.idx === 2 ? { ...c, does: [{ from: 150, to: 153, back: true }] } : c)), laps: 4, hz: 5 });
  assert.equal(of(spin, 'possibleSpin')[0]?.car, 2, show(spin));
  assert.ok(spin.events.find((e) => e.type === 'possibleSpin').confidence < 0.7);
  const stop = run({ cars: incidentCars([]).map((c) => (c.idx === 2 ? { ...c, does: [{ from: 150, to: 160, pace: 0 }] } : c)), laps: 4 });
  assert.equal(of(stop, 'stoppedOnTrack')[0]?.car, 2, show(stop));
});

test('running wide is an off track, and an incident point with it belongs to it', () => {
  const result = run({ cars: incidentCars([{ from: 150, to: 152, surface: 0 }]), laps: 4, hz: 5, incidents: [{ t: 151, add: 1 }] });
  const [off] = of(result, 'offTrack');
  assert.equal(off.incidentPoints, 1);
  assert.equal(of(result, 'incidentPoints').length, 0);
  const alone = run({ cars: incidentCars([]), laps: 4, incidents: [{ t: 150, add: 1 }] });
  assert.equal(of(alone, 'incidentPoints')[0].incidentPoints, 1);
  assert.equal(of(alone, 'incidentPoints')[0].confidence, 1);
});

test('three cars in trouble at one place are one incident; two bumping are possible contact, never certain', () => {
  const crash = (idx, from) => ({ idx, grid: 0.002 + idx * 0.004, lap: 90, does: [{ from, to: from + 9, pace: 0.02 }] });
  const pileUp = run({ cars: [far(0, 6), crash(1, 150), crash(2, 150.6), crash(3, 151), { idx: 4, grid: 0.5, lap: 90 }, { idx: 5, grid: 0.7, lap: 90 }, { idx: 6, grid: 0.8, lap: 90 }], laps: 4, hz: 5 });
  const [big] = of(pileUp, 'possibleMultiCarIncident');
  assert.deepEqual([big.car, ...big.others].sort(), [1, 2, 3], show(pileUp));
  assert.equal(pileUp.events.filter((e) => ['stoppedOnTrack', 'suddenSlowdown'].includes(e.type)).length, 0);
  const pair = run({ cars: [far(0, 6), { ...crash(1, 150), grid: 0.002 }, { ...crash(2, 150), grid: 0.003 }, { idx: 4, grid: 0.5, lap: 90 }, { idx: 5, grid: 0.7, lap: 90 }], laps: 4, hz: 5 });
  assert.ok(of(pair, 'possibleContact')[0]?.confidence < 0.7, show(pair));
});

test('joining late: said so, no start, places from iRacing\'s own laps', () => {
  const options = { cars: [{ idx: 0, grid: 0.012, lap: 90 }, { idx: 1, grid: 0.002, lap: 92 }], laps: 5, from: 200 };
  const result = run(options);
  assert.ok(result.summary.joinedLate);
  assert.equal(of(result, 'joinedLate').length, 1);
  assert.equal(of(result, 'raceStart').length, 0);
  assert.equal(of(result, 'overtake').length, 0, show(result));
  assert.equal(result.summary.finishPosition.inClass, 1);
});

test('iRacing counting laps its own way at the start doesn\'t matter', () => {
  const cars = [{ idx: 0, grid: 0.012, lap: 90 }, { idx: 1, grid: 0.002, lap: 92 }, far(2, 6)];
  const plain = run({ cars, laps: 4 });
  const offset = run({ cars, laps: 4, rawLapOffset: 1 });
  assert.deepEqual(offset.events.map((e) => [e.type, e.t, e.car]), plain.events.map((e) => [e.type, e.t, e.car]));
});

test('a gap in the recording is a gap: nobody left, and changes across it aren\'t called overtakes', () => {
  const result = run({ cars: [{ idx: 0, grid: 0.012, lap: 90 }, { idx: 1, grid: 0.002, lap: 93 }], laps: 5, silent: [{ from: 30, to: 130 }] });
  assert.equal(of(result, 'recordingGap').length, 1);
  assert.equal(of(result, 'leftTheWorld').length + of(result, 'towOrReset').length, 0, show(result));
  assert.equal(of(result, 'overtake').length, 0, show(result));
});

test('chunks, and an overlap a restarted collector left, read as one race', () => {
  const cars = [{ idx: 0, grid: 0.012, lap: 90 }, { idx: 1, grid: 0.002, lap: 92 }];
  const whole = detectRace(read(simulate({ cars, laps: 4 })), contextOf(cars));
  const parts = detectRace(read(simulate({ cars, laps: 4, until: 200 }), simulate({ cars, laps: 4, from: 190 })), contextOf(cars));
  assert.deepEqual(parts.events.map((e) => [e.type, e.car]), whole.events.map((e) => [e.type, e.car]));
});

test('a race left early has no finish', () => {
  const result = run({ cars: [far(0, 0), far(1, 2)], laps: 5, until: 200 });
  assert.equal(of(result, 'checkeredFlag').length + of(result, 'finish').length, 0);
  assert.equal(result.summary.checkered, null);
  assert.ok(result.summary.finishPosition);
});

test('an endurance driver change', () => {
  const result = run({ cars: [far(0, 0), far(1, 2)], laps: 3, markers: [{ t: 120, kind: 'driver', carIdx: 1, name: 'B', from: 'A' }] });
  assert.deepEqual(of(result, 'driverChange').map((e) => [e.car, e.data.name, e.data.from]), [[1, 'B', 'A']]);
});

test('what iRacing didn\'t send is reported missing, never made up', () => {
  const cars = [{ idx: 0, grid: 0.012, lap: 90 }, { idx: 1, grid: 0.002, lap: 92 }];
  const result = run({ cars, laps: 4, noStates: true, noFlags: true, noSurface: true, player: 99 }, { trackLengthM: null, playerCarIdx: null });
  for (const name of ['sessionState', 'sessionFlags', 'trackSurface', 'player', 'trackLength']) assert.ok(result.summary.missing.includes(name), name);
  assert.equal(of(result, 'raceStart').length + of(result, 'offTrack').length, 0);
  assert.equal(result.summary.incidentPoints, null);
  assert.ok(result.events.every((e) => e.distanceM === null && !e.involvesUser));
  assert.equal(detectRace(emptyTimeline(), contextOf([])), null);
});

test('the finish: winner, driver, a close one, and gains on the first and last lap', () => {
  const cars = [{ idx: 0, grid: 0.012, lap: 90 }, { idx: 1, grid: 0.002, lap: 91.95 }, { idx: 2, grid: 0.004, lap: 95 }];
  const result = run({ cars, laps: 4 }, { grid: [{ carIdx: 0, position: 3, classPosition: 3 }, { carIdx: 1, position: 1, classPosition: 1 }, { carIdx: 2, position: 2, classPosition: 2 }] });
  assert.equal(of(result, 'finish').find((e) => e.subtype === 'winner').car, 0);
  assert.deepEqual(result.summary.gridPosition, { overall: 3, inClass: 3 });
  assert.equal(result.summary.finishPosition.inClass, 1);
  assert.ok(!result.summary.finishOfficial);
  assert.ok(of(result, 'fastestLap').at(-1).tags.includes('raceFastest'), show(result));
  const photo = run({ cars: [{ idx: 0, grid: 0.0025, lap: 90 }, { idx: 1, grid: 0.002, lap: 90 }], laps: 3 });
  const [close] = of(photo, 'closeFinish');
  assert.ok(close.data.margin < 0.2 && close.tags.includes('lead'), show(photo));
});

test("a replay's coarser samples find the same race", () => {
  // A replay at 16x gives a sample about every 0.27 s of race
  const cars = Array.from({ length: 20 }, (_, i) => ({ idx: i, grid: 0.002 + i * 0.003, lap: 90 + ((i * 7) % 11) * 0.3, does: i === 5 ? [{ from: 400, to: 408, pace: 0.04 }] : [] }));
  const passes = (hz) => of(run({ cars, laps: 8, hz }), 'overtake').map((e) => `${e.car}>${e.others}`).sort();
  assert.ok(passes(10).length > 20);
  assert.deepEqual(passes(3.75), passes(10));
});

test('every event is complete, and the same race gives the same events', () => {
  const options = { cars: Array.from({ length: 20 }, (_, i) => ({ idx: i, grid: i === 0 ? 0.0295 : 0.002 + i * 0.003, lap: 90 + ((i * 7) % 11) * 0.3 })), laps: 8, hz: 5 };
  const result = run(options);
  assert.deepEqual(run(options), result);
  assert.ok(result.events.length > 20);
  for (const e of result.events) {
    assert.ok(e.start <= e.t + 0.01 && e.t <= e.end + 0.01, `${e.type} ${e.start} ${e.t} ${e.end}`);
    assert.ok(e.importance >= 0 && e.importance <= 100 && e.confidence > 0 && e.confidence <= 1);
    assert.ok(e.clip.end > e.clip.start && e.evidence.length > 0, e.type);
    assert.ok(Object.values(e.data).every((v) => typeof v !== 'number' || Number.isFinite(v)));
  }
  assert.equal(result.summary.progress.cars.length, 20);
});

// ------------------------------------------------------------------------------------------------ highlights

const highlights = await import('../src/lib/raceDirector/highlights.ts');
const { viewEvent, matchEvents } = await import('../src/lib/raceDirector/edits.ts');
const { reviewDetector } = await import('../src/lib/raceDirector/review.ts');
const { DEFAULT_RACE_DIRECTOR_SETTINGS, parseRaceDirectorSettings } = await import('../src/lib/raceDirector/settings.ts');

function busyRace() {
  const cars = Array.from({ length: 16 }, (_, i) => ({
    idx: i, grid: i === 0 ? 0.0295 : 0.002 + i * 0.003, lap: 90 + ((i * 7) % 11) * 0.25,
    does: [...(i === 5 ? [{ from: 400, to: 408, pace: 0.04 }] : []), ...(i === 0 ? [{ from: 520, to: 522, surface: 0 }] : [])],
  }));
  const context = contextOf(cars);
  const { events, summary } = detectRace(read(simulate({ cars, laps: 10, hz: 5, incidents: [{ t: 521, add: 1 }] })), context);
  const view = events.map((detected, i) => viewEvent({ id: `e${i}`, detected, custom: null, edits: {}, gone: false }));
  return { cars, view, summary, race: { drivers: context.drivers, playerCarIdx: 0, summary } };
}
const busy = busyRace();

test('every preset makes a storyboard that fits, goes forward and validates', () => {
  const { view, race, summary } = busy;
  for (const preset of highlights.PRESETS) {
    const options = highlights.optionsFor(preset);
    const board = highlights.buildStoryboard(view, race, options);
    assert.ok(board.scenes.length > 0, preset);
    assert.ok(board.seconds <= options.targetSeconds * 1.08 + 5, `${preset}: ${board.seconds} s of ${options.targetSeconds}`);
    const live = board.scenes.filter((s) => !s.replay);
    for (let i = 1; i < live.length; i++) assert.ok(live[i].start >= live[i - 1].end - 0.05, `${preset}: footage shown twice`);
    board.scenes.forEach((s, i) => s.replay && assert.deepEqual(board.scenes[i - 1].events, s.events));
    const check = { cars: new Set(race.drivers.map((d) => d.carIdx)), from: summary.from, to: summary.to, events: new Set(view.map((e) => e.id)) };
    assert.equal(highlights.sceneProblem(board.scenes, check), null, preset);
    assert.equal(highlights.optionsProblem(options, { cars: check.cars, classes: new Set([1]) }), null, preset);
    assert.deepEqual(highlights.buildStoryboard(view, race, options), board);
  }
  const long = highlights.buildStoryboard(view, race, highlights.optionsFor('condensed'));
  const short = highlights.buildStoryboard(view, race, highlights.optionsFor('social'));
  assert.ok(long.seconds > short.seconds * 3);
});

test('the driver decides: included always, excluded and wrong ones never', () => {
  const { view, race } = busy;
  const options = highlights.optionsFor('social');
  const first = highlights.buildStoryboard(view, race, options);
  const out = first.scenes[0].events[0];
  const dull = view.filter((e) => e.type === 'pitStop' || e.importance < 30).at(-1);
  const edited = view.map((e) => (e.id === out ? { ...e, edits: { highlight: 'exclude' } } : e.id === dull.id ? { ...e, edits: { highlight: 'include' } } : e));
  const second = highlights.buildStoryboard(edited, race, options);
  assert.ok(!second.scenes.some((s) => s.events.includes(out)));
  assert.ok(second.scenes.some((s) => s.events.includes(dull.id)));
  assert.ok(!highlights.buildStoryboard(view.map((e) => ({ ...e, edits: { verdict: 'wrong' } })), race, options).scenes.length);
});

test('my race is mine; another driver can be chosen; clip lengths are the driver\'s', () => {
  const { view, race } = busy;
  const byId = new Map(view.map((e) => [e.id, e]));
  const about = (car, options) => highlights.buildStoryboard(view, race, options).scenes.every((s) => s.events.some((id) => byId.get(id).type === 'raceStart' || byId.get(id).car === car || byId.get(id).others.includes(car)));
  assert.ok(about(0, highlights.optionsFor('myRace')));
  assert.ok(about(3, { ...highlights.optionsFor('myRace'), driver: 3 }));
  const options = { ...highlights.optionsFor('overtakes'), scope: 'field', slowMotion: false, alternateAngles: false };
  const longer = { ...options, lengths: { ...options.lengths, overtakeBefore: 14 } };
  const pass = view.find((e) => e.type === 'overtake' && e.t > 200);
  const lead = (o) => pass.t - highlights.buildStoryboard([pass], race, o).scenes[0].start;
  assert.ok(Math.abs(lead(options) - 8) < 0.2, `${lead(options)}`);
  assert.ok(Math.abs(lead(longer) - 14) < 0.2);
});

test('storyboards and options that aren\'t are refused', () => {
  const { view, race, summary } = busy;
  const check = { cars: new Set([0, 1]), from: summary.from, to: summary.to, events: new Set(view.map((e) => e.id)) };
  const good = { id: 's1', events: [view[0].id], type: 'overtake', start: 100, end: 110, car: 0, camera: 'tv', speed: 1, replay: false };
  assert.equal(highlights.sceneProblem([good], check), null);
  for (const [change, field] of [[{ end: 100 }, 'time'], [{ end: 1e6 }, 'time'], [{ start: NaN }, 'time'], [{ car: 9 }, 'car'], [{ camera: 'x' }, 'camera'], [{ speed: 7 }, 'speed'], [{ events: ['no'] }, 'events'], [{ id: '../x' }, 'id']])
    assert.equal(highlights.sceneProblem([{ ...good, ...change }], check), field);
  assert.equal(highlights.sceneProblem([good, good], check), 'id');
  const options = highlights.optionsFor('custom');
  assert.equal(highlights.optionsProblem({ ...options, include: ['everything'] }, { cars: check.cars, classes: new Set() }), 'include');
  assert.equal(highlights.optionsProblem({ ...options, lengths: {} }, { cars: check.cars, classes: new Set() }), 'lengths');
  assert.equal(highlights.optionsProblem(null, { cars: check.cars, classes: new Set() }), 'options');
});

test('events found again keep their identity, each only once', () => {
  const { view } = busy;
  const detected = view.map(({ id, custom, gone, edits, source, ...e }) => e);
  const old = detected.map((e, i) => ({ id: `e${i}`, detected: e, custom: null, edits: {}, gone: false }));
  const matches = matchEvents(old, detected.map((e) => ({ ...e, t: e.t + 0.3 })));
  assert.equal(matches.size, detected.length);
  assert.equal(new Set([...matches.values()].map((e) => e.id)).size, detected.length);
});

test('the detector\'s review: precision from verdicts, and the driver\'s figures against iRacing\'s', () => {
  const { view, summary } = busy;
  const passes = view.filter((e) => e.type === 'overtake').slice(0, 4).map((e) => e.id);
  const events = view.map((e) => (e.id === passes[0] ? { ...e, edits: { verdict: 'wrong' } } : passes.includes(e.id) ? { ...e, edits: { verdict: 'right' } } : e));
  const review = reviewDetector(events, summary, { finishPosition: summary.finishPosition.inClass, incidentPoints: 1 });
  assert.equal(review.precision, 0.75);
  assert.deepEqual(review.checks.map((c) => c.detected === c.official), [true, true]);
});

test('settings: unreadable ones are the narrow defaults', () => {
  for (const raw of [null, 'x', { access: 'everyone' }, { retentionDays: 1 }]) assert.deepEqual(parseRaceDirectorSettings(raw), DEFAULT_RACE_DIRECTOR_SETTINGS);
});

test('the words: every language has every key and placeholder', async () => {
  const load = async (suffix, name) => (await import(`../src/lib/i18n/dictionaries/raceDirectorText${suffix}.ts`))[`raceDirector${name}`];
  const flat = (o, path = '') => (typeof o === 'string' ? [[path, o]] : Object.entries(o).flatMap(([k, v]) => flat(v, `${path}.${k}`)));
  const holes = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  const en = new Map(flat(await load('', 'En')));
  for (const l of ['De', 'Es', 'Fr', 'It', 'Pt']) {
    const other = new Map(flat(await load(l, l)));
    assert.deepEqual([...other.keys()].sort(), [...en.keys()].sort(), l);
    for (const [key, text] of other) assert.equal(holes(text), holes(en.get(key)), `${l} ${key}`);
  }
  // Everything the detector measures has a label, and so does every finer kind
  const { EVENT_TYPES } = await import('../src/lib/raceDirector/types.ts');
  for (const { subtypes } of Object.values(EVENT_TYPES)) for (const s of subtypes) assert.ok(en.has(`.details.subtypes.${s}`), s);
  for (const e of busy.view) for (const key of Object.keys(e.data)) assert.ok(en.has(`.details.data.${key}`), key);
});

test('the page filters: my events keep the start and what I added, and each filter narrows', async () => {
  const { shownEvents, startingFilters } = await import('../src/components/raceDirector/eventFilters.ts');
  const events = busy.view;
  const mine = startingFilters(events, true);
  const shown = shownEvents(events, mine);
  assert.ok(mine.mine && shown.length < events.length);
  assert.ok(shown.some((e) => e.type === 'raceStart'));
  assert.ok(shown.every((e) => e.involvesUser || e.car == null || e.type === 'raceStart'));
  assert.equal(shownEvents(events, { ...mine, mine: false }).length, events.length);
  const other = events.find((e) => !e.involvesUser && e.car != null && e.type !== 'raceStart');
  assert.ok(shownEvents([{ ...other, edits: { bookmarked: true } }], mine).length === 1);
  assert.ok(shownEvents(events, { ...mine, mine: false, driver: 5 }).every((e) => e.car === 5 || e.others.includes(5)));
  assert.ok(shownEvents(events, { ...mine, mine: false, importance: 80 }).every((e) => e.importance >= 80));
  assert.equal(startingFilters(events, false).mine, false);
});

test('laps are counted to the checkered flag, and what ends a lap belongs to it', () => {
  // Quick enough to drive another lap before the recording stops
  const cars = [{ idx: 0, grid: 0.002, lap: 60 }, { idx: 1, grid: 0.006, lap: 62 }];
  const { events, summary } = detectRace(read(simulate({ cars, laps: 4 })), contextOf(cars));
  assert.equal(summary.laps, 4);
  assert.deepEqual(summary.progress.lap, [0, 1, 2, 3, 4]);
  assert.equal(events.find((e) => e.type === 'finish' && e.car === 0).lap, 4);
  assert.equal(events.find((e) => e.type === 'finish' && e.car === 0).pct, 0);
  assert.equal(events.find((e) => e.type === 'fastestLap').lap, 2);
});

// ------------------------------------------------------------------------------------------------ commentary

const say = await import('../src/lib/raceDirector/commentary.ts');
const names = ['Ann Archer', 'Bo Baker', 'Cy Carter', 'Di Dixon', 'Ed Eaton', 'Flo Foster', 'Gus Garner', 'Hal Hooper', 'Ida Irwin', 'Jo Jensen', 'Kit Keller', 'Lou Lawson', 'Max Miller', 'Nan Norris', 'Oz Osborn', 'Pam Porter'];
const talk = {
  meta: { track: 'Road Atlanta', trackConfig: 'Full Course', drivers: busy.race.drivers.map((d, i) => ({ ...d, name: `${names[i]}${i === 3 ? '2' : ''}` })), grid: [{ carIdx: 0, position: 10, classPosition: 10 }], results: [{ carIdx: 0, position: 6, classPosition: 6, bestLapSeconds: 90.5 }, { carIdx: 1, position: 1, classPosition: 1 }], resultsOfficial: false },
  summary: busy.summary, events: busy.view,
};
const board = highlights.buildStoryboard(busy.view, busy.race, highlights.optionsFor('fullRace')).scenes;
const facts = say.raceFacts(talk, 0);

test('commentary: nobody talks over anyone, past the footage, or all the time', () => {
  for (const preset of highlights.PRESETS)
    for (const voices of [{ color: true, reporter: true }, { color: false, reporter: false }]) {
      const { scenes } = highlights.buildStoryboard(busy.view, busy.race, highlights.optionsFor(preset));
      scenes.forEach((scene, i) => {
        const slots = say.planScene(scene, facts.main(scene), { first: i === 0, last: i === scenes.length - 1 }, voices, facts.moments(scene));
        const length = highlights.sceneSeconds(scene);
        slots.reduce((busyTo, s) => {
          assert.ok(s.at >= busyTo - 0.05 && s.at + s.seconds <= length + 0.05, `${preset} ${scene.type} ${JSON.stringify(slots)} of ${length}`);
          return s.at + s.seconds;
        }, 0);
        assert.ok(slots.reduce((n, s) => n + s.seconds, 0) <= length * 0.73);
        assert.ok(slots.length <= say.MAX_PER_SCENE && slots.every((s) => s.intensity >= 1 && s.intensity <= 5));
        if (!voices.color) assert.ok(slots.every((s) => s.speaker !== 'color'));
        if (scene.type === 'pitStop' && !scene.replay && slots.length) assert.equal(slots[0].speaker, voices.reporter ? 'reporter' : 'lead');
      });
    }
});

test('commentary: an overtake is called as it happens', () => {
  const scene = board.find((s) => s.type === 'overtake' && !s.replay && facts.main(s).t - s.start >= 6);
  const slots = say.planScene(scene, facts.main(scene), { first: false, last: false }, { color: true, reporter: true });
  assert.ok(slots.some((s) => s.speaker === 'lead' && Math.abs(s.at - (facts.main(scene).t - scene.start)) < 0.1), JSON.stringify(slots));
});

test('commentary: a long battle is followed all the way, its passes called as they happen', () => {
  const scene = { ...board[0], id: 'long', type: 'battle', replay: false, speed: 1, start: 100, end: 160 };
  const plan = (moments) => say.planScene(scene, null, { first: false, last: false }, { color: true, reporter: false }, moments);
  for (const slots of [plan([]), plan([31.5])]) slots.slice(1).forEach((s, i) => assert.ok(s.at - slots[i].at - slots[i].seconds <= 17, JSON.stringify(slots)));
  assert.ok(plan([31.5]).some((s) => s.at === 31.5 && s.speaker === 'lead'));
});

test('commentary: the facts say who, from where, and how sure, and only the driver\'s verdict overrules them', () => {
  for (const scene of board) {
    const f = facts.sceneFacts(scene);
    assert.ok(f.events.length > 0 && f.drivers.length > 0);
    for (const e of f.events) if (e.what.includes('possible')) assert.equal(e.certainty, 'inferred');
    // Nothing from after the footage
    for (const d of f.drivers) assert.ok(!('finishedPlace' in d));
  }
  assert.ok(JSON.stringify(facts.sceneFacts(board[0])).length < 12_000);
  assert.equal(facts.name(3), 'Di Dixon');
  const wrong = say.raceFacts({ ...talk, events: talk.events.map((e) => ({ ...e, edits: { verdict: 'wrong' } })) }, 0);
  assert.equal(wrong.sceneFacts(board[0]).events.length, 0);
});

test('commentary: names, numbers, places and contact that aren\'t in the facts are refused', () => {
  const scene = board.find((s) => s.type === 'overtake' && !s.replay);
  const given = facts.sceneFacts(scene);
  const [who] = facts.carsOf(scene);
  const outsider = busy.race.drivers.find((d) => !facts.carsOf(scene).includes(d.carIdx) && ![0, 1].includes(d.carIdx)).carIdx;
  const problem = (text) => say.lineProblem({ text, spoken: null }, scene, facts, given);
  assert.equal(problem(`${facts.name(who)} is through!`), null);
  assert.match(problem(`${facts.name(outsider)} is through!`), /unsupportedDriver/);
  assert.match(problem(`${facts.name(who)} by 7.77 seconds.`), /unsupportedNumber/);
  assert.match(problem(`${facts.name(who)}, up to P97.`), /unsupportedNumber/);
  assert.equal(problem(`${facts.name(who)} makes contact and goes by.`), 'unsupportedContact');
  assert.equal(problem(`Kollision! ${facts.name(who)} ist vorbei.`), 'unsupportedContact');
  assert.match(problem(`${facts.name(who)} sets the fastest lap.`), /unsupportedFastestLap/);
  assert.equal(problem(''), 'empty');
  const possible = busy.view.find((e) => e.type === 'possibleContact' || e.type === 'possibleMultiCarIncident');
  if (possible) assert.equal(say.lineProblem({ text: 'There may have been contact.', spoken: null }, { ...scene, events: [possible.id] }, facts, given), null);
});

const line = (scene, extra = {}) => ({ id: `${scene.id}-1`, scene: scene.id, key: say.sceneKey(scene), speaker: 'lead', text: 'Side by side they go into the corner.', spoken: null, at: 1, intensity: 3, edited: false, ...extra });

test('commentary: placed by the voices\' real lengths, never over each other', () => {
  const [a, b] = [{ ...board[0], id: 'a', start: 100, end: 110, speed: 1 }, { ...board[0], id: 'b', start: 200, end: 210, speed: 1 }];
  const lines = [line(a, { at: 1 }), line(a, { id: 'a-2', at: 4 }), line(b, { at: 0.5 })];
  const lengths = new Map([['a-1', 4], ['a-2', 4], ['b-1', 3]]);
  const placed = say.placeScript([a, b], lines, lengths);
  placed.reduce((to, p) => {
    assert.equal(p.problem, null);
    assert.ok(p.measured && p.start >= to, JSON.stringify(placed));
    return p.start + p.seconds;
  }, 0);
  assert.equal(placed[2].start, 10 + placed[2].at);
  // One that can't fit is left out, says by how much, and doesn't push the others about
  const long = say.placeScript([a, b], lines, new Map([...lengths, ['a-2', 14]]));
  assert.equal(long.find((p) => p.id === 'a-2').problem, 'tooLong');
  assert.ok(long.find((p) => p.id === 'a-2').over > 0);
  assert.equal(long.find((p) => p.id === 'b-1').problem, null);
  // The last line never outlives the video
  assert.equal(say.placeScript([a], [line(a, { at: 9 })], new Map([['a-1', 3]]))[0].problem, null);
  assert.ok(say.placeScript([a], [line(a, { at: 9 })], new Map([['a-1', 3]]))[0].start + 3 <= 10);
  // Of a scene that changed or went, not at all; another camera changes nothing
  assert.equal(say.placeScript([{ ...a, end: 112 }], [line(a)], lengths)[0].problem, 'sceneChanged');
  assert.equal(say.placeScript([b], [line(a)], lengths)[0].problem, 'sceneGone');
  assert.equal(say.placeScript([{ ...a, camera: 'overhead' }], [line(a)], lengths)[0].problem, null);
});

test('commentary: the driver\'s changes are checked, and remembered as theirs', () => {
  const [scene] = board;
  const old = [line(scene)];
  const merge = (change, scenes = board) => say.mergeSegments([{ ...old[0], ...change }], old, scenes);
  assert.deepEqual(merge({}), old);
  const [edited] = merge({ text: 'New words\u0000 here.' });
  assert.equal(edited.text, 'New words here.');
  assert.equal(edited.edited, true);
  for (const [change, wrong] of [[{ text: ' ' }, 'text'], [{ text: 'x'.repeat(500) }, 'text'], [{ speaker: 'me' }, 'speaker'], [{ at: -1 }, 'at'], [{ intensity: 9 }, 'intensity'], [{ id: '../x' }, 'segments']])
    assert.equal(merge(change), wrong);
  assert.equal(say.mergeSegments([line(scene, { id: 'new', scene: 'nowhere' })], old, board), 'scene');
  // A changed scene's line stays out until the driver keeps or rewrites it
  const moved = [{ ...scene, end: scene.end + 2 }, ...board.slice(1)];
  assert.equal(merge({}, moved)[0].key, old[0].key);
  assert.equal(merge({ keep: true }, moved)[0].key, say.sceneKey(moved[0]));
  assert.equal(merge({ text: 'Again.' }, moved)[0].key, say.sceneKey(moved[0]));
});

test('commentary: the voice\'s spelling must be the same line', () => {
  assert.equal(say.spokenFor('Up to P4 on lap 12.', 'Up to P four on lap twelve.'), 'Up to P four on lap twelve.');
  assert.equal(say.spokenFor('Up to P4.', 'Up to P4.'), null);
  assert.equal(say.spokenFor('Up to P4.', `Something else entirely, ${'and more '.repeat(10)}`), null);
});

// ------------------------------------------------------------------------------------------------ graphics

const graphics = await import('../src/lib/raceDirector/graphics.ts');
const { buildRaceModel } = await import('../src/lib/raceDirector/raceModel.ts');
const { raceDirectorEn } = await import('../src/lib/i18n/dictionaries/raceDirectorText.ts');
const GRAPHICS_FIXTURE = new URL('./fixtures/race-graphics.json', import.meta.url);

// The busy race with everything the graphics can show: a grid, results, a map and the driver's own laps
function drawnRace() {
  const { cars, race, summary, view } = busy;
  const timeline = read(simulate({ cars, laps: 10, hz: 5, incidents: [{ t: 521, add: 1 }] }));
  const model = buildRaceModel(timeline, contextOf(cars));
  const order = summary.progress.cars.map((c) => ({ carIdx: c.car, place: c.overall.at(-1) })).sort((a, b) => a.place - b.place);
  const models = ['Porsche 911 GT3 R (992)', 'Ferrari 296 GT3', 'BMW M4 GT3 EVO'];
  const meta = {
    ...talk.meta, playerCarIdx: 0, startedAt: '2026-12-29T19:30:00.000Z', car: models[0], carClass: null, scheduledLaps: 10,
    drivers: talk.meta.drivers.map((d, i) => ({ ...d, car: models[i % 3], isPlayer: i === 0 })),
    grid: [...cars].sort((a, b) => a.grid - b.grid).map((c, i) => ({ carIdx: c.idx, position: i + 1, classPosition: i + 1 })),
    results: order.map(({ carIdx, place }, i) => ({ carIdx, position: place, classPosition: place, lapsComplete: i > 13 ? 9 : 10, lapsLed: 0, incidents: 0, bestLapSeconds: 90 + i * 0.137, gapSeconds: i * 1.873, reasonOut: null })), resultsOfficial: true,
  };
  // A lap file's columns at 60 Hz, the place on the track the timeline's own
  const track = timeline.cars.get(0);
  const lap = (from, to, moved = 0) => {
    const times = Array.from({ length: Math.round((to - from) * 60) }, (_, i) => from + i / 60);
    const pcts = times.map((t) => ((graphics.pctAt(track, t * 1000) ?? 0) + moved) % 1);
    return { sessionTimes: times, pcts, speeds: pcts.map((p) => 50 + 22 * Math.sin(6 * Math.PI * p)), throttles: pcts.map((p) => Math.max(0, Math.min(1, 0.7 + Math.sin(6 * Math.PI * p)))), brakes: pcts.map((p) => Math.max(0, -Math.sin(6 * Math.PI * p) * 0.9)), steerings: pcts.map((p) => Math.sin(8 * Math.PI * p) * 0.9), gears: pcts.map((p) => 3 + Math.round(1.5 + 1.5 * Math.sin(6 * Math.PI * p))), rpms: pcts.map((p) => 6500 + 1500 * Math.sin(30 * p)) };
  };
  const options = highlights.optionsFor('myRace');
  const { scenes } = highlights.buildStoryboard(view, race, options);
  const outline = { kind: 'latlon', points: JSON.parse(readFileSync(new URL('./fixtures/road-atlanta-outline.json', import.meta.url), 'utf8')).points };
  const areas = contextOf(cars).areas;
  const text = { words: raceDirectorEn.graphics, names: (type) => raceDirectorEn.types[type].name, locale: 'en', units: 'standard' };
  const of = (picked, laps, extra = {}) => graphics.raceGraphics({ meta: { ...meta, ...extra }, summary, events: view, areas, timeline, model, outline, scenes: picked, laps }, text);
  return { scenes, lap, of, model, timeline, meta };
}
const drawn = drawnRace();

test('graphics: the running order, the gaps and the lap are the ones on the road', () => {
  const { scenes, of, model } = drawn;
  const g = of(scenes, []);
  assert.equal(g.scenes.length, scenes.length);
  assert.equal(g.grid.length, 16);
  assert.equal(g.results[0].gap, '');
  assert.equal(g.results.at(-1).gap, '+1 LAP');
  assert.equal(g.map.points.length, 250);
  assert.ok(g.map.points.flat().every((n) => n >= 0 && n <= 1));
  assert.equal(g.cars[0].color, '#DE3341');
  assert.equal(g.cars[3].short, 'DIXON');
  for (const [i, scene] of g.scenes.entries())
    for (const row of scene.order) {
      assert.ok(row.t >= scenes[i].start && row.t < scenes[i].end);
      assert.equal(new Set(row.cars).size, row.cars.length);
      if (row.t < model.green) {
        assert.deepEqual(row.cars, g.grid);
        assert.ok(row.gaps.every((x) => x === ''));
        continue;
      }
      const k = model.stepAt(row.t);
      for (let n = 1; n < row.cars.length; n++) assert.ok(model.byIdx.get(row.cars[n - 1]).progress[k] >= model.byIdx.get(row.cars[n]).progress[k]);
      const seconds = row.gaps.filter((x) => /^\+\d+\.\d$/.test(x)).map(Number);
      assert.deepEqual(seconds, [...seconds].sort((a, b) => a - b));
    }
  assert.match(g.scenes[0].order.at(-1).head, /^LAP 1\/10$/);
  assert.ok(g.scenes.some((s) => s.moments.some((m) => m.kind === 'overtake' && m.car !== null && m.other !== null)));
});

test('graphics: a gap is the time since the car ahead was there', () => {
  const cars = [{ idx: 0, grid: 0.002, lap: 90 }, { idx: 1, grid: 0.006, lap: 90 }];
  const model = buildRaceModel(read(simulate({ cars, laps: 4, hz: 5 })), contextOf(cars));
  const [ahead, behind] = [model.byIdx.get(0), model.byIdx.get(1)];
  for (const t of [100, 150, 200]) {
    const gap = graphics.gapAt(model, ahead, behind, t);
    assert.ok(gap.seconds > 0.05 && gap.seconds < 3, JSON.stringify(gap));
    const k = model.stepAt(t);
    assert.ok(Math.abs(ahead.progress[model.stepAt(t - gap.seconds)] - behind.progress[k]) < 0.008);
  }
  assert.equal(graphics.gapAt(model, ahead, behind, 10), null);
  assert.equal(graphics.gapAt(model, behind, ahead, 150), null);
});

test("graphics: pedals are only the driver's own, and only from a lap that was there at that moment", () => {
  const { of, lap } = drawn;
  const scene = { id: 'a', type: 'battle', start: 300, end: 312, car: 0 };
  const [shown] = of([scene], [lap(280, 370)]).scenes;
  assert.equal(shown.inputs.rows.length, 121);
  assert.ok(shown.inputs.rows.every((r) => r?.length === 6));
  assert.equal(of([{ ...scene, car: 1 }], [lap(280, 370)]).scenes[0].inputs, null);
  assert.equal(of([scene], [lap(280, 370, 0.02)]).scenes[0].inputs, null, 'a lap from another moment');
  assert.equal(of([scene], [lap(100, 190)]).scenes[0].inputs, null);
  assert.equal(of([scene], []).scenes[0].inputs, null);
  const half = of([scene], [lap(306, 390)]).scenes[0].inputs.rows;
  assert.equal(half[0], null);
  assert.ok(half.at(-1));
  assert.equal(of([scene], [lap(280, 370)], { playerCarIdx: -1 }).scenes[0].inputs, null);
});

test('graphics: names, words and what is missing', () => {
  assert.equal(graphics.shortName('John Smith Jr2'), 'SMITH');
  assert.equal(graphics.shortName('Zoë'), 'ZOË');
  const { of, scenes } = drawn;
  const bare = of(scenes.slice(0, 1), [], { grid: [], results: [], scheduledLaps: null });
  assert.deepEqual([bare.grid, bare.results], [[], []]);
  assert.match(bare.scenes[0].order.at(-1).head, /^LAP 1$/);
  assert.equal(graphics.flatOutline({ kind: 'latlon', points: [[1, 2]] }), null);
});

// What the collector's tests draw from (GraphicsDirectorTests.cs). UPDATE_FIXTURES=1 writes it again
test('graphics: the shape the collector reads', () => {
  const { scenes, of, lap } = drawn;
  const picked = [scenes[0], ...['overtake', 'battle', 'offTrack'].map((type) => scenes.find((s) => s.type === type)).filter(Boolean), scenes.at(-1)].filter((s, i, all) => all.indexOf(s) === i);
  const made = { scenes: picked.map(({ id, type, start, end, car, camera, speed, replay }) => ({ id, type, start, end, car, camera, speed, replay, label: type })), graphics: of(picked, [lap(100, 200), lap(980, 1030)]) };
  if (process.env.UPDATE_FIXTURES) writeFileSync(GRAPHICS_FIXTURE, JSON.stringify(made));
  assert.deepEqual(JSON.parse(JSON.stringify(made)), JSON.parse(readFileSync(GRAPHICS_FIXTURE, 'utf8')));
});
