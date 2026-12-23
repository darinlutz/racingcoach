// The lighting system's website side (docs/lighting/README.md): the event contract, the hub's sequencing, resuming
// and isolation, the Live Racing indicator's rule and the agent status parser. No database or network.
//   npm run test:lighting
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  lightingChanges,
  lightingSessionId,
  lightingStateOf,
  parseStreamPosition,
  streamPosition,
  telemetryFresh,
} from '../src/lib/lighting/events.ts';
import {
  emitTestEvent,
  endLightingSession,
  lightingEventsAfter,
  lightingSnapshot,
  recordLightingUpdate,
  resetLightingHubForTests,
  subscribeLighting,
} from '../src/lib/lighting/hub.ts';
import { pitLimiterView } from '../src/lib/lighting/pitLimiterView.ts';
import { parseAgentStatus } from '../src/lib/lighting/agentStatus.ts';
import { CONFIG_LIMITS, defaultConfig, parseLightingConfig } from '../src/lib/lighting/model.ts';

const update = (over = {}) => ({
  track: 'Spa',
  trackKey: 'spa up',
  onTrack: true,
  sessionType: 'Race',
  sessionName: 'RACE',
  field: { subSessionId: 4242 },
  pitLimiterActive: false,
  ...over,
});

describe('the event contract', () => {
  test('a session is its subsession, session and track', () => {
    assert.equal(lightingSessionId(update()), '4242|Race|RACE|spa up');
    assert.equal(lightingSessionId(update({ field: null, trackKey: null })), 'offline|Race|RACE|Spa');
  });

  test('the first state starts a session and says the limiter; only changes after', () => {
    const a = lightingStateOf(update());
    assert.deepEqual(
      lightingChanges(null, a).map((d) => d.eventType),
      ['session.changed', 'pitLimiter.changed']
    );
    assert.deepEqual(lightingChanges(a, a), []);
    const on = lightingStateOf(update({ pitLimiterActive: true }));
    assert.deepEqual(lightingChanges(a, on), [{ eventType: 'pitLimiter.changed', data: { active: true } }]);
  });

  test('unknown is told too, so lights leave the blue; a collector without the field is unknown', () => {
    const on = lightingStateOf(update({ pitLimiterActive: true }));
    const unknown = lightingStateOf(update({ pitLimiterActive: undefined }));
    assert.equal(unknown.pitLimiterActive, null);
    assert.deepEqual(lightingChanges(on, unknown), [{ eventType: 'pitLimiter.changed', data: { active: null } }]);
    assert.equal(lightingStateOf(update()).simulator, 'iracing');
  });

  test('the meatball (iRacing’s repair flag) is told when it comes out and goes in, not before', () => {
    const none = lightingStateOf(update({ sessionFlags: 0x4 }));
    assert.equal(none.meatballFlag, false);
    assert.equal(lightingChanges(null, none).some((d) => d.eventType === 'meatballFlag.changed'), false);
    const out = lightingStateOf(update({ sessionFlags: 0x4 | 0x100000 }));
    assert.equal(out.meatballFlag, true);
    assert.deepEqual(lightingChanges(none, out), [{ eventType: 'meatballFlag.changed', data: { active: true } }]);
    assert.deepEqual(lightingChanges(out, none), [{ eventType: 'meatballFlag.changed', data: { active: false } }]);
    assert.equal(lightingStateOf(update({ sessionFlags: null })).meatballFlag, false);
  });

  test('the checkered flag (iRacing’s session flag) is told when it comes out and goes in', () => {
    const racing = lightingStateOf(update({ sessionFlags: 0x4 }));
    assert.equal(racing.checkeredFlag, false);
    assert.equal(lightingChanges(null, racing).some((d) => d.eventType === 'checkeredFlag.changed'), false);
    const out = lightingStateOf(update({ sessionFlags: 0x4 | 0x1 }));
    assert.equal(out.checkeredFlag, true);
    assert.equal(out.meatballFlag, false);
    assert.deepEqual(lightingChanges(racing, out), [{ eventType: 'checkeredFlag.changed', data: { active: true } }]);
    assert.deepEqual(lightingChanges(out, racing), [{ eventType: 'checkeredFlag.changed', data: { active: false } }]);
  });

  test('the green, white and debris flags and the driver’s black and blue flags are told as flag.changed', () => {
    const none = lightingStateOf(update({ sessionFlags: 0 }));
    const green = lightingStateOf(update({ sessionFlags: 0x4 }));
    assert.deepEqual(lightingChanges(none, green), [{ eventType: 'flag.changed', data: { flag: 'greenFlag', active: true } }]);
    const all = lightingStateOf(update({ sessionFlags: 0x2 | 0x40 | 0x010000 | 0x20 }));
    assert.deepEqual(
      lightingChanges(none, all).map((d) => d.data.flag),
      ['whiteFlag', 'debrisFlag', 'blackFlag', 'blueFlag']
    );
    for (const bit of [0x0008, 0x0100, 0x4000, 0x8000]) {
      assert.deepEqual(lightingChanges(none, lightingStateOf(update({ sessionFlags: bit }))), [{ eventType: 'flag.changed', data: { flag: 'yellowFlag', active: true } }]);
    }
    // The yellow flag's rule from before it had a source (off, solid) becomes the LED by LED one
    const before = JSON.parse(JSON.stringify(defaultConfig()));
    before.rules = before.rules.filter((r) => r.event !== 'yellowFlag');
    before.rules.push({ id: 'yellow-flag', name: 'Yellow flag', event: 'yellowFlag', enabled: false, priority: 20, zones: 'automatic', look: { on: true, color: [255, 180, 0, 0], brightness: 140, effect: 0 }, durationSeconds: 0 });
    const yellow = parseLightingConfig(before).config.rules.filter((r) => r.event === 'yellowFlag');
    assert.equal(yellow.length, 1);
    assert.equal(yellow[0].enabled, true);
    assert.equal(yellow[0].alternate.everyMs, 500);
    assert.equal(yellow[0].alternate.everyLed, true);
    assert.deepEqual(lightingChanges(green, none), [{ eventType: 'flag.changed', data: { flag: 'greenFlag', active: false } }]);
    assert.equal(lightingChanges(null, none).some((d) => d.eventType === 'flag.changed'), false);
  });

  test('the driver setting the session’s fastest lap is a fastestLap.set event; someone else’s or a first look isn’t', () => {
    const field = (mine, theirs) => ({ subSessionId: 5, myCarIdx: 1, cars: [{ idx: 1, bestLapTime: mine }, { idx: 2, bestLapTime: theirs }] });
    const s0 = lightingStateOf(update({ field: field(null, 91.2) }));
    const s1 = lightingStateOf(update({ field: field(90.8, 91.2) }));
    assert.equal(lightingChanges(null, s1).some((d) => d.eventType === 'fastestLap.set'), false, 'where things stand');
    assert.deepEqual(lightingChanges(s0, s1).filter((d) => d.eventType === 'fastestLap.set'), [{ eventType: 'fastestLap.set', data: { lapTime: 90.8 } }]);
    assert.equal(lightingChanges(s1, s1).some((d) => d.eventType === 'fastestLap.set'), false);
    const theirs = lightingStateOf(update({ field: field(90.8, 90.5) }));
    assert.equal(lightingChanges(s1, theirs).some((d) => d.eventType === 'fastestLap.set'), false);
    const back = lightingStateOf(update({ field: field(90.1, 90.5) }));
    assert.equal(lightingChanges(theirs, back).some((d) => d.eventType === 'fastestLap.set'), true);
  });

  test('the collector closing ends the session', () => {
    assert.deepEqual(lightingChanges(lightingStateOf(update()), null), [{ eventType: 'session.ended', data: { reason: 'collectorClosed' } }]);
    assert.deepEqual(lightingChanges(null, null), []);
  });

  test('stream positions', () => {
    assert.deepEqual(parseStreamPosition('ab12cd34:17'), { epoch: 'ab12cd34', sequence: 17 });
    for (const bad of [null, '', 'x', 'a:b', 'a:-1', 'a b:1', `${'x'.repeat(65)}:1`]) assert.equal(parseStreamPosition(bad), null, String(bad));
    assert.equal(streamPosition({ epoch: 'e', sequence: 3 }), 'e:3');
  });

  test('telemetry is fresh for 5 s', () => {
    assert.equal(telemetryFresh(0), true);
    assert.equal(telemetryFresh(5000), true);
    assert.equal(telemetryFresh(5001), false);
    assert.equal(telemetryFresh(null), false);
  });
});

