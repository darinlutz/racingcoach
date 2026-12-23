// Visual Coaching's engine (src/lib/visualCoaching/): segments, alignment, evidence, the lesson schema and validator,
// the timeline and the playback clock. npm run test:visual-coaching. Synthetic laps only: these test the engine's
// arithmetic, never stand in for telemetry anywhere in the product.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segmentFromLap, originOf, project } from '../src/lib/visualCoaching/segment.ts';
import { channelOnGrid, deltaAtDistance, frameAtDistance, frameAtTime, indexOf, sharedDistanceGrid, timeAtDistance } from '../src/lib/visualCoaching/align.ts';
import { cornerDirection, lessonEvidence, peakSteering, peakSteeringRate, steeringEvidence, steeringReversals } from '../src/lib/visualCoaching/evidence.ts';
import { assessTemplates, TEMPLATES } from '../src/lib/visualCoaching/templates.ts';
import { pedalFinding } from '../src/lib/visualCoaching/brakeThrottleLesson.ts';
import { lineFinding } from '../src/lib/visualCoaching/racingLineLesson.ts';
import { trailFinding } from '../src/lib/visualCoaching/trailBrakingLesson.ts';
import { keyPhase, timeLossFinding } from '../src/lib/visualCoaching/timeLossLesson.ts';
import { formatters } from '../src/lib/visualCoaching/format.ts';
import { lessonChannels, validateLesson, ACTION_REGISTRY } from '../src/lib/visualCoaching/lessonSchema.ts';
import { buildSteeringLesson, steeringFinding } from '../src/lib/visualCoaching/pocLesson.ts';
import { chapterIndexAt, lessonStateAt, nextChapterStart, PlaybackClock, previousChapterStart } from '../src/lib/visualCoaching/timeline.ts';
import { packSegment, unpackSegment } from '../src/lib/visualCoaching/payload.ts';
import {
  allowedNumbers, answerProblems, applyGenerated, currentStatus, evidenceFact, evidenceFingerprint, generatorPrompt, lockedChapters, unsupportedNumbers, STALE_GENERATION_MS,
} from '../src/lib/visualCoaching/generatorRules.ts';
import { visualCoachingEn } from '../src/lib/i18n/dictionaries/visualCoachingText.ts';
import { visualCoachingDe } from '../src/lib/i18n/dictionaries/visualCoachingTextDe.ts';
import { visualCoachingPt } from '../src/lib/i18n/dictionaries/visualCoachingTextPt.ts';
import { visualCoachingEs } from '../src/lib/i18n/dictionaries/visualCoachingTextEs.ts';
import { visualCoachingFr } from '../src/lib/i18n/dictionaries/visualCoachingTextFr.ts';
import { visualCoachingIt } from '../src/lib/i18n/dictionaries/visualCoachingTextIt.ts';

const LENGTH_M = 1000;
const N = 3000; // samples in the lap
const LAP_S = 50;
const DEG = Math.PI / 180;

// A lap round a 1000 m track: a corner from 40% to 60% with a smooth steering arc of `peakDeg` (and, for `wobble`,
// small corrections on top), speeds dipping through it, and positions on a circle near Le Castellet.
function syntheticLap({ peakDeg = 60, wobble = 0, slow = 0, positions = true, brakeFrom = 0.35, brakeTo = 0.42, pickupAt = 0.5, radius = 1 } = {}) {
  const pcts = [], brakes = [], speeds = [], throttles = [], steerings = [], lats = [], lons = [], gears = [];
  for (let i = 0; i < N; i++) {
    const p = i / N;
    pcts.push(p);
    const inCorner = p > 0.4 && p < 0.6;
    const phase = inCorner ? (p - 0.4) / 0.2 : 0;
    const arc = inCorner ? Math.sin(Math.PI * phase) : 0;
    const corrections = inCorner ? wobble * Math.sin(2 * Math.PI * 6 * phase) : 0;
    steerings.push((peakDeg * arc + corrections) * DEG);
    speeds.push(40 - 15 * arc - slow * arc);
    brakes.push(p > brakeFrom && p < brakeTo ? 0.8 : 0);
    throttles.push(p > brakeFrom && p < pickupAt ? 0 : inCorner && p < pickupAt + 0.02 ? 0.5 : 1);
    gears.push(inCorner ? 3 : 5);
    const angle = 2 * Math.PI * p;
    lats.push(positions ? 43.25 + radius * 0.0014 * Math.sin(angle) : NaN);
    lons.push(positions ? 5.79 + radius * 0.0019 * Math.cos(angle) : NaN);
  }
  return { pcts, brakes, speeds, throttles, steerings, lats, lons, gears };
}

function pair(driverOptions = {}, referenceOptions = {}) {
  const d = syntheticLap(driverOptions);
  const r = syntheticLap(referenceOptions);
  const origin = originOf(d, 0.3, 0.7);
  const range = { startPct: 0.3, endPct: 0.7, lengthM: LENGTH_M, origin };
  return {
    driver: segmentFromLap(d, LAP_S, { source: 'driver', ...range }),
    reference: segmentFromLap(r, LAP_S - 1, { source: 'reference', ...range }),
  };
}

// The corner, in meters from the segment's start (30% of the lap)
const AREA = { fromM: 100, toM: 300 };

test('a segment measures distance along the track and time from its start line', () => {
  const { driver } = pair();
  assert.ok(driver);
  assert.ok(Math.abs(driver.lengthM - 400) < 1e-6);
  assert.ok(Math.abs(driver.dist[0]) < 1, 'starts at the start line');
  assert.ok(Math.abs(driver.dist.at(-1) - 400) < 1, 'ends at the end line');
  assert.ok(Math.abs(driver.seconds - LAP_S * 0.4) < 0.05);
  for (let i = 1; i < driver.dist.length; i++) assert.ok(driver.dist[i] > driver.dist[i - 1]);
  assert.equal(driver.available.position, true);
  assert.deepEqual(driver.quality.missing, []);
  // Steering in degrees, + left, as iRacing records it
  assert.ok(Math.abs(Math.max(...driver.steering) - 60) < 0.5);
});

test('a lap without positions is told apart, never given a line', () => {
  const d = syntheticLap({ positions: false });
  const seg = segmentFromLap(d, LAP_S, { source: 'driver', startPct: 0.3, endPct: 0.7, lengthM: LENGTH_M, origin: originOf(d, 0.3, 0.7) });
  assert.equal(seg.available.position, false);
  assert.ok(seg.quality.missing.includes('position'));
  assert.ok(seg.x.every((v) => Number.isNaN(v)));
  assert.equal(lessonChannels(seg).has('line'), false);
});

test('a segment across the start/finish line is unwrapped, or refused when the lap doesn’t hold it', () => {
  const d = syntheticLap();
  // The lap file stops at the line: the stretch after it isn't in this lap, so nothing is stitched together
  assert.equal(segmentFromLap(d, LAP_S, { source: 'driver', startPct: 0.9, endPct: 0.1, lengthM: LENGTH_M, origin: null }), null);
  // A lap file that runs on past the line holds it
  for (let i = 0; i < N * 0.15; i++) {
    for (const key of Object.keys(d)) d[key].push(key === 'pcts' ? 1 + i / N : d[key][i]);
  }
  const seg = segmentFromLap(d, LAP_S, { source: 'driver', startPct: 0.9, endPct: 0.1, lengthM: LENGTH_M, origin: null });
  assert.ok(seg);
  assert.ok(Math.abs(seg.lengthM - 200) < 1e-6);
  for (let i = 1; i < seg.dist.length; i++) assert.ok(seg.dist[i] > seg.dist[i - 1], 'distance keeps rising across the line');
});

