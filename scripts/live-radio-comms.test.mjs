// Live Radio's Intelligent Radio Decision Engine (docs/live-radio.md): communication profiles, scoring, duplicates and
// hysteresis, cooldowns, critical warnings, driver workload, expiry, aggregation, the coaching objective's life, and a
// simulated 20-minute race on the Professional profile that prints what the engine said and held back. Pure modules
// only: no database, network, ElevenLabs or AI call. npm run test:live-radio-comms

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
const comms = await import('../src/lib/liveRadio/comms.ts');
const engine = await import('../src/lib/liveRadio/radioEngine.ts');
const workload = await import('../src/lib/liveRadio/workload.ts');
const insights = await import('../src/lib/liveRadio/insights.ts');
const coaching = await import('../src/lib/liveRadio/coaching.ts');

const S = comms.DEFAULT_COMMS_SETTINGS;
const T0 = Date.UTC(2026, 11, 18, 12, 0, 0);
const quiet = { driverTransmitting: false, engineerSpeaking: false, awaitingReply: false, lastDriverAt: null, lastEngineerAt: null };
const ctx = (over = {}) => ({ now: T0, profile: 'professional', settings: S, workload: 'low', conversation: quiet, lap: 5, ...over });

let n = 0;
const insight = (over = {}) => ({
  id: `t${n++}`,
  key: 'gaps.behind.closing',
  category: 'gaps',
  priority: comms.COMM_PRIORITY.strategy,
  message: 'Car 12 behind is closing four tenths a lap, gap 1.8 seconds.',
  facts: { gap: 1.8, rate: 0.4 },
  severity: 22,
  actionability: 18,
  timeSensitivity: 7,
  confidence: 0.9,
  corner: null,
  lap: 5,
  createdAt: T0,
  expiresAt: T0 + 30_000,
  dataAgeMs: 500,
  ...over,
});
const critical = (over = {}) =>
  insight({ key: 'flag.yellow', category: 'critical', priority: 100, message: 'Full course yellow: slow down, no overtaking.', facts: { flag: 'caution' }, severity: 28, actionability: 22, timeSensitivity: 10, confidence: 1, level: 1, ...over });

test('settings: defaults match the profile table; bad values fall back; automatic by session, override wins', () => {
  assert.deepEqual(comms.parseCommsSettings(null), S);
  assert.equal(S.profiles.onDemand.routineCooldownSeconds, null);
  assert.deepEqual([S.profiles.minimal.routineCooldownSeconds, S.profiles.minimal.threshold], [90, 85]);
  assert.deepEqual([S.profiles.professional.routineCooldownSeconds, S.profiles.professional.threshold, S.profiles.professional.maxCoachingPerLap], [45, 70, 1]);
  assert.deepEqual([S.profiles.activeCoaching.routineCooldownSeconds, S.profiles.activeCoaching.threshold, S.profiles.activeCoaching.maxCoachingPerLap], [20, 55, 2]);
  assert.deepEqual([S.profiles.intensiveTraining.routineCooldownSeconds, S.profiles.intensiveTraining.threshold], [10, 45]);
  const bad = comms.parseCommsSettings({ profiles: { professional: { threshold: 900, routineCooldownSeconds: 'x' } }, minConfidence: 7, workloadSensitivity: 'chaos' });
  assert.equal(bad.profiles.professional.threshold, 70);
  assert.equal(bad.profiles.professional.routineCooldownSeconds, 45);
  assert.equal(bad.minConfidence, S.minConfidence);
  assert.equal(bad.workloadSensitivity, 'normal');
  assert.deepEqual(comms.activeProfile(S, 'practice', null), { profile: 'activeCoaching', automatic: true });
  assert.deepEqual(comms.activeProfile(S, 'qualifying', null), { profile: 'minimal', automatic: true });
  assert.deepEqual(comms.activeProfile(S, 'race', null), { profile: 'professional', automatic: true });
  assert.deepEqual(comms.activeProfile(S, 'garage', null), { profile: 'onDemand', automatic: true });
  assert.deepEqual(comms.activeProfile(S, 'race', 'intensiveTraining'), { profile: 'intensiveTraining', automatic: false });
});