describe('the hub', () => {
  beforeEach(() => resetLightingHubForTests());

  test('numbers each driver’s events and pushes them to that driver’s subscribers only', () => {
    const mine = [];
    const theirs = [];
    const stopMine = subscribeLighting(1, (e) => mine.push(e));
    const stopTheirs = subscribeLighting(2, (e) => theirs.push(e));
    recordLightingUpdate(1, update(), 1000);
    recordLightingUpdate(1, update({ pitLimiterActive: true }), 1500);
    recordLightingUpdate(1, update({ pitLimiterActive: true }), 2000);
    stopMine();
    stopTheirs();
    assert.deepEqual(mine.map((e) => [e.sequence, e.eventType, e.data.active ?? null]), [
      [1, 'session.changed', null],
      [2, 'pitLimiter.changed', false],
      [3, 'pitLimiter.changed', true],
    ]);
    assert.equal(theirs.length, 0);
    assert.ok(mine.every((e) => e.source === 'live' && e.schemaVersion === 1 && e.sessionId === '4242|Race|RACE|spa up'));
    assert.equal(new Set(mine.map((e) => e.eventId)).size, 3);
  });

  test('a snapshot has the state and its age; stale after 5 s', () => {
    recordLightingUpdate(7, update({ pitLimiterActive: true }), 10_000);
    const fresh = lightingSnapshot(7, 12_000);
    assert.equal(fresh.live.pitLimiterActive, true);
    assert.equal(fresh.live.telemetryAgeMs, 2000);
    assert.equal(fresh.live.fresh, true);
    assert.equal(lightingSnapshot(7, 15_001).live.fresh, false);
    assert.equal(lightingSnapshot(8).live, null);
  });

  test('resumes after a position, or asks for a snapshot', () => {
    recordLightingUpdate(3, update(), 1);
    recordLightingUpdate(3, update({ pitLimiterActive: true }), 2);
    const { epoch } = lightingSnapshot(3);
    // session.changed 1 and pitLimiter.changed 2 (off), then pitLimiter.changed 3 (on)
    assert.deepEqual(lightingEventsAfter(3, epoch, 1).map((e) => e.sequence), [2, 3]);
    assert.deepEqual(lightingEventsAfter(3, epoch, 3), []);
    assert.equal(lightingEventsAfter(3, 'another', 1), null);
    assert.equal(lightingEventsAfter(3, epoch, 99), null);
  });

  test('the collector closing ends the session once', () => {
    const seen = [];
    subscribeLighting(4, (e) => seen.push(e.eventType));
    recordLightingUpdate(4, update({ pitLimiterActive: true }), 1);
    endLightingSession(4, 2);
    endLightingSession(4, 3);
    assert.deepEqual(seen, ['session.changed', 'pitLimiter.changed', 'session.ended']);
    assert.equal(lightingSnapshot(4).live, null);
  });

  test('test events are marked and never change the live state', () => {
    recordLightingUpdate(5, update({ pitLimiterActive: false }), 1);
    const seen = [];
    subscribeLighting(5, (e) => seen.push(e));
    emitTestEvent(5, { eventType: 'pitLimiter.changed', data: { active: true } }, 2);
    assert.equal(seen[0].source, 'test');
    assert.equal(seen[0].sessionId, 'test');
    const snap = lightingSnapshot(5, 3);
    assert.equal(snap.live.pitLimiterActive, false);
    assert.equal(snap.test.pitLimiterActive, true);
    emitTestEvent(5, { eventType: 'session.ended', data: { reason: 'test' } }, 4);
    assert.equal(lightingSnapshot(5).test, null);
    assert.equal(lightingSnapshot(5).live.pitLimiterActive, false);
  });
});

