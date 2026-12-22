// Visual Coaching's engine (src/lib/visualCoaching/): segments, alignment, evidence, the lesson schema and validator,
// the timeline and the playback clock. npm run test:visual-coaching. Synthetic laps only: these test the engine's
// arithmetic, never stand in for telemetry anywhere in the product.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segmentFromLap, originOf, project } from '../src/lib/visualCoaching/segment.ts';
import { channelOnGrid, deltaAtDistance, frameAtDistance, frameAtTime, indexOf, sharedDistanceGrid, timeAtDistance } from '../src/lib/visualCoaching/align.ts';
import { peakSteering, peakSteeringRate, steeringEvidence, steeringReversals } from '../src/lib/visualCoaching/evidence.ts';
import { lessonChannels, validateLesson, ACTION_REGISTRY } from '../src/lib/visualCoaching/lessonSchema.ts';
import { buildSteeringLesson, steeringFinding } from '../src/lib/visualCoaching/pocLesson.ts';
import { chapterIndexAt, lessonStateAt, nextChapterStart, PlaybackClock, previousChapterStart } from '../src/lib/visualCoaching/timeline.ts';
import { packSegment, unpackSegment } from '../src/lib/visualCoaching/payload.ts';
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
function syntheticLap({ peakDeg = 60, wobble = 0, slow = 0, positions = true } = {}) {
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
    brakes.push(p > 0.35 && p < 0.42 ? 0.8 : 0);
    throttles.push(inCorner && phase < 0.5 ? 0.2 : 1);
    gears.push(inCorner ? 3 : 5);
    const angle = 2 * Math.PI * p;
    lats.push(positions ? 43.25 + 0.0014 * Math.sin(angle) : NaN);
    lons.push(positions ? 5.79 + 0.0019 * Math.cos(angle) : NaN);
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

test('every translation has the English text’s keys', () => {
  const keys = (o, prefix = '') =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`])).sort();
  const en = keys(visualCoachingEn);
  for (const [name, text] of Object.entries({ visualCoachingDe, visualCoachingPt, visualCoachingEs, visualCoachingFr, visualCoachingIt })) {
    assert.deepEqual(keys(text), en, name);
  }
});