test('scoring: deterministic, within its ranges, penalties lower it', () => {
  const a = engine.scoreInsight(insight(), engine.emptyMemory(), ctx());
  const b = engine.scoreInsight(insight(), engine.emptyMemory(), ctx());
  assert.deepEqual(a, b);
  assert.ok(a.severity <= 30 && a.actionability <= 25 && a.novelty <= 20 && a.confidence <= 15 && a.timeSensitivity <= 10);
  assert.ok(a.total >= 70, `a strong strategy message clears Professional (${a.total})`);
  const busy = engine.scoreInsight(insight(), engine.emptyMemory(), ctx({ workload: 'moderate' }));
  assert.ok(busy.total < a.total && busy.penalties.driverWorkload);
  const stale = engine.scoreInsight(insight({ dataAgeMs: 4000 }), engine.emptyMemory(), ctx());
  assert.ok(stale.penalties.staleTelemetry);
});

test('a telemetry update alone never speaks: routine information is suppressed', () => {
  const routine = insight({ key: 'routine.lap', category: 'routine', priority: 10, message: 'Lap completed in 1:41.2.', severity: 2, actionability: 0, timeSensitivity: 2 });
  const r = engine.decide(engine.emptyMemory(), [routine], ctx());
  assert.equal(r.transmission, null);
  assert.equal(r.decisions[0].outcome, 'suppressedLowSignificance');
});

test('On Demand: nothing unsolicited but critical warnings', () => {
  const r = engine.decide(engine.emptyMemory(), [insight()], ctx({ profile: 'onDemand' }));
  assert.equal(r.transmission, null);
  assert.equal(r.decisions[0].outcome, 'suppressedLowSignificance');
  const c = engine.decide(engine.emptyMemory(), [critical()], ctx({ profile: 'onDemand' }));
  assert.equal(c.transmission?.priority, 100);
});

test('critical warnings bypass cooldowns and workload, wait only for the driver to finish transmitting', () => {
  let m = engine.decide(engine.emptyMemory(), [insight()], ctx()).memory;
  // Within the profile cooldown and under critical workload, a critical warning still goes
  const r = engine.decide(m, [critical()], ctx({ now: T0 + 2000, workload: 'critical' }));
  assert.equal(r.transmission?.category, 'critical');
  assert.equal(r.decisions.find((d) => d.outcome === 'transmitted').reason.startsWith('Critical'), true);
  // The driver is talking: it waits, then goes the moment they stop
  m = engine.emptyMemory();
  const held = engine.decide(m, [critical()], ctx({ conversation: { ...quiet, driverTransmitting: true } }));
  assert.equal(held.transmission, null);
  assert.equal(held.decisions[0].outcome, 'deferredConversation');
  const after = engine.decide(held.memory, [], ctx({ now: T0 + 1500 }));
  assert.equal(after.transmission?.category, 'critical');
  // Not repeated inside its reminder time unless it gets worse
  const again = engine.decide(after.memory, [critical()], ctx({ now: T0 + 20_000 }));
  assert.equal(again.transmission, null);
  assert.equal(again.decisions[0].outcome, 'suppressedDuplicate');
  const worse = engine.decide(after.memory, [critical({ level: 2 })], ctx({ now: T0 + 25_000 }));
  assert.equal(worse.transmission?.category, 'critical');
});

test('duplicates: the same key with unchanged facts, and the same words about the same corner, are suppressed', () => {
  const first = engine.decide(engine.emptyMemory(), [insight()], ctx());
  assert.ok(first.transmission);
  const same = engine.decide(first.memory, [insight({ createdAt: T0 + 50_000, expiresAt: T0 + 80_000 })], ctx({ now: T0 + 50_000 }));
  assert.equal(same.decisions[0].outcome, 'suppressedDuplicate');
  const coach = (id, msg, key) => insight({ id, key, category: 'coaching', priority: 60, corner: 'T5', message: msg, severity: 25, actionability: 22, timeSensitivity: 3, facts: { area: 'T5' }, dataAgeMs: null, expiresAt: T0 + 400_000 });
  const said = engine.decide(engine.emptyMemory(), [coach('c1', 'You are losing two tenths in Turn 5 by braking 15 ft later than your best.', 'coach.T5.brakingLate')], ctx({ profile: 'activeCoaching' }));
  assert.ok(said.transmission);
  const reworded = engine.decide(said.memory, [coach('c2', 'Losing 2 tenths at T5: your braking is 15 ft later than your best run.', 'coach.T5.other')], ctx({ profile: 'activeCoaching', now: T0 + 200_000, lap: 7 }));
  assert.equal(reworded.decisions[0].outcome, 'suppressedDuplicate');
  assert.ok(engine.similarity('Turn 5 braking too late', 'T5: brake later') > 0.5);
});

