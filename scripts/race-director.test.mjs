// AI Race Director: the timeline format, what the race event detector finds and what it doesn't (npm run test:race-director).
// Every race here is simulated (scripts/lib/simulatedRace.mjs). docs/ai-race-director.md
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