describe('the Live Racing indicator', () => {
  const driver = (over = {}) => ({ pitLimiterActive: true, onTrack: true, offline: false, ageMs: 400, ...over });
  test('lit only while fresh and on', () => {
    assert.equal(pitLimiterView(driver()), 'active');
    assert.equal(pitLimiterView(driver({ pitLimiterActive: false })), 'off');
    assert.equal(pitLimiterView(driver({ pitLimiterActive: null })), 'unavailable');
    assert.equal(pitLimiterView(driver({ pitLimiterActive: undefined })), 'unavailable');
  });
  test('never a stale blue', () => {
    assert.equal(pitLimiterView(driver({ ageMs: 5001 })), 'stale');
    assert.equal(pitLimiterView(driver({ offline: true })), 'stale');
    // In the garage the collector sends every 5 s
    assert.equal(pitLimiterView(driver({ onTrack: false, ageMs: 6000, pitLimiterActive: false })), 'off');
    assert.equal(pitLimiterView(driver({ onTrack: false, ageMs: 12_001 })), 'stale');
  });
});

describe('the agent status', () => {
  test('keeps known fields and sizes, and no addresses', () => {
    const status = parseAgentStatus(
      {
        version: '0.1.0',
        mode: 'AUTOMATIC',
        lastEventLatencyMs: 182.4,
        controllers: [{ id: 'quad', name: 'Dig-Quad', online: true, firmware: '0.15.1', ip: '192.168.1.50', latencyMs: -5 }],
        extra: 'x'.repeat(10_000),
      },
      99
    );
    assert.equal(status.lastEventLatencyMs, 182);
    assert.deepEqual(status.controllers, [{ id: 'quad', name: 'Dig-Quad', online: true, firmware: '0.15.1', lastAckMs: null, latencyMs: null }]);
    assert.equal(status.receivedAt, 99);
    assert.equal(JSON.stringify(status).includes('192.168'), false);
    assert.deepEqual(parseAgentStatus(null, 1).controllers, []);
  });
});