test('cooldowns: the profile spaces unsolicited messages; an urgent strategy call waits it out', () => {
  const first = engine.decide(engine.emptyMemory(), [insight()], ctx());
  const weather = insight({ key: 'weather.rain', category: 'weather', priority: 60, message: 'Rain starting, light.', timeSensitivity: 5, facts: { rain: 8 } });
  const r = engine.decide(first.memory, [weather], ctx({ now: T0 + 10_000 }));
  assert.equal(r.decisions[0].outcome, 'suppressedCooldown');
  const fuel = insight({ key: 'fuel.short', category: 'fuel', priority: 80, timeSensitivity: 7, message: 'Fuel: about one lap short of the finish.', facts: { short: 1 }, expiresAt: T0 + 90_000 });
  const kept = engine.decide(first.memory, [fuel], ctx({ now: T0 + 10_000 }));
  assert.equal(kept.transmission, null);
  assert.equal(kept.memory.pending.length, 1);
  const later = engine.decide(kept.memory, [], ctx({ now: T0 + 46_000 }));
  assert.equal(later.transmission?.keys[0], 'fuel.short');
});

test('workload: braking and cornering defer non-critical messages; they expire if no moment comes', () => {
  const samples = (brake, steer) => Array.from({ length: 20 }, (_, i) => [100 + i * 0.05, 0, brake, steer, 3, 40, 0]);
  assert.equal(workload.classifyWorkload({ samples: samples(0.8, 0.3), ageMs: 200, onTrack: true, onPitRoad: false, inCorner: true, nearestCarSeconds: 3, raceStart: false }, 'normal').level, 'critical');
  assert.equal(workload.classifyWorkload({ samples: samples(0.7, 0), ageMs: 200, onTrack: true, onPitRoad: false, inCorner: false, nearestCarSeconds: 3, raceStart: false }, 'normal').level, 'high');
  assert.equal(workload.classifyWorkload({ samples: samples(0, 0.01), ageMs: 200, onTrack: true, onPitRoad: false, inCorner: false, nearestCarSeconds: 3, raceStart: false }, 'normal').level, 'low');
  assert.equal(workload.classifyWorkload({ samples: [], ageMs: null, onTrack: true, onPitRoad: false, inCorner: null, nearestCarSeconds: null, raceStart: false }, 'normal').level, 'unknown');
  assert.equal(workload.classifyWorkload({ samples: samples(0, 0), ageMs: 200, onTrack: true, onPitRoad: false, inCorner: false, nearestCarSeconds: null, raceStart: true }, 'normal').level, 'critical');

  const coachMsg = insight({ key: 'coach.T5.brakingLate', category: 'coaching', priority: 60, corner: 'T5', timeSensitivity: 3, severity: 25, actionability: 22, message: 'Turn 5: brake 15 ft earlier.', expiresAt: T0 + 90_000, dataAgeMs: null });
  const held = engine.decide(engine.emptyMemory(), [coachMsg], ctx({ workload: 'high' }));
  assert.equal(held.transmission, null);
  assert.equal(held.decisions[0].outcome, 'deferredWorkload');
  const straight = engine.decide(held.memory, [], ctx({ now: T0 + 3000 }));
  assert.equal(straight.transmission?.keys[0], 'coach.T5.brakingLate');
  const never = engine.decide(held.memory, [], ctx({ now: T0 + (S.maxDeferSeconds + 1) * 1000, workload: 'high' }));
  assert.equal(never.decisions[0].outcome, 'expired');
});