test('projection: meters east and north of the origin', () => {
  const [x, y] = project(43.251, 5.79, { lat: 43.25, lon: 5.79 });
  assert.ok(Math.abs(x) < 1e-6);
  assert.ok(Math.abs(y - 111.2) < 0.5);
});

test('alignment: by distance both cars are at one place, by time at one elapsed time', () => {
  const { driver, reference } = pair();
  assert.equal(indexOf(driver.dist, -1e9), 0);
  assert.equal(indexOf(driver.dist, 1e9), driver.dist.length - 1);
  const a = frameAtDistance(driver, 200);
  const b = frameAtDistance(reference, 200);
  assert.ok(Math.abs(a.dist - 200) < 1e-6 && Math.abs(b.dist - 200) < 1e-6);
  assert.ok(Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5, 'same place on the same line');
  const t = frameAtTime(driver, 5);
  assert.ok(Math.abs(t.time - 5) < 1e-6);
  assert.ok(Number.isInteger(t.gear), 'gear is never interpolated');
  // The reference lap is 1 s quicker over 50 s: about 0.4 s over these 400 m, 0.2 s by halfway
  const delta = deltaAtDistance(driver, reference, 200);
  assert.ok(delta > 0.15 && delta < 0.25, `delta ${delta}`);
  assert.ok(timeAtDistance(driver, 200) > timeAtDistance(reference, 200));
  const grid = sharedDistanceGrid(driver, reference, 1);
  assert.ok(grid.length > 390 && grid[0] >= 0);
  assert.equal(channelOnGrid(driver, 'speed', grid).length, grid.length);
});

test('evidence: peak steering, rate and reversals measured from the samples', () => {
  const { driver, reference } = pair({ wobble: 6 }, {});
  const peak = peakSteering(driver, AREA.fromM, AREA.toM);
  assert.ok(peak.deg > 60 && peak.deg < 70, `peak ${peak.deg}`);
  const refPeak = peakSteering(reference, AREA.fromM, AREA.toM);
  assert.ok(Math.abs(refPeak.deg - 60) < 0.5);
  assert.ok(Math.abs(refPeak.atM - 200) < 2, 'the smooth arc peaks mid-corner');
  const smooth = steeringReversals(reference, AREA.fromM, AREA.toM);
  assert.equal(smooth.count, 1, 'a smooth arc turns back once, at its peak');
  assert.ok(Math.abs(smooth.atM[0] - 200) < 2);
  assert.ok(steeringReversals(driver, AREA.fromM, AREA.toM).count >= 5, 'the wobble shows as corrections');
  // Below CORNERING_DEG the car is going straight: wriggles there aren't corrections
  const straight = pair({ peakDeg: 0, wobble: 4 }).driver;
  assert.equal(steeringReversals(straight, AREA.fromM, AREA.toM).count, 0);
  assert.ok(peakSteeringRate(driver, AREA.fromM, AREA.toM).degPerS > peakSteeringRate(reference, AREA.fromM, AREA.toM).degPerS);
});

test('evidence ids are stable and every value comes from a lap', () => {
  const { driver, reference } = pair({ wobble: 6 }, {});
  const evidence = steeringEvidence(driver, reference, AREA.fromM, AREA.toM);
  const ids = evidence.map((e) => e.id);
  for (const id of ['ev-area-time', 'ev-peak-steering', 'ev-reversals', 'ev-min-speed']) assert.ok(ids.includes(id), id);
  assert.equal(new Set(ids).size, ids.length);
  for (const e of evidence) {
    assert.ok(e.driverValue === null || Number.isFinite(e.driverValue));
    assert.ok(e.fromM >= AREA.fromM - 1e-6 && e.toM <= AREA.toM + 1e-6);
  }
  assert.equal(steeringFinding(evidence), 'corrections');
  assert.equal(steeringFinding(steeringEvidence(reference, reference, AREA.fromM, AREA.toM)), 'similar');
});

function lesson(driverOptions = { wobble: 6 }, referenceOptions = {}, text = visualCoachingEn) {
  const { driver, reference } = pair(driverOptions, referenceOptions);
  const evidence = steeringEvidence(driver, reference, AREA.fromM, AREA.toM);
  const definition = buildSteeringLesson({
    driver, reference, evidence,
    track: { key: 'paulricard gp', name: 'Circuit Paul Ricard' },
    car: 'Lamborghini Temerario GT3',
    area: { name: 'T1-2', ...AREA },
    driverLapId: 1, referenceId: 'ref', text: text.lesson, units: 'metric', locale: 'en-US',
  });
  const ctx = {
    evidenceIds: new Set(evidence.map((e) => e.id)),
    channels: { driver: lessonChannels(driver), reference: lessonChannels(reference) },
    maxSeconds: Math.max(driver.seconds, reference.seconds),
  };
  return { definition, ctx, driver, reference };
}

test('the steering lesson is valid and deterministic', () => {
  const a = lesson();
  assert.deepEqual(validateLesson(a.definition, a.ctx), []);
  assert.deepEqual(lesson().definition, a.definition, 'same laps, same lesson');
  const { chapters, durationMs } = a.definition;
  assert.equal(chapters[0].startMs, 0);
  assert.equal(chapters.at(-1).endMs, durationMs);
  for (const action of a.definition.actions) assert.ok(action.type in ACTION_REGISTRY);
  for (const text of [visualCoachingDe, visualCoachingPt, visualCoachingEs, visualCoachingFr, visualCoachingIt]) {
    const l = lesson(undefined, undefined, text);
    assert.deepEqual(validateLesson(l.definition, l.ctx), [], 'valid in every language');
  }
  for (const finding of [{ wobble: 0, peakDeg: 80 }, { wobble: 0, peakDeg: 40 }, { wobble: 0 }]) {
    const l = lesson(finding);
    assert.deepEqual(validateLesson(l.definition, l.ctx), []);
  }
});

test('the validator refuses what isn’t in the approved schema', () => {
  const { definition, ctx } = lesson();
  const broken = (change) => {
    const copy = structuredClone(definition);
    change(copy);
    return validateLesson(copy, ctx);
  };
  assert.ok(broken((d) => d.actions.push({ type: 'runScript', startMs: 0, endMs: 10, code: 'alert(1)' })).length > 0, 'unknown action');
  assert.ok(broken((d) => (d.actions[0].onClick = 'x')).length > 0, 'unknown field');
  assert.ok(broken((d) => (d.narration[0].text = '<script>alert(1)</script>')).length > 0, 'markup in text');
  assert.ok(broken((d) => (d.title = 'javascript:alert(1)')).length > 0, 'script URL in text');
  assert.ok(broken((d) => d.actions.push({ type: 'showMeasurement', startMs: 0, endMs: 10, evidenceId: 'ev-made-up' })).length > 0, 'evidence that wasn’t measured');
  assert.ok(broken((d) => d.actions.push({ type: 'zoomCorner', startMs: 0, endMs: 10, fromM: -500, toM: 9000 })).length > 0, 'meters outside the segment');
  assert.ok(broken((d) => (d.chapters[1].startMs += 5)).length > 0, 'a gap between chapters');
  assert.ok(broken((d) => (d.durationMs = 10 * 60 * 1000)).length > 0, 'too long');
  assert.ok(broken((d) => (d.template = 'freeform')).length > 0, 'unknown template');
  assert.ok(validateLesson(null, ctx).length > 0);
  // A channel the lap doesn't have can't be highlighted
  const noLine = { ...ctx, channels: { ...ctx.channels, driver: new Set([...ctx.channels.driver].filter((c) => c !== 'steering')) } };
  assert.ok(validateLesson(definition, noLine).length > 0);
});