describe('the configuration parser (shared by the site and the agent)', () => {
  test('the defaults parse back exactly', () => {
    const parsed = parseLightingConfig(JSON.parse(JSON.stringify(defaultConfig())));
    assert.equal(parsed.ok, true, JSON.stringify(parsed.problems));
    assert.deepEqual(parsed.config, defaultConfig());
  });

  test('a configuration from before the meatball gets its rule, naming the zones on segments 0-3; its options round-trip', () => {
    const old = JSON.parse(JSON.stringify(defaultConfig()));
    old.rules = old.rules.filter((r) => r.event !== 'meatballFlag');
    const parsed = parseLightingConfig(old);
    assert.equal(parsed.ok, true, JSON.stringify(parsed.problems));
    const rule = parsed.config.rules.find((r) => r.event === 'meatballFlag');
    assert.deepEqual(rule.zones, ['cockpit', 'monitor', 'perimeter', 'engineer']);
    assert.deepEqual(rule.scenes, ['race']);
    assert.equal(rule.testEvent, 'yellowFlag');
    assert.equal(rule.alternate.everyMs, 1000);
    assert.equal(rule.alternate.parts, 4);
    assert.equal(parseLightingConfig(parsed.config).config.rules.find((r) => r.event === 'meatballFlag').alternate.parts, 4);
    // Once it has one, the owner's changes are kept
    rule.enabled = false;
    assert.equal(parseLightingConfig(parsed.config).config.rules.find((r) => r.event === 'meatballFlag').enabled, false);
    const bad = JSON.parse(JSON.stringify(defaultConfig()));
    bad.rules.find((r) => r.event === 'meatballFlag').scenes = ['nope'];
    bad.rules.find((r) => r.event === 'meatballFlag').alternate.everyMs = 10;
    bad.rules.find((r) => r.event === 'meatballFlag').alternate.parts = 1;
    const refused = parseLightingConfig(bad);
    assert.equal(refused.ok, false);
    assert.match(refused.problems.join('\n'), /unknown scene nope/);
    assert.match(refused.problems.join('\n'), /everyMs/);
    assert.match(refused.problems.join('\n'), /parts 2-16/);
    const checkered = parsed.config.rules.find((r) => r.event === 'checkeredFlag');
    assert.deepEqual(checkered.zones, ['cockpit', 'monitor', 'perimeter', 'engineer']);
    assert.deepEqual(checkered.alternate, { colors: [[0, 0, 0, 255], [0, 0, 0, 0]], everyMs: 1000, everyLed: true });
    assert.equal(checkered.testEvent, 'redFlag');
    assert.deepEqual(parseLightingConfig(parsed.config).config.rules.find((r) => r.event === 'checkeredFlag').alternate, checkered.alternate);
    const both = JSON.parse(JSON.stringify(defaultConfig()));
    both.rules.find((r) => r.event === 'checkeredFlag').alternate.parts = 4;
    assert.match(parseLightingConfig(both).problems.join('\n'), /parts or everyLed/);
  });

  test('unknown fields are dropped, wrong types refused', () => {
    const config = defaultConfig();
    config.zones[0].maxBrightness = 'bright';
    const parsed = parseLightingConfig(config);
    assert.equal(parsed.ok, false);
    assert.match(parsed.problems.join('\n'), /maxBrightness/);
    const fine = defaultConfig();
    fine.controllers[0].extra = 'x';
    const ok = parseLightingConfig(fine);
    assert.equal(ok.ok, true);
    assert.equal('extra' in ok.config.controllers[0], false);
  });

  test('a public address or a bad color is refused; sizes are capped', () => {
    const config = defaultConfig();
    config.controllers[0].host = '203.0.113.9';
    config.scenes[0].all.color = [300, 0, 0, 0];
    const parsed = parseLightingConfig(config);
    assert.equal(parsed.ok, false);
    assert.match(parsed.problems.join('\n'), /home network/);
    assert.match(parsed.problems.join('\n'), /color/);
    const many = defaultConfig();
    many.scenes = Array.from({ length: CONFIG_LIMITS.scenes + 5 }, (_, i) => ({ id: 's' + i, name: 'S' + i, zones: {} }));
    many.startScene = 's0';
    const capped = parseLightingConfig(many);
    assert.equal(capped.ok, false);
    assert.match(capped.problems.join('\n'), /at most 64 scenes/);
  });

  test('not a config at all', () => {
    for (const bad of [null, 'x', [], { controllers: 'no' }]) assert.equal(parseLightingConfig(bad).ok, false);
  });
});