test('stale and low-confidence messages are suppressed; expired ones dropped', () => {
  assert.equal(engine.decide(engine.emptyMemory(), [insight({ dataAgeMs: 9000 })], ctx()).decisions[0].outcome, 'suppressedStale');
  assert.equal(engine.decide(engine.emptyMemory(), [insight({ confidence: 0.3 })], ctx()).decisions[0].outcome, 'suppressedConfidence');
  assert.equal(engine.decide(engine.emptyMemory(), [insight({ expiresAt: T0 - 1 })], ctx()).decisions[0].outcome, 'expired');
});

test('a conversation holds unsolicited messages until it has been quiet a while', () => {
  const talking = engine.decide(engine.emptyMemory(), [insight()], ctx({ conversation: { ...quiet, lastDriverAt: T0 - 2000 } }));
  assert.equal(talking.decisions[0].outcome, 'deferredConversation');
  const later = engine.decide(talking.memory, [], ctx({ now: T0 + S.conversationQuietSeconds * 1000 }));
  assert.ok(later.transmission);
});

test('aggregation: related messages found together go out as one call', () => {
  const brake = insight({ id: 'a1', key: 'coach.T5.brakingLate', category: 'coaching', priority: 60, corner: 'T5', severity: 26, actionability: 22, timeSensitivity: 3, message: 'Losing two tenths in Turn 5: brake slightly earlier.', dataAgeMs: null, expiresAt: T0 + 90_000 });
  const exit = insight({ id: 'a2', key: 'coach.T5.lateThrottle', category: 'coaching', priority: 60, corner: 'T5', severity: 24, actionability: 22, timeSensitivity: 3, message: 'Back on throttle earlier on exit.', dataAgeMs: null, expiresAt: T0 + 90_000, createdAt: T0 + 1000 });
  const r = engine.decide(engine.emptyMemory(), [brake, exit], ctx({ profile: 'activeCoaching' }));
  assert.deepEqual(r.transmission?.keys, ['coach.T5.brakingLate', 'coach.T5.lateThrottle']);
  assert.ok(r.decisions.some((d) => d.outcome === 'aggregated'));
  // Never with a critical warning
  const c = engine.decide(engine.emptyMemory(), [critical(), insight()], ctx());
  assert.deepEqual(c.transmission?.keys, ['flag.yellow']);
});

test('coaching: at most the profile’s messages a lap', () => {
  const a = insight({ id: 'x1', key: 'coach.T5.brakingLate', category: 'coaching', priority: 60, corner: 'T5', severity: 26, actionability: 22, timeSensitivity: 3, message: 'Turn 5: brake earlier.', dataAgeMs: null, expiresAt: T0 + 900_000 });
  const b = insight({ id: 'x2', key: 'coach.T9.lowExit', category: 'coaching', priority: 60, corner: 'T9', severity: 26, actionability: 22, timeSensitivity: 3, message: 'Turn 9: carry more exit speed.', dataAgeMs: null, expiresAt: T0 + 900_000 });
  const first = engine.decide(engine.emptyMemory(), [a], ctx());
  const second = engine.decide(first.memory, [b], ctx({ now: T0 + 120_000 }));
  assert.equal(second.decisions[0].outcome, 'suppressedCooldown');
  assert.match(second.decisions[0].reason, /this lap/);
  const nextLap = engine.decide(first.memory, [{ ...b, id: 'x3' }], ctx({ now: T0 + 120_000, lap: 6 }));
  assert.ok(nextLap.transmission);
});

// ---- Coaching objectives ----

const run = (lap, seconds, brakeFeet, minSpeedMph = 60) => ({ lap: String(lap), seconds, brakeFeet, minSpeedMph, exitSpeedMph: 90, throttle: { pickupFeet: 200 } });
const areasFor = (t5) => [
  { name: 'T5', runs: t5 },
  { name: 'T9', runs: t5.map((r, i) => run(i + 1, 10 + (i % 2) * 0.01, 300)) },
];