test('the timeline: chapters, layout, overlays and cursor at any moment', () => {
  const { definition } = lesson();
  const { chapters } = definition;
  assert.equal(chapterIndexAt(chapters, 0), 0);
  assert.equal(chapterIndexAt(chapters, definition.durationMs + 1000), chapters.length - 1);
  const critical = chapters.findIndex((c) => c.scene === 'critical-moment');
  const state = lessonStateAt(definition, chapters[critical].startMs + 100);
  assert.equal(state.chapterIndex, critical);
  assert.equal(state.layout, 'wheels');
  assert.equal(state.holding, true);
  assert.ok(state.overlays.some((o) => o.type === 'showMeasurement'));
  const replay = chapters.findIndex((c) => c.scene === 'expert-replay');
  assert.equal(lessonStateAt(definition, chapters[replay].startMs + 100).cursor.mode, 'time');
  assert.equal(lessonStateAt(definition, chapters[1].startMs + 100).cursor.mode, 'distance');
  // Previous goes to this chapter's start, or the one before when just past it
  assert.equal(previousChapterStart(chapters, chapters[2].startMs + 5000), chapters[2].startMs);
  assert.equal(previousChapterStart(chapters, chapters[2].startMs + 200), chapters[1].startMs);
  assert.equal(nextChapterStart(chapters, 0, definition.durationMs), chapters[1].startMs);
});

test('the playback clock: play, pause, rate, seek, step and loop', () => {
  let now = 0;
  const clock = new PlaybackClock(10_000, () => now);
  assert.equal(clock.time(), 0);
  clock.play();
  now = 1000;
  assert.equal(clock.time(), 1000);
  clock.setRate(2);
  now = 2000;
  assert.equal(clock.time(), 3000, 'the rate applies from when it changed');
  clock.pause();
  now = 5000;
  assert.equal(clock.time(), 3000);
  clock.step(60);
  assert.ok(Math.abs(clock.time() - 4000) < 1e-6);
  clock.seek(20_000);
  assert.equal(clock.time(), 10_000);
  clock.setLoop({ startMs: 1000, endMs: 2000 });
  clock.seek(1500);
  clock.setRate(1);
  clock.play();
  now += 700;
  assert.ok(Math.abs(clock.time() - 1200) < 1e-6, 'goes round the loop');
});

test('packing keeps the values a lesson shows and missing ones missing', () => {
  const d = syntheticLap();
  d.speeds[1300] = NaN;
  const seg = segmentFromLap(d, LAP_S, { source: 'driver', startPct: 0.3, endPct: 0.7, lengthM: LENGTH_M, origin: originOf(d, 0.3, 0.7) });
  const back = unpackSegment(JSON.parse(JSON.stringify(packSegment(seg))));
  assert.equal(back.speed.length, seg.speed.length);
  assert.ok(back.speed.some((v) => Number.isNaN(v)), 'a missing sample stays missing, never 0');
  for (let i = 0; i < seg.dist.length; i += 97) {
    assert.ok(Math.abs(back.dist[i] - seg.dist[i]) < 0.06);
    if (Number.isFinite(seg.steering[i])) assert.ok(Math.abs(back.steering[i] - seg.steering[i]) < 0.06);
  }
});

const byId = (evidence, id) => evidence.find((e) => e.id === id);

test('pedal evidence: brakepoint, pickup and coasting from each lap’s own events', () => {
  const { driver, reference } = pair({ brakeFrom: 0.33 }, {});
  const evidence = lessonEvidence(driver, reference, AREA.fromM - 80, AREA.toM);
  const bp = byId(evidence, 'ev-brake-point');
  assert.equal(bp.unit, 'position');
  // 2% of a 1000 m lap earlier
  assert.ok(Math.abs(bp.driverValue - bp.referenceValue + 20) < 1.5, `${bp.driverValue - bp.referenceValue}`);
  assert.equal(pedalFinding(evidence), 'brakeEarly');
  const peak = byId(evidence, 'ev-peak-brake');
  assert.ok(Math.abs(peak.driverValue - 0.8) < 1e-9);
  const late = pair({ pickupAt: 0.54 }, {});
  assert.equal(pedalFinding(lessonEvidence(late.driver, late.reference, AREA.fromM - 80, AREA.toM)), 'throttleLate');
  const same = pair();
  assert.equal(pedalFinding(lessonEvidence(same.driver, same.reference, AREA.fromM - 80, AREA.toM)), 'similar');
});

test('trail braking: brake at turn-in and braking while turning', () => {
  const { driver, reference } = pair({ brakeTo: 0.4 }, { brakeTo: 0.43 });
  const evidence = lessonEvidence(driver, reference, AREA.fromM - 80, AREA.toM);
  const atTurnIn = byId(evidence, 'ev-brake-at-turn-in');
  assert.equal(atTurnIn.driverValue, 0);
  assert.ok(atTurnIn.referenceValue > 0.5);
  const trail = byId(evidence, 'ev-trail-brake');
  assert.equal(trail.driverValue, 0);
  assert.ok(trail.referenceValue > 15, `${trail.referenceValue}`);
  assert.ok(['releasedEarly', 'noTrail'].includes(trailFinding(evidence)));
});

test('the line: which way the corner turns, and the driver inside or outside the reference', () => {
  const { driver, reference } = pair({ radius: 1.03 }, {});
  // Positions go anticlockwise round the circle: a left-hander
  assert.equal(cornerDirection(reference, AREA.fromM, AREA.toM), 1);
  const evidence = lessonEvidence(driver, reference, AREA.fromM, AREA.toM);
  const apex = byId(evidence, 'ev-line-apex');
  assert.ok(apex.driverValue < -3 && apex.driverValue > -6, `outside by ${apex.driverValue}`);
  assert.equal(apex.referenceValue, 0);
  assert.equal(lineFinding(evidence), 'outside');
  const inside = pair({ radius: 0.97 }, {});
  assert.equal(lineFinding(lessonEvidence(inside.driver, inside.reference, AREA.fromM, AREA.toM)), 'inside');
  const same = pair();
  assert.equal(lineFinding(lessonEvidence(same.driver, same.reference, AREA.fromM, AREA.toM)), 'similar');
  // No positions, no line evidence
  const none = pair({ positions: false }, {});
  assert.equal(lessonEvidence(none.driver, none.reference, AREA.fromM, AREA.toM).filter((e) => e.metric === 'lineOffset').length, 0);
});

test('time loss: the phases are in order and the key one is among them', () => {
  const { driver, reference } = pair({ slow: 5 }, {});
  const evidence = lessonEvidence(driver, reference, AREA.fromM - 80, AREA.toM);
  const phases = evidence.filter((e) => e.metric === 'phaseTime');
  assert.ok(phases.length >= 2);
  for (let i = 1; i < phases.length; i++) assert.ok(phases[i].fromM >= phases[i - 1].toM - 1e-6, 'in order, never overlapping');
  const k = keyPhase(evidence);
  assert.equal(k.gaining, false);
  assert.ok(phases.includes(k.key));
  assert.notEqual(timeLossFinding(evidence), 'gain');
});

test('brake figures are said as the coaches say them: 5 % steps, whole meters or 5 ft', () => {
  const metric = formatters('metric', 'en-US');
  assert.equal(metric.brake(0.62), '60 %');
  assert.equal(metric.placeChange(12.4), '12 m');
  assert.equal(metric.placeChange(-12.6), '13 m');
  const standard = formatters('standard', 'en-US');
  assert.equal(standard.placeChange(12.4), '40 ft');
});

function templateLesson(template, driverOptions, referenceOptions = {}, text = visualCoachingEn, area = { fromM: AREA.fromM - 80, toM: AREA.toM }) {
  const { driver, reference } = pair(driverOptions, referenceOptions);
  const evidence = lessonEvidence(driver, reference, area.fromM, area.toM);
  const definition = TEMPLATES.find((t) => t.id === template).build({
    driver, reference, evidence,
    track: { key: 'paulricard gp', name: 'Circuit Paul Ricard' },
    car: 'Lamborghini Temerario GT3',
    area: { name: 'T1-2', ...area },
    driverLapId: 1, referenceId: 'ref', text: text.lesson, units: 'metric', locale: 'en-US',
  });
  const ctx = {
    evidenceIds: new Set(evidence.map((e) => e.id)),
    channels: { driver: lessonChannels(driver), reference: lessonChannels(reference) },
    maxSeconds: Math.max(driver.seconds, reference.seconds),
  };
  return { definition, ctx, evidence };
}

test('every template builds a valid, deterministic lesson for every finding, in every language', () => {
  const cases = [
    {}, { wobble: 6 }, { brakeFrom: 0.33 }, { pickupAt: 0.54 }, { brakeTo: 0.4 }, { radius: 1.03 }, { radius: 0.97 }, { slow: 5 },
  ];
  for (const t of TEMPLATES) {
    for (const options of cases) {
      const reference = t.id === 'trail-braking' ? { brakeTo: 0.43 } : {};
      const a = templateLesson(t.id, options, reference);
      assert.deepEqual(validateLesson(a.definition, a.ctx), [], `${t.id} ${JSON.stringify(options)}`);
      assert.deepEqual(templateLesson(t.id, options, reference).definition, a.definition, 'same laps, same lesson');
      assert.equal(a.definition.template, t.id);
      assert.ok(a.definition.charts.length >= 1);
    }
    for (const text of [visualCoachingDe, visualCoachingPt, visualCoachingEs, visualCoachingFr, visualCoachingIt]) {
      const l = templateLesson(t.id, { brakeFrom: 0.33, radius: 1.03 }, {}, text);
      assert.deepEqual(validateLesson(l.definition, l.ctx), [], `${t.id} valid in every language`);
      for (const n of l.definition.narration) assert.ok(!/\{\w+\}/.test(n.text), `no placeholder left: ${n.text}`);
    }
  }
});

test('the recommended template is the strongest finding; time loss is the fallback', () => {
  const corrections = pair({ wobble: 8 }, {});
  assert.equal(assessTemplates(lessonEvidence(corrections.driver, corrections.reference, AREA.fromM - 80, AREA.toM))[0].template, 'steering-comparison');
  const early = pair({ brakeFrom: 0.31 }, {});
  assert.equal(assessTemplates(lessonEvidence(early.driver, early.reference, AREA.fromM - 80, AREA.toM))[0].template, 'brake-throttle-comparison');
  const slow = pair({ slow: 5 }, {});
  assert.equal(assessTemplates(lessonEvidence(slow.driver, slow.reference, AREA.fromM - 80, AREA.toM))[0].template, 'corner-time-loss');
  // A lap without positions has no racing-line lesson
  const none = pair({ positions: false }, { positions: false });
  assert.ok(!assessTemplates(lessonEvidence(none.driver, none.reference, AREA.fromM - 80, AREA.toM)).some((a) => a.template === 'racing-line-comparison'));
});