test('coaching: a pattern across laps, not a single bad lap, becomes the objective', () => {
  const P = S.profiles.professional;
  const oneBad = [run(1, 12.0, 400), run(2, 12.4, 440), run(3, 12.01, 400), run(4, 12.02, 401)];
  assert.equal(coaching.observe(areasFor(oneBad), P, 'standard').length, 0);
  const pattern = [run(1, 12.0, 400), run(2, 12.25, 420), run(3, 12.22, 418), run(4, 12.24, 421)];
  const found = coaching.observe(areasFor(pattern), P, 'standard');
  assert.equal(found[0].area, 'T5');
  assert.equal(found[0].cause, 'brakingLate');
  // Brake figures to the nearest 5 ft, never hedged
  assert.match(found[0].evidence, /20 ft later/);
  assert.doesNotMatch(found[0].evidence + found[0].recommendation, /\babout\b|\baround\b/);
});

test('coaching lifecycle: identified, communicated, improving with praise once, achieved; one objective at a time', () => {
  const P = S.profiles.professional;
  let laps = [run(1, 12.0, 400), run(2, 12.25, 420), run(3, 12.22, 418), run(4, 12.24, 421)];
  let r = coaching.updateCoaching(coaching.emptyCoaching(), 's', areasFor(laps), P, S, 'standard', T0, 4);
  assert.equal(r.state.objective.status, 'identified');
  assert.equal(r.insights.length, 1);
  let state = coaching.markCommunicated(r.state, r.insights.map((i) => i.key), areasFor(laps));
  assert.equal(state.objective.status, 'communicated');
  const praised = [];
  for (const [i, s] of [12.04, 12.03, 12.02].entries()) {
    laps = [...laps, run(5 + i, s, 402)];
    r = coaching.updateCoaching(state, 's', areasFor(laps), P, S, 'standard', T0 + i * 100_000, 5 + i);
    state = r.state;
    praised.push(...r.insights.filter((x) => x.category === 'feedback'));
  }
  assert.equal(praised.length, 1, 'praised once, not every lap');
  assert.equal(state.history.at(-1).status, 'achieved');
  assert.ok(state.objective === null || state.objective.area !== 'T5' || state.objective.cause !== 'brakingLate');
});

test('improvement is acknowledged in the coaching profiles once the advice was said', () => {
  const P = S.profiles.activeCoaching;
  let laps = [run(1, 12.0, 400), run(2, 12.25, 420), run(3, 12.22, 418), run(4, 12.24, 421)];
  let r = coaching.updateCoaching(coaching.emptyCoaching(), 's', areasFor(laps), P, S, 'standard', T0, 4);
  let m = engine.decide(engine.emptyMemory(), r.insights, ctx({ profile: 'activeCoaching', lap: 4 }));
  assert.ok(m.transmission, 'the coaching point is said');
  let state = coaching.markCommunicated(r.state, m.transmission.keys, areasFor(laps));
  let praise = null;
  for (const [i, sec] of [12.05, 12.04].entries()) {
    laps = [...laps, run(5 + i, sec, 401)];
    r = coaching.updateCoaching(state, 's', areasFor(laps), P, S, 'standard', T0 + (i + 1) * 100_000, 5 + i);
    state = r.state;
    const d = engine.decide(m.memory, r.insights, ctx({ profile: 'activeCoaching', now: T0 + (i + 1) * 100_000, lap: 5 + i }));
    m = d;
    if (d.transmission?.category === 'feedback') praise = d.transmission;
  }
  assert.ok(praise, 'the improvement is acknowledged');
  assert.match(praise.message, /since the advice/);
});