test('every translation has the English text’s keys', () => {
  const keys = (o, prefix = '') =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`])).sort();
  const en = keys(visualCoachingEn);
  for (const [name, text] of Object.entries({ visualCoachingDe, visualCoachingPt, visualCoachingEs, visualCoachingFr, visualCoachingIt })) {
    assert.deepEqual(keys(text), en, name);
  }
});

// The Visual Lesson Generator (Phase 3): the AI picks a candidate and writes its words; the rules decide what's kept
function generatorCase(text = visualCoachingEn, locale = 'en-US') {
  const area = { fromM: AREA.fromM - 80, toM: AREA.toM };
  const { driver, reference } = pair({ brakeFrom: 0.33, wobble: 6 }, {});
  const evidence = lessonEvidence(driver, reference, area.fromM, area.toM);
  const candidates = assessTemplates(evidence).map((a) => ({
    template: a.template,
    finding: a.finding,
    strength: a.strength,
    definition: TEMPLATES.find((t) => t.id === a.template).build({
      driver, reference, evidence,
      track: { key: 'paulricard gp', name: 'Circuit Paul Ricard' },
      car: 'Lamborghini Temerario GT3',
      area: { name: 'T1-2', ...area },
      driverLapId: 1, referenceId: 'ref', text: text.lesson, units: 'metric', locale,
    }),
  }));
  const ctx = {
    evidenceIds: new Set(evidence.map((e) => e.id)),
    channels: { driver: lessonChannels(driver), reference: lessonChannels(reference) },
    maxSeconds: Math.max(driver.seconds, reference.seconds),
  };
  const input = {
    candidates, evidence, track: 'Circuit Paul Ricard', car: 'Lamborghini Temerario GT3', area: 'T1-2', template: null,
    formatters: formatters('metric', locale), language: 'en',
  };
  return { candidates, evidence, ctx, input, ...generatorPrompt(input) };
}

// A well-behaved answer for the first candidate: words only, captions for a chapter that states no measurement
function goodAnswer(c) {
  const def = c.candidates[0].definition;
  const locked = lockedChapters(def);
  const free = def.chapters.find((ch) => !locked.has(ch.id) && ch.scene !== 'practice');
  const brake = c.evidence.find((e) => e.id === 'ev-brake-point');
  return {
    template: c.candidates[0].template,
    title: 'Brake later into T1-2',
    difficulty: 'developing',
    priority: 'high',
    rationale: 'You brake earlier than the reference lap, and that costs you the corner.',
    captions: [{ chapterId: free.id, lines: ['Watch where you start braking against the reference lap.'] }],
    annotations: [{ chapterId: def.chapters[0].id, anchor: 'map', evidenceId: brake.id, text: 'Brake later' }],
    practice: { title: 'Move the brakepoint', instructions: 'Brake a little later each lap until you match the reference lap.', successMetric: 'brakePoint' },
  };
}

test('generator facts give places only against the reference, and the numbers the AI may use', () => {
  const c = generatorCase();
  const brake = c.evidence.find((e) => e.id === 'ev-brake-point');
  assert.match(evidenceFact(brake, c.input.formatters), /the driver \d+ m earlier than the reference/);
  assert.ok(!/\d{3,} m/.test(c.content), 'no distance into the lap');
  assert.ok(c.content.includes('Candidate lessons:'));
  // Only the names' digits: the measurements stay in the template's own captions
  assert.deepEqual([...c.allowed].sort(), ['1', '2', '3'], 'T1-2 and GT3');
  assert.deepEqual(unsupportedNumbers('Smoother through T1-2', c.allowed), []);
  assert.deepEqual(unsupportedNumbers('You brake 12 m earlier', c.allowed), ['12']);
  // The chapters that state measurements are kept as written, and the prompt says so
  const locked = lockedChapters(c.candidates[0].definition);
  assert.ok(locked.has('result') && !locked.has('overview'));
  assert.ok(c.content.includes('kept as written'));
});

test('a good answer is applied, validated and deterministic', () => {
  const c = generatorCase();
  const answer = goodAnswer(c);
  assert.deepEqual(answerProblems(answer, c.candidates, c.evidence, c.allowed), []);
  const applied = applyGenerated(answer, c.candidates, c.evidence, c.allowed);
  assert.deepEqual(applied.dropped, []);
  assert.equal(applied.definition.title, answer.title);
  assert.equal(applied.definition.priority, 'high');
  assert.ok(applied.definition.actions.some((a) => a.type === 'showAnnotation' && a.text === answer.annotations[0].text));
  assert.ok(applied.definition.narration.some((n) => n.text === answer.captions[0].lines[0]));
  assert.deepEqual(validateLesson(applied.definition, c.ctx), []);
  assert.deepEqual(applyGenerated(answer, c.candidates, c.evidence, c.allowed), applied);
});

test('what the AI gets wrong goes back for a rewrite, then keeps the template’s own wording', () => {
  const c = generatorCase();
  const base = c.candidates[0].definition;
  const bad = {
    ...goodAnswer(c),
    title: 'Brake 4321 m later',
    captions: [
      { chapterId: base.chapters[0].id, lines: ['Brake 500 m after the start line.'] },
      { chapterId: 'nonexistent', lines: ['Hello'] },
    ],
    annotations: [{ chapterId: base.chapters[0].id, anchor: 'wheels', evidenceId: 'ev-made-up', text: '<b>Hi</b>' }],
    practice: { title: 'x', instructions: 'Do it.', successMetric: 'tireWear' },
    difficulty: 'impossible',
  };
  const problems = answerProblems(bad, c.candidates, c.evidence, c.allowed).join(' ');
  for (const fragment of ['4321', 'nonexistent', 'ev-made-up', 'successMetric', 'difficulty', "can't show an annotation on wheels"]) assert.ok(problems.includes(fragment), fragment);
  const applied = applyGenerated(bad, c.candidates, c.evidence, c.allowed);
  assert.equal(applied.definition.title, base.title);
  assert.equal(applied.definition.difficulty, base.difficulty);
  assert.deepEqual(applied.definition.practiceExercise, base.practiceExercise);
  assert.deepEqual(applied.definition.actions, base.actions, 'no annotation added');
  assert.ok(!applied.definition.narration.some((n) => /start line/.test(n.text)), 'a place on the track is never kept');
  assert.deepEqual(validateLesson(applied.definition, c.ctx), []);
  for (const piece of ['title', 'difficulty', 'practice', `captions:${base.chapters[0].id}`]) assert.ok(applied.dropped.includes(piece), piece);
  // A template that isn't a candidate is no lesson at all
  assert.equal(applyGenerated({ ...bad, template: 'drift-lesson' }, c.candidates, c.evidence, c.allowed), null);
  assert.ok(answerProblems({ ...bad, template: 'drift-lesson' }, c.candidates, c.evidence, c.allowed)[0].includes('template must be one of'));
});

test('captions too long for their chapter are refused', () => {
  const c = generatorCase();
  const chapter = c.candidates[0].definition.chapters[0];
  const long = { ...goodAnswer(c), captions: [{ chapterId: chapter.id, lines: [Array(30).fill('word').join(' ')] }] };
  assert.ok(answerProblems(long, c.candidates, c.evidence, c.allowed).some((p) => p.includes('too long')));
  assert.ok(applyGenerated(long, c.candidates, c.evidence, c.allowed).dropped.includes(`captions:${chapter.id}`));
});

test('the AI can’t reword a measurement: a chapter that states one keeps its captions', () => {
  const c = generatorCase(visualCoachingDe, 'de-DE');
  assert.ok(/\d+,\d+ s (slower|faster)/.test(c.content), 'the facts are in the language’s own number format');
  const def = c.candidates[0].definition;
  const wrong = { ...goodAnswer(c), captions: [{ chapterId: 'result', lines: ['Du warst schneller als die Referenzrunde.'] }] };
  assert.ok(answerProblems(wrong, c.candidates, c.evidence, c.allowed).some((p) => p.includes('keeps its own captions')));
  const applied = applyGenerated(wrong, c.candidates, c.evidence, c.allowed);
  assert.ok(applied.dropped.includes('captions:result'));
  const result = def.chapters.find((ch) => ch.id === 'result');
  const inResult = (d) => d.narration.filter((n) => n.startMs >= result.startMs && n.startMs < result.endMs).map((n) => n.text);
  assert.deepEqual(inResult(applied.definition), inResult(def));
});

test('the evidence fingerprint and a generation cut short by a restart', () => {
  const c = generatorCase();
  assert.equal(evidenceFingerprint(c.evidence), evidenceFingerprint(generatorCase().evidence));
  const other = pair({ brakeFrom: 0.31 }, {});
  assert.notEqual(evidenceFingerprint(c.evidence), evidenceFingerprint(lessonEvidence(other.driver, other.reference, AREA.fromM - 80, AREA.toM)));
  const now = Date.now();
  assert.deepEqual(currentStatus('generating', new Date(now - 1000), now), { status: 'generating', error: null });
  assert.deepEqual(currentStatus('generating', new Date(now - STALE_GENERATION_MS - 1), now), { status: 'failed', error: 'interrupted' });
  assert.deepEqual(currentStatus('ready', new Date(0), now), { status: 'ready', error: null });
});

// --- Phase 4: narration -----------------------------------------------------------------------------------------

const { mp3DurationMs, retimeLesson, narrationAt, captionWordAt, captionWords, estimatedWords, wordsFromAlignment, clipsOverlap, needsResync, NARRATION_GAP_MS } =
  await import('../src/lib/visualCoaching/narration.ts');
const { NarrationSync } = await import('../src/lib/visualCoaching/narrationSync.ts');

// MPEG-1 layer III frames, 128 kbps at 44.1 kHz: 417 bytes, 418 with padding, 1152 samples each
function mp3Frames(count, { padEvery = 0, infoFrame = false, id3 = 0 } = {}) {
  const parts = [];
  if (id3) {
    const header = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, (id3 >> 7) & 0x7f, id3 & 0x7f]);
    parts.push(header, Buffer.alloc(id3));
  }
  for (let k = 0; k < count + (infoFrame ? 1 : 0); k++) {
    const padded = padEvery > 0 && k % padEvery === 0 ? 1 : 0;
    const frame = Buffer.alloc(417 + padded);
    frame.set([0xff, 0xfb, 0x90 | (padded << 1), 0x00]);
    if (infoFrame && k === 0) frame.write('Info', 4 + 32, 'latin1');
    parts.push(frame);
  }
  return Buffer.concat(parts);
}

test('an MP3’s duration is measured from its frames, never guessed', () => {
  assert.equal(mp3DurationMs(mp3Frames(100)), Math.round((100 * 1152 * 1000) / 44100));
  assert.equal(mp3DurationMs(mp3Frames(100, { padEvery: 3 })), Math.round((100 * 1152 * 1000) / 44100), 'padding changes the size, not the time');
  assert.equal(mp3DurationMs(mp3Frames(100, { infoFrame: true })), Math.round((100 * 1152 * 1000) / 44100), 'LAME’s Info frame carries no audio');
  assert.equal(mp3DurationMs(mp3Frames(50, { id3: 300 })), Math.round((50 * 1152 * 1000) / 44100), 'an ID3 tag is skipped');
  assert.equal(mp3DurationMs(Buffer.from('not audio at all')), null);
  assert.equal(mp3DurationMs(Buffer.alloc(0)), null);
  const junk = Buffer.concat([mp3Frames(10), Buffer.from('garbage!'), mp3Frames(10)]);
  assert.equal(mp3DurationMs(junk), null, 'junk between frames: refused, not half-measured');
});

const clip = (segmentId, startMs, durationMs, words = []) => ({ segmentId, url: `/a/${segmentId}`, startMs, durationMs, words, alignment: 'measured' });

test('retiming fits every narration segment to its real audio, without overlap, and stays valid', () => {
  const { definition, ctx } = lesson();
  // Every clip longer than its window, by different amounts; one segment without audio
  const durations = new Map(definition.narration.map((n, k) => [n.id, n.endMs - n.startMs + 400 * (k + 1)]));
  const missing = definition.narration[1].id;
  durations.delete(missing);
  const retimed = retimeLesson(definition, durations);
  assert.deepEqual(validateLesson(retimed, ctx), [], 'the retimed lesson passes the validator');
  for (const n of retimed.narration) {
    const audio = durations.get(n.id);
    if (audio != null) assert.equal(n.endMs - n.startMs, audio, `${n.id} lasts exactly its audio`);
  }
  const clips = retimed.narration.filter((n) => durations.has(n.id)).map((n) => clip(n.id, n.startMs, durations.get(n.id)));
  assert.equal(clipsOverlap(clips), false, 'no two clips ever play at once');
  for (let k = 1; k < retimed.narration.length; k++) {
    assert.ok(retimed.narration[k].startMs - retimed.narration[k - 1].endMs >= 0);
  }
  for (const n of retimed.narration) if (durations.has(n.id)) {
    const next = retimed.narration.find((m) => m.startMs > n.startMs);
    if (next) assert.ok(next.startMs - n.endMs >= NARRATION_GAP_MS, 'a moment of quiet between segments');
  }
  // Chapters still follow one another and the lesson is longer by the time added
  assert.equal(retimed.chapters.at(-1).endMs, retimed.durationMs);
  assert.ok(retimed.durationMs > definition.durationMs);
  // An animation ending where time was added keeps its own pace (the cars hold); the lesson's steps stay in order
  const before = definition.actions.filter((a) => a.type === 'animateVehicles');
  const after = retimed.actions.filter((a) => a.type === 'animateVehicles');
  assert.equal(after.length, before.length);
  for (let k = 0; k < before.length; k++) assert.ok(after[k].endMs - after[k].startMs >= before[k].endMs - before[k].startMs);
});

test('retiming with short clips changes nothing but each segment’s end', () => {
  const { definition } = lesson();
  const durations = new Map(definition.narration.map((n) => [n.id, Math.max(1, Math.floor((n.endMs - n.startMs) / 2))]));
  const retimed = retimeLesson(definition, durations);
  assert.equal(retimed.durationMs, definition.durationMs);
  assert.deepEqual(retimed.chapters, definition.chapters);
  assert.deepEqual(retimed.actions, definition.actions);
  retimed.narration.forEach((n, k) => {
    assert.equal(n.startMs, definition.narration[k].startMs);
    assert.equal(n.endMs - n.startMs, durations.get(n.id));
  });
  assert.deepEqual(retimeLesson(definition, new Map()), definition, 'no audio: the lesson as built');
});

test('words: from ElevenLabs’ alignment, or estimated; captions follow the spoken words', () => {
  const words = wordsFromAlignment({
    characters: [...'Turn in late'],
    startSeconds: [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55],
    endSeconds: [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6],
  });
  assert.deepEqual(words.map((w) => w.text), ['Turn', 'in', 'late']);
  assert.equal(words[0].startMs, 0);
  assert.equal(words[2].endMs, 600);
  const est = estimatedWords('one two three four', 2000);
  assert.equal(est.length, 4);
  assert.equal(est[0].startMs, 0);
  assert.equal(est.at(-1).endMs, 2000);
  assert.ok(est.every((w, k) => k === 0 || w.startMs >= est[k - 1].startMs));
  assert.equal(captionWordAt(3, words, -10), -1, 'before the first word');
  assert.equal(captionWordAt(3, words, 0), 0);
  assert.equal(captionWordAt(3, words, 300), 1);
  assert.equal(captionWordAt(3, words, 5000), 2);
  // Spoken text can have more words (units written out): the caption still ends on its last word
  const spoken = estimatedWords('brake ten feet later than the reference', 1400);
  assert.equal(captionWordAt(captionWords('brake 10 ft later than the reference').length, spoken, 1399), 6);
});

test('the narration follows the clock: one clip at a time, the right place, the clock’s rate', () => {
  const clips = [clip('a', 1000, 2000), clip('b', 4000, 1500)];
  assert.equal(narrationAt(clips, 500), null);
  assert.deepEqual(narrationAt(clips, 1500), { clip: clips[0], offsetMs: 500 });
  assert.equal(narrationAt(clips, 3000), null, 'between clips: quiet');
  assert.equal(narrationAt(clips, 4100).clip.segmentId, 'b');
  assert.equal(clipsOverlap(clips), false);
  assert.equal(clipsOverlap([clip('a', 0, 2000), clip('b', 1500, 1000)]), true);
  assert.equal(needsResync(1000, 1100), false);
  assert.equal(needsResync(1000, 1400), true);
});

// A stand-in <audio> element: plays when asked unless told to refuse, and keeps time only when the test moves it
function fakeAudio({ refuse = null } = {}) {
  const log = [];
  return {
    log,
    src: '',
    currentTime: 0,
    playbackRate: 1,
    muted: false,
    paused: true,
    ended: false,
    readyState: 4,
    refuse,
    play() {
      log.push(`play ${this.src}`);
      if (this.refuse) {
        const error = Object.assign(new Error('refused'), { name: this.refuse });
        return Promise.reject(error);
      }
      this.paused = false;
      return Promise.resolve();
    },
    pause() {
      log.push('pause');
      this.paused = true;
    },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('NarrationSync: play, pause, seek, speed, restart and the end of a clip', async () => {
  const audio = fakeAudio();
  const sync = new NarrationSync(audio);
  const clips = [clip('a', 1000, 2000), clip('b', 4000, 1500)];
  assert.equal(sync.update(clips, 500, true, 1), null, 'no clip yet');
  assert.ok(audio.paused);
  assert.equal(sync.update(clips, 1500, true, 1).segmentId, 'a');
  assert.equal(audio.src, '/a/a');
  assert.equal(audio.currentTime, 0.5, 'starts where the clock is, not at the clip’s start');
  assert.equal(audio.paused, false);
  // Paused clock: the voice stops at once
  sync.update(clips, 1600, false, 1);
  assert.ok(audio.paused);
  // Seeking inside the clip moves the audio there
  audio.currentTime = 0.6;
  sync.update(clips, 2500, true, 1);
  assert.equal(audio.currentTime, 1.5);
  // Small drift is left alone, large drift corrected
  audio.currentTime = 1.55;
  sync.update(clips, 2600, true, 1);
  assert.equal(audio.currentTime, 1.55);
  // Speed follows the clock
  sync.update(clips, 2600, true, 2);
  assert.equal(audio.playbackRate, 2);
  // Seeking to the next clip swaps the source; the first never plays under it
  sync.update(clips, 4200, true, 1);
  assert.equal(audio.src, '/a/b');
  assert.equal(audio.currentTime, 0.2);
  // Past the clip: quiet
  sync.update(clips, 6000, true, 1);
  assert.ok(audio.paused);
  // Restart: back to the first clip from its own place
  sync.update(clips, 1000, true, 1);
  assert.equal(audio.src, '/a/a');
  assert.equal(audio.currentTime, 0);
  // A clip that ended a little before the clock leaves its window isn't played again
  audio.ended = true;
  audio.paused = true;
  audio.currentTime = 2;
  const plays = audio.log.filter((l) => l.startsWith('play')).length;
  sync.update(clips, 2990, true, 1);
  assert.equal(audio.log.filter((l) => l.startsWith('play')).length, plays);
  // Narration off: silent, the clock carries on
  audio.ended = false;
  sync.setEnabled(false);
  assert.equal(sync.update(clips, 1500, true, 1), null);
  assert.ok(audio.paused);
});

test('NarrationSync: a clip the browser can’t seek plays on from where it is rather than being held at its start', () => {
  const audio = fakeAudio();
  const seekableTo = { end: 0 };
  audio.seekable = { get length() { return 1; }, start: () => 0, end: () => seekableTo.end };
  const sync = new NarrationSync(audio);
  const clips = [clip('a', 1000, 2000)];
  sync.update(clips, 1500, true, 1);
  // The browser couldn't take the first seek: the clip is at 0, and isn't sent back there every frame
  audio.currentTime = 0.1;
  sync.update(clips, 1600, true, 1);
  assert.equal(audio.currentTime, 0.1);
  // Once the clip can seek, it's put where the clock is
  seekableTo.end = 2;
  sync.update(clips, 1700, true, 1);
  assert.equal(audio.currentTime, 0.7);
});

test('NarrationSync: the browser’s autoplay rules, and a clip that won’t play', async () => {
  const audio = fakeAudio({ refuse: 'NotAllowedError' });
  const states = [];
  const sync = new NarrationSync(audio, (b) => states.push(b));
  const clips = [clip('a', 0, 2000)];
  sync.update(clips, 100, true, 1);
  await tick();
  assert.equal(sync.blocked, true, 'refused without a click: the player asks for one');
  assert.deepEqual(states, [true]);
  assert.equal(sync.update(clips, 200, true, 1), null, 'nothing is asked for again until the driver clicks');
  audio.refuse = null;
  sync.unblock();
  assert.deepEqual(states, [true, false]);
  assert.equal(sync.update(clips, 300, true, 1).segmentId, 'a');
  assert.equal(audio.paused, false);

  const broken = fakeAudio({ refuse: 'NotSupportedError' });
  const s2 = new NarrationSync(broken);
  s2.update(clips, 100, true, 1);
  await tick();
  assert.equal(s2.hasFailed('/a/a'), true);
  const asked = broken.log.length;
  assert.equal(s2.update(clips, 200, true, 1), null, 'a missing clip plays as captions only, and isn’t fetched every frame');
  assert.equal(broken.log.length, asked);
});

test('narration routes: the text comes from the server’s own lesson, the audio only to its owner, the key never to a browser', async () => {
  const { readFileSync } = await import('node:fs');
  const route = readFileSync(new URL('../src/app/api/visual-coaching/narration/route.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(route, /body\??\.(text|narration|definition)/, 'never synthesizes text from the request');
  assert.match(route, /visualCoachingViewer\(\)/);
  assert.match(route, /aiRateLimit\(request, 'visualLessonNarration', ctx\.user, missing\)/);
  const audio = readFileSync(new URL('../src/app/api/visual-coaching/narration/audio/[id]/route.ts', import.meta.url), 'utf8');
  assert.match(audio, /readNarrationAudio\(ctx\.user\.id/);
  const store = readFileSync(new URL('../src/lib/visualCoaching/narrationStore.ts', import.meta.url), 'utf8');
  assert.match(store, /n\.user_id = \$2 AND l\.user_id = \$2 AND l\.expires_at > now\(\)/, 'owner and the lap’s retention checked in SQL');
  assert.doesNotMatch(store, /getSignedUrl|presign/i, 'no storage URL leaves the server');
  for (const file of ['src/components/visualCoaching/VisualLessonPlayer.tsx', 'src/lib/visualCoaching/narrationSync.ts']) {
    assert.doesNotMatch(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /elevenlabs\.io|xi-api-key|ELEVENLABS/i, `${file} never reaches ElevenLabs`);
  }
});

// Phase 5: conversational coaching

const commandsModule = await import('../src/lib/visualCoaching/commands.ts');
const coachRules = await import('../src/lib/visualCoaching/coachRules.ts');
const bridge = await import('../src/lib/visualCoaching/radioBridge.ts');

function commandContext(over = {}) {
  const l = lesson();
  return {
    lesson: { chapters: l.definition.chapters.map((c) => c.id), charts: l.definition.charts },
    lessons: new Set(['0:steering-comparison', '0:trail-braking', 'g12']),
    areas: new Set([0, 1]),
    aiEnabled: true,
    driving: false,
    ...over,
  };
}

test('commands: only the closed set, rebuilt field by field, checked against the lesson and the lessons offered', () => {
  const { parseCommand, validateCommands, MAX_COMMANDS } = commandsModule;
  const ctx = commandContext();
  const chapter = ctx.lesson.chapters[1];
  assert.deepEqual(parseCommand({ type: 'pause', extra: '<script>' }), { type: 'pause' }, 'nothing rides along');
  assert.equal(parseCommand({ type: 'runJavaScript', code: 'alert(1)' }), null);
  assert.equal(parseCommand({ type: 'setSpeed', rate: 3 }), null, 'only the player’s speeds');
  assert.deepEqual(parseCommand({ type: 'setSpeed', rate: 0.5 }), { type: 'setSpeed', rate: 0.5 });
  assert.equal(parseCommand({ type: 'seekChapter', chapter: '"; DROP TABLE' }), null);
  assert.equal(parseCommand({ type: 'setLayer', layer: 'innerHTML', visible: true }), null);
  assert.equal(parseCommand({ type: 'emphasizeChannel', channel: 'tireWear' }), null, 'no channel the lessons don’t have');
  assert.equal(parseCommand({ type: 'openLesson', lesson: '../../etc' }), null);
  const { commands, rejected } = validateCommands(
    [
      { type: 'seekChapter', chapter },
      { type: 'seekChapter', chapter: 'nope' },
      { type: 'emphasizeChannel', channel: ctx.lesson.charts[0] },
      { type: 'openLesson', lesson: '3:racing-line-comparison' },
      { type: 'openLesson', lesson: 'g12' },
      { type: 'generateLesson', areaIndex: 7, template: null },
      { type: 'seekChapter', chapter },
      { type: 'nonsense' },
    ],
    ctx
  );
  assert.deepEqual(commands.map((c) => c.type), ['seekChapter', 'emphasizeChannel', 'openLesson']);
  assert.deepEqual(rejected.map((r) => r.reason), ['invalid', 'notOffered', 'notOffered', 'duplicate', 'unknown']);
  // At most MAX_COMMANDS
  const many = validateCommands(Array.from({ length: 8 }, (_, i) => ({ type: 'setSpeed', rate: [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2][i % 7] })), ctx);
  assert.equal(many.commands.length, MAX_COMMANDS);
  // No lesson open: no player commands; AI off: no new lessons
  assert.deepEqual(validateCommands([{ type: 'play' }], { ...ctx, lesson: null }).rejected[0].reason, 'noLesson');
  assert.deepEqual(validateCommands([{ type: 'generateLesson', areaIndex: 0, template: null }], { ...ctx, aiEnabled: false }).rejected[0].reason, 'aiOff');
});

test('commands: nothing that plays or opens a lesson while the driver is out on track', () => {
  const { validateCommands } = commandsModule;
  const ctx = commandContext({ driving: true });
  const { commands, rejected } = validateCommands(
    [{ type: 'play' }, { type: 'replayChapter' }, { type: 'openLesson', lesson: 'g12' }, { type: 'generateLesson', areaIndex: 0, template: null }, { type: 'pause' }, { type: 'setSpeed', rate: 0.5 }],
    ctx
  );
  assert.deepEqual(commands.map((c) => c.type), ['pause', 'setSpeed']);
  assert.ok(rejected.every((r) => r.reason === 'driving'));
});

test('quick requests in six languages run without the AI; a real question never does', () => {
  const { quickCommands, slower, faster } = commandsModule;
  const at = (rate = 1) => ({ lesson: true, rate });
  assert.deepEqual(quickCommands('Pause here.', 'en', at()).commands, [{ type: 'pause' }]);
  assert.deepEqual(quickCommands('Coach, replay that please', 'en', at()).commands, [{ type: 'replayChapter' }]);
  assert.deepEqual(quickCommands('Slow it down', 'en', at(1)).commands, [{ type: 'setSpeed', rate: 0.75 }]);
  assert.deepEqual(quickCommands('slower', 'en', at(0.25)).commands, [{ type: 'setSpeed', rate: 0.25 }], 'never below the slowest');
  assert.deepEqual(quickCommands('Show me only the expert', 'en', at()).commands, [{ type: 'showOnly', target: 'reference' }]);
  assert.deepEqual(quickCommands('Zoom into the apex', 'en', at()).commands, [{ type: 'zoomCorner', on: true }]);
  assert.deepEqual(quickCommands('Langsamer!', 'de', at(1)).commands, [{ type: 'setSpeed', rate: 0.75 }]);
  assert.deepEqual(quickCommands('Mais devagar', 'pt', at(0.5)).commands, [{ type: 'setSpeed', rate: 0.25 }]);
  assert.deepEqual(quickCommands('¡Otra vez!', 'es', at()).commands, [{ type: 'replayChapter' }]);
  assert.deepEqual(quickCommands('Rejoue ça', 'fr', at()).commands, [{ type: 'replayChapter' }]);
  assert.deepEqual(quickCommands('Più lento', 'it', at(2)).commands, [{ type: 'setSpeed', rate: 1.5 }]);
  assert.deepEqual(quickCommands('pause', 'de', at()).commands, [{ type: 'pause' }]);
  assert.equal(quickCommands('Where am I losing the most time?', 'en', at()), null);
  assert.equal(quickCommands('Show me how I should release the brake', 'en', at()), null);
  assert.equal(quickCommands('Pause and tell me why the reference brakes later', 'en', at()), null);
  assert.equal(quickCommands('pause', 'en', { lesson: false, rate: 1 }), null, 'nothing to pause without a lesson');
  assert.equal(slower(0.75), 0.5);
  assert.equal(faster(2), 2);
  // Every language's quick reply exists for every kind
  for (const text of [visualCoachingEn, visualCoachingDe, visualCoachingPt, visualCoachingEs, visualCoachingFr, visualCoachingIt]) {
    assert.deepEqual(Object.keys(text.coach.quick).sort(), Object.keys(visualCoachingEn.coach.quick).sort());
  }
});

test('after a question the lesson carries on only when asked: the Coach and the narration never speak together', () => {
  const { afterAnswer } = commandsModule;
  assert.equal(afterAnswer([], true), 'stay', 'a question pauses a playing lesson, and it stays paused');
  assert.equal(afterAnswer([{ type: 'play' }], false), 'play');
  assert.equal(afterAnswer([{ type: 'replayChapter' }], false), 'play');
  assert.equal(afterAnswer([{ type: 'setSpeed', rate: 0.5 }], true), 'play', 'slowing a playing lesson keeps it playing');
  assert.equal(afterAnswer([{ type: 'setSpeed', rate: 0.5 }], false), 'stay');
  assert.equal(afterAnswer([{ type: 'seekChapter', chapter: 'next' }], true), 'stay');
});

test('the Coach’s facts come from the lesson; its reply may state only their numbers, never a place on the track', () => {
  const l = lesson();
  const { driver, reference } = pair({ wobble: 6 });
  const evidence = steeringEvidence(driver, reference, AREA.fromM, AREA.toM);
  const f = formatters('metric', 'en-US');
  const chapter = l.definition.chapters[1];
  const open = { definition: l.definition, evidence, ms: chapter.startMs + 10, rate: 0.5, playing: true };
  const facts = coachRules.frameFacts(open, f);
  assert.match(facts[0], new RegExp(`chapter 2 of ${l.definition.chapters.length}: ${chapter.id}`));
  assert.match(facts[0], /playing at 0\.5x/);
  const { content, allowed } = coachRules.coachFacts({
    track: 'Circuit Paul Ricard', car: 'Lamborghini Temerario GT3', areas: [{ index: 0, name: 'T1-2' }],
    lessons: [{ key: '0:steering-comparison', areaIndex: 0, areaName: 'T1-2', template: 'steering-comparison', title: 'Steering', recommended: true, deltaSeconds: 0.31, generated: false }],
    lesson: open, driving: false, aiEnabled: true, formatters: f,
  });
  assert.match(content, /0:steering-comparison \| T1-2 \| steering comparison \(recommended for this corner\)/);
  assert.match(content, /0\.31 s slower than the reference/);
  assert.ok(!/Lamborghini Temerario GT3.*driverValue/.test(content));
  assert.deepEqual(coachRules.replyProblems('You lose 0.31 s here: watch the steering.', allowed), []);
  assert.match(coachRules.replyProblems('You lose 0.84 s here.', allowed)[0], /numbers the facts don't hold/);
  assert.ok(coachRules.replyProblems('Brake 300 m after the start/finish line.', allowed).length > 0);
  assert.match(coachRules.replyProblems('<b>Now</b>', allowed).join(' '), /markup/);
  assert.match(coachRules.replyProblems('', allowed)[0], /empty/);
  assert.ok(coachRules.frameCaption(l.definition, chapter.startMs + 10));
});

test('Live Radio and Visual Coaching: one tab runs the engineer’s request, the radio’s connection is heard', async () => {
  const seen = [];
  const visible = bridge.listenToRadio({ onRadio: (c) => seen.push(c), onRequest: async (r) => ({ ok: true, reply: `did ${r}`, done: ['pause'] }), visible: () => true });
  let hiddenRan = false;
  const hidden = bridge.listenToRadio({ onRadio: () => {}, onRequest: async () => { hiddenRan = true; return { ok: true, reply: 'hidden', done: [] }; }, visible: () => false });
  bridge.announceRadio(true);
  const answer = await bridge.askVisualCoaching('pause here');
  assert.deepEqual(answer, { ok: true, reply: 'did pause here', done: ['pause'] });
  assert.equal(hiddenRan, false, 'only the visible tab runs it');
  assert.deepEqual(seen, [true]);
  visible();
  hidden();
  assert.deepEqual(await bridge.askVisualCoaching('replay that'), { ok: false, error: 'visualCoachingNotOpen' }, 'no Visual Coaching tab open');
});

test('coach routes: Gold members and Admins only, the lesson rebuilt on the server, AI rate limited, nothing taken as the lesson from the page', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const route = read('src/app/api/visual-coaching/coach/route.ts');
  assert.match(route, /visualCoachingViewer\(\)/);
  assert.match(route, /lessonFromSource\(ctx, lessonIn\.source\)/);
  assert.doesNotMatch(route, /lessonIn\??\.(definition|evidence|narration|text)/, 'only where the lesson is and how it plays come from the page');
  assert.match(route, /aiRateLimit\(request, 'visualCoachingCoach', ctx\.user/);
  assert.match(route, /readEngineerSnapshot\(ctx\.user\.id\)/, 'driving is the signed-in driver’s own');
  assert.match(route, /quickCommands\(/);
  const voice = read('src/app/api/visual-coaching/coach/voice/route.ts');
  assert.match(voice, /visualCoachingViewer\(\)/);
  assert.match(voice, /readBodyLimited\(request, MAX_RADIO_BYTES\)/);
  const coach = read('src/lib/visualCoaching/coach.ts');
  assert.match(coach, /chatModel\('visualCoachingCoach'/, 'the model is AI Model Control’s');
  assert.match(coach, /validateCommands\(/);
  const token = read('src/app/api/voice/conversation-token/route.ts');
  assert.match(token, /tools\.includes\(VISUAL_COACHING_TOOL\.name\) && \(await visualCoachingEntitlement\(user\)\)\.entitlement\.coach/, 'the radio tool only for those whose level has the Coach');
  for (const file of ['src/components/visualCoaching/CoachPanel.tsx', 'src/components/visualCoaching/VisualCoaching.tsx', 'src/lib/visualCoaching/radioBridge.ts']) {
    assert.doesNotMatch(read(file), /elevenlabs\.io|xi-api-key|ELEVENLABS|OPENAI_API_KEY/i, `${file} never holds a key`);
  }
});