test('coaching lifecycle: no improvement is reassessed once with refined advice, then dropped', () => {
  const P = S.profiles.professional;
  let laps = [run(1, 12.0, 400), run(2, 12.25, 420), run(3, 12.22, 418), run(4, 12.24, 421)];
  let r = coaching.updateCoaching(coaching.emptyCoaching(), 's', areasFor(laps), P, S, 'standard', T0, 4);
  let state = coaching.markCommunicated(r.state, r.insights.map((i) => i.key), areasFor(laps));
  const refines = [];
  for (let i = 0; i < 4; i++) {
    laps = [...laps, run(5 + i, 12.23, 420)];
    r = coaching.updateCoaching(state, 's', areasFor(laps), P, S, 'standard', T0 + i * 100_000, 5 + i);
    state = r.state;
    refines.push(...r.insights.filter((x) => x.key.endsWith('.refine')));
  }
  assert.equal(refines.length, 1);
  assert.equal(state.objective.status, 'reassessment');
  state = coaching.markCommunicated(state, refines.map((x) => x.key), areasFor(laps));
  for (let i = 0; i < 4; i++) {
    laps = [...laps, run(9 + i, 12.23, 420)];
    r = coaching.updateCoaching(state, 's', areasFor(laps), P, S, 'standard', T0 + (5 + i) * 100_000, 9 + i);
    state = r.state;
  }
  assert.ok(state.history.some((h) => h.area === 'T5' && h.status === 'reassessment'));
  assert.ok(!r.insights.some((x) => x.key === 'coach.T5.brakingLate.refine'), 'not refined a second time');
});

// ---- Live detectors ----

const snap = (over = {}) => ({
  live: true,
  receivedAt: null,
  ageMs: 400,
  stale: false,
  units: 'metric',
  simulator: 'iracing',
  car: 'Porsche 911 GT3 R (992)',
  track: 'Road Atlanta',
  trackKey: 'roadatlanta full',
  sessionType: 'Race',
  sessionName: 'RACE',
  profile: 'race',
  onTrack: true,
  onPitRoad: false,
  pitLimiter: false,
  lap: 3,
  lapsTotal: 12,
  lapsRemaining: 9,
  timeRemainingSeconds: null,
  position: 4,
  classPosition: 4,
  classCars: 20,
  lastLap: 100.5,
  bestLap: 100.2,
  deltaToBest: 0,
  speed: null,
  gear: 4,
  incidents: 0,
  ahead: { driver: 'A. Driver', number: '7', classPosition: 3, gapSeconds: 4.0, gapFrom: 'liveTiming', lastLap: 100.4, bestLap: 100.1, onPitRoad: false },
  behind: { driver: 'B. Driver', number: '12', classPosition: 5, gapSeconds: 3.0, gapFrom: 'liveTiming', lastLap: 100.4, bestLap: 100.3, onPitRoad: false },
  fuel: null,
  pitLoss: null,
  weather: null,
  flag: { flag: 'green', waving: false, notes: [], driverFlags: [] },
  corner: 'T5',
  setup: null,
  recentEvents: [],
  ...over,
});

test('detectors: the same telemetry again proposes nothing new (edge triggered, with hysteresis)', () => {
  let st = insights.emptyDetectors();
  let r = insights.detectInsights(st, snap({ flag: { flag: 'caution', waving: true, notes: [], driverFlags: [] } }), S, T0);
  assert.ok(r.insights.some((i) => i.key === 'flag.yellow'));
  st = r.state;
  for (let t = 1; t <= 20; t++) {
    r = insights.detectInsights(st, snap({ flag: { flag: 'caution', waving: true, notes: [], driverFlags: [] } }), S, T0 + t * 1500);
    st = r.state;
    assert.equal(r.insights.length, 0);
  }
});

// ---- The 20-minute simulated race (Professional) ----

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test('simulated 20-minute race, Professional profile: few, meaningful, never duplicated, critical delivered', () => {
  const rand = rng(7);
  const settings = S;
  const profile = 'professional';
  const LAP = 100; // seconds a lap
  const TICK = 1.5; // the Live Radio tab's poll
  const END = 20 * 60;
  let det = insights.emptyDetectors();
  let mem = engine.emptyMemory();
  let coach = coaching.emptyCoaching();
  let areas = null;
  const t5 = [];
  const decisions = [];
  const sent = [];
  let lastLapSeen = 0;
  let bestLap = null;
  let lastLap = null;
  const driverQuestions = [5 * 60, 14 * 60];
  let lastDriverAt = null;
  let lastEngineerAt = null;
  let engineerUntil = 0;
  const criticalFound = new Map();
  const pending = [];

  for (let t = 0; t < END; t += TICK) {
    const now = T0 + t * 1000;
    const lap = 1 + Math.floor(t / LAP);
    const inLap = (t % LAP) / LAP;
    // Lap completed: a lap time, sometimes a personal best
    if (lap > lastLapSeen) {
      if (lastLapSeen > 0) {
        lastLap = 101 - (lastLapSeen === 3 || lastLapSeen === 8 ? 0.6 : 0) + rand() * 0.4;
        bestLap = bestLap === null ? lastLap : Math.min(bestLap, lastLap);
        // T5 measured each lap: late braking costs about 0.25 s until the advice lands
        const fixed = sent.some((s) => s.keys.some((k) => k.startsWith('coach.T5')));
        t5.push(run(lastLapSeen, 12 + (lastLapSeen === 1 ? 0 : fixed ? 0.03 + rand() * 0.02 : 0.24 + rand() * 0.03), lastLapSeen === 1 || fixed ? 400 : 420));
        if (t5.length >= 3) {
          areas = areasFor(t5);
          const u = coaching.updateCoaching(coach, 'race', areas, settings.profiles[profile], settings, 'standard', now, lap);
          coach = u.state;
          pending.push(...u.insights);
        }
      }
      lastLapSeen = lap;
    }
    // A caution from 9:00 to 9:40, then green
    const flag = t >= 540 && t < 580 ? { flag: 'caution', waving: true, notes: [], driverFlags: [] } : { flag: 'green', waving: false, notes: [], driverFlags: [] };
    // The car behind closes from lap 4 to lap 8, then drops back
    const behindGap = lap < 4 ? 3.2 : lap <= 8 ? 3.2 - (lap - 3) * 0.45 : 2.5 + (lap - 8) * 0.3;
    // Fuel: a little short of the finish for most of the race
    const level = 28 - t * (2.5 / LAP);
    const fuel = { unit: 'L', level, perLap: 2.5, lapsOfFuel: Math.round((level / 2.5) * 10) / 10, lapsToGo: 12 - lap + (1 - inLap), lapsToGoFrom: 'laps', neededToFinish: null, short: null, stopsNeeded: 0, addNowToFinish: null, latestStopInLaps: null, earliestOneStopInLaps: null, estimated: [] };
    const s = snap({ lap, lastLap, bestLap, flag, fuel, behind: { ...snap().behind, gapSeconds: Math.round(behindGap * 100) / 100 } });
    const d = insights.detectInsights(det, s, settings, now);
    det = d.state;
    for (const i of d.insights) if (i.priority >= 100 && !criticalFound.has(i.key)) criticalFound.set(i.key, now);
    // Workload: braking and cornering about 40% of the lap
    const phase = (t % 25) / 25;
    const wl = phase < 0.15 ? 'critical' : phase < 0.4 ? 'high' : phase < 0.5 ? 'moderate' : 'low';
    // The driver asks two questions; the engineer answers for about 6 s
    if (driverQuestions.some((q) => t >= q && t < q + TICK)) {
      lastDriverAt = now;
      engineerUntil = now + 8000;
    }
    const conversation = { driverTransmitting: false, engineerSpeaking: now < engineerUntil && now > (lastDriverAt ?? 0) + 2000, awaitingReply: lastDriverAt !== null && now < (lastDriverAt ?? 0) + 2000, lastDriverAt, lastEngineerAt };
    if (now >= engineerUntil && engineerUntil) lastEngineerAt = engineerUntil;
    const r = engine.decide(mem, [...d.insights, ...pending.splice(0)], { now, profile, settings, workload: wl, conversation, lap });
    mem = r.memory;
    decisions.push(...r.decisions);
    if (r.transmission) {
      sent.push({ ...r.transmission, at: now, lap });
      coach = coaching.markCommunicated(coach, r.transmission.keys, areas);
      engineerUntil = now + 5000;
    }
  }

  const unsolicited = sent.filter((x) => x.priority < 100);
  const criticalSent = sent.filter((x) => x.priority >= 100);
  const gaps = sent.slice(1).map((x, i) => (x.at - sent[i].at) / 1000);
  const count = (o) => decisions.filter((d) => d.outcome === o).length;
  const byPrefix = (p) => decisions.filter((d) => d.outcome.startsWith(p)).length;
  // A critical warning may be said again only as it gets worse (a higher level); flags change by themselves
  const keyRepeats = sent.flatMap((x) => x.keys).filter((k, i, all) => all.indexOf(k) !== i && !k.startsWith('flag.'));
  const criticalLevels = new Map();
  const criticalRepeats = [];
  const levelOf = new Map(decisions.filter((d) => d.outcome === 'transmitted').map((d) => [d.insight.id, d.insight.level ?? 0]));
  for (const x of sent.filter((y) => y.priority >= 100)) for (const [i, k] of x.keys.entries()) {
    const level = levelOf.get(x.insightIds[i]) ?? 0;
    if (criticalLevels.has(k) && level <= criticalLevels.get(k)) criticalRepeats.push(k);
    criticalLevels.set(k, level);
  }
  const plainRepeats = keyRepeats.filter((k) => !criticalLevels.has(k));
  const coachingPerLap = {};
  for (const x of sent) if (x.category === 'coaching') coachingPerLap[x.lap] = (coachingPerLap[x.lap] ?? 0) + 1;
  const criticalLatency = [...criticalFound].map(([k, at]) => {
    const s = sent.find((x) => x.keys.includes(k) && x.at >= at);
    return s ? (s.at - at) / 1000 : null;
  });

  console.log('\n--- Simulated 20-minute race, Professional profile ---');
  for (const x of sent) console.log(`  ${String(Math.round((x.at - T0) / 1000)).padStart(4)} s  lap ${String(x.lap).padStart(2)}  P${x.priority}  ${x.keys.join(' + ')}`);
  // RADIO_SIM_DEBUG=1 prints every decision, for tuning
  if (process.env.RADIO_SIM_DEBUG) for (const d of decisions) console.log(`    ${String(Math.round((d.at - T0) / 1000)).padStart(4)} s ${d.insight.key.padEnd(28)} ${d.outcome.padEnd(26)} ${d.score?.total ?? ''} ${d.reason}`);
  console.log(`  Unsolicited (non-critical): ${unsolicited.length}`);
  console.log(`  Critical warnings: ${criticalSent.length} (found ${criticalFound.size}; delivered after ${criticalLatency.map((s) => (s === null ? 'never' : `${s} s`)).join(', ')})`);
  console.log(`  Average time between transmissions: ${gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : '—'} s`);
  console.log(`  Duplicates transmitted: ${plainRepeats.length + criticalRepeats.length}; duplicates prevented: ${count('suppressedDuplicate')}`);
  console.log(`  Suppressed: ${byPrefix('suppressed')} (low significance ${count('suppressedLowSignificance')}, cooldown ${count('suppressedCooldown')}, confidence ${count('suppressedConfidence')}, stale ${count('suppressedStale')})`);
  console.log(`  Deferred: ${byPrefix('deferred')} (workload ${count('deferredWorkload')}, conversation ${count('deferredConversation')}); expired ${count('expired')}; aggregated ${count('aggregated')}`);
  console.log(`  Coaching messages per lap: ${JSON.stringify(coachingPerLap)}`);
  console.log('  Driver-initiated latency: driver questions never pass through the engine (0 ms added); measured end to end in the browser.');

  assert.ok(unsolicited.length >= 1 && unsolicited.length <= 15, `unsolicited ${unsolicited.length}`);
  assert.equal(plainRepeats.length, 0, `repeated keys: ${plainRepeats}`);
  assert.equal(criticalRepeats.length, 0, `critical warnings repeated without getting worse: ${criticalRepeats}`);
  assert.ok(criticalSent.length >= 1, 'the caution is called');
  assert.ok(criticalLatency.every((s) => s !== null && s <= 3), 'critical warnings go within a poll or two');
  assert.ok(Object.values(coachingPerLap).every((n) => n <= 1), 'Professional: at most one coaching message a lap');
  assert.ok(!sent.some((x) => x.keys.includes('routine.lap')), 'no routine lap times');
  assert.ok(gaps.every((g) => g >= 0));
  // Nothing unsolicited during the driver's questions
  for (const q of driverQuestions) assert.ok(!unsolicited.some((x) => (x.at - T0) / 1000 >= q && (x.at - T0) / 1000 < q + S.conversationQuietSeconds));
});

