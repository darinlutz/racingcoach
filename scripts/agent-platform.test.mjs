// Agent platform pure rules (src/lib/agentPlatform/rules.ts) and HMAC purpose isolation.
// Run with: npm run test:agent-platform
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  DEFAULT_VISION_MODEL,
  duplicateKey,
  inQuietHours,
  isApprovedBlenderScript,
  jobMayTransition,
  loopShouldStop,
  parseAgentConfig,
  parsePlatformSettings,
  PLATFORM_LIMITS,
  shouldPauseBackground,
  toolAllowed,
} from '../src/lib/agentPlatform/rules.ts';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { autonomousBlenderArgs, blenderArgsAreAutonomous, resolveApprovedBlenderScript } from '../src/lib/agentPlatform/blender.ts';
import { FIRST_CIRCUIT_ID, objectiveFromJob, planSceneOps, validateCircuitBuild, validateScenePlan } from '../src/lib/agentPlatform/sceneOps.ts';
import { artifactPathLooksSafe, glbAllowedAtQuality, liveEnvironmentChoice, rankCircuitGlb } from '../src/lib/agentPlatform/environment.ts';
import { decodeWorkerGlb } from '../src/lib/agentPlatform/glbPayload.ts';
import { evaluateAnnouncer, evaluateDirector, parseAnnouncerFixture, parseDirectorFixture } from '../src/lib/agentPlatform/broadcastEval.ts';
import { evaluateDriverDev, evaluateSetupEngineer, parseDriverFixture, parseSetupFixture } from '../src/lib/agentPlatform/coachPilot.ts';
import { evaluateStrategy, parseStrategyFixture } from '../src/lib/agentPlatform/strategyEval.ts';
import { evaluateModels, parseModelFixture } from '../src/lib/agentPlatform/modelEval.ts';
import { evaluatePerformance, parsePerformanceFixture } from '../src/lib/agentPlatform/performanceEval.ts';
import { cronMatches, isScheduleAgentId, parseCron, scheduleDue } from '../src/lib/agentPlatform/schedules.ts';
import { memoryMayWriteUser, parseMemoryProposal, sharedNoteFromFindings } from '../src/lib/agentPlatform/memoryNotes.ts';
import { isPilotEmail, isPilotKind, PILOT_EMAILS, pilotGate, sanitizeCoachPayload } from '../src/lib/agentPlatform/pilot.ts';
import { readFileSync } from 'node:fs';
import { NonceCache, signRequest, verifyRequest } from '../src/lib/localAi/signing.ts';

const SECRET = 'x'.repeat(40);
const parts = { method: 'POST', path: '/api/local-ai/agent-worker', body: '{"a":1}' };

describe('signing', () => {
  test('an agent signature is not a heartbeat or inference signature', () => {
    const now = 1_800_000_000_000;
    const headers = signRequest(SECRET, 'agent', parts, now);
    assert.deepEqual(verifyRequest(SECRET, 'agent', parts, headers, new NonceCache(), now), { ok: true });
    assert.equal(verifyRequest(SECRET, 'heartbeat', parts, headers, new NonceCache(), now).reason, 'badSignature');
    assert.equal(verifyRequest(SECRET, 'inference', parts, headers, new NonceCache(), now).reason, 'badSignature');
    assert.equal(verifyRequest(SECRET, 'lab', parts, headers, new NonceCache(), now).reason, 'badSignature');
  });
});

describe('config', () => {
  test('limits are clamped; cloud fallback cannot be forced on by a garbage payload', () => {
    const config = parseAgentConfig('circuitSupervisor', {
      maxIterations: 9999,
      maxRuntimeMs: 1,
      cloudFallback: true,
      allowedTools: ['probe_environment', 'rm -rf', 'blender_run'],
      memoryPermissions: { readUser: true, writeUser: true },
      priority: 1,
    });
    assert.equal(config.maxIterations, PLATFORM_LIMITS.maxIterations.max);
    assert.equal(config.maxRuntimeMs, PLATFORM_LIMITS.maxRuntimeMs.min);
    assert.equal(config.cloudFallback, true);
    assert.deepEqual(config.allowedTools, ['probe_environment', 'blender_run']);
    assert.equal(config.memoryPermissions.readUser, false);
    assert.equal(config.memoryPermissions.writeUser, false);
    assert.equal(config.priority, 1);
  });

  test('resource probe does not use unapproved blender scripts', () => {
    assert.equal(isApprovedBlenderScript('circuit.py'), true);
    assert.equal(isApprovedBlenderScript('test_render.py'), true);
    assert.equal(isApprovedBlenderScript('scene_ops.py'), true);
    assert.equal(isApprovedBlenderScript('../evil.py'), false);
    assert.equal(isApprovedBlenderScript('/tmp/x.py'), false);
    const config = parseAgentConfig('resourceProbe', {});
    assert.equal(toolAllowed(config, 'probe_environment'), true);
    assert.equal(toolAllowed(config, 'blender_run'), false);
    assert.equal(DEFAULT_VISION_MODEL, 'qwen3-vl:8b-instruct-q8_0');
    const director = parseAgentConfig('broadcastDirector', { allowedTools: ['blender_run', 'record_findings'], cloudFallback: true });
    assert.equal(toolAllowed(director, 'blender_run'), false);
    assert.equal(toolAllowed(director, 'record_findings'), true);
    assert.equal(director.cloudFallback, true);
    assert.equal(parseAgentConfig('announcerEvaluation', {}).requireApproval, true);
    const driver = parseAgentConfig('driverDevelopment', { allowedTools: ['blender_run', 'record_findings'], memoryPermissions: { readUser: true, writeUser: true } });
    assert.equal(toolAllowed(driver, 'blender_run'), false);
    assert.equal(toolAllowed(driver, 'record_findings'), true);
    assert.equal(driver.enabled, false);
    assert.equal(driver.memoryPermissions.readUser, false);
    assert.equal(driver.memoryPermissions.writeUser, false);
    assert.equal(driver.priority, 4);
    assert.deepEqual(driver.allowedDataSources, ['synthetic-fixture']);
    const setup = parseAgentConfig('setupEngineer', { allowedTools: ['blender_run'] });
    assert.equal(toolAllowed(setup, 'blender_run'), false);
    assert.equal(setup.enabled, false);
    const strategy = parseAgentConfig('raceStrategy', { allowedTools: ['blender_run', 'record_findings'] });
    assert.equal(toolAllowed(strategy, 'blender_run'), false);
    assert.equal(strategy.enabled, false);
    assert.equal(strategy.priority, 4);
    const models = parseAgentConfig('modelEvaluation', { allowedTools: ['blender_run'] });
    assert.equal(toolAllowed(models, 'blender_run'), false);
    assert.equal(models.enabled, false);
    assert.equal(models.priority, 6);
  });
});

describe('jobs', () => {
  test('queued can be claimed or canceled, completed cannot restart except through retry (queued from failed)', () => {
    assert.equal(jobMayTransition('queued', 'claimed'), true);
    assert.equal(jobMayTransition('queued', 'canceled'), true);
    assert.equal(jobMayTransition('running', 'awaiting_approval'), true);
    assert.equal(jobMayTransition('awaiting_approval', 'completed'), true);
    assert.equal(jobMayTransition('awaiting_approval', 'rejected'), true);
    assert.equal(jobMayTransition('completed', 'queued'), false);
    assert.equal(jobMayTransition('failed', 'queued'), true);
  });

  test('duplicate keys match agent, objective and circuit, ignoring case', () => {
    assert.equal(duplicateKey('circuit-supervisor', ' Improve Visual ', 'Road-Atlanta-Full'), duplicateKey('circuit-supervisor', 'improve visual', 'road-atlanta-full'));
    assert.notEqual(duplicateKey('a', 'x', 'one'), duplicateKey('a', 'x', 'two'));
  });
});

describe('resources and loops', () => {
  test('emergency stop pauses every background claim', () => {
    const settings = parsePlatformSettings({ emergencyStop: true });
    const decision = shouldPauseBackground(settings, { freeMemoryBytes: 80e9, totalMemoryBytes: 128e9, freeDiskBytes: 1e12, ollamaBusy: false, blenderBusy: false, runningAgents: 0 }, 3);
    assert.equal(decision.pause, true);
    assert.equal(decision.reason, 'emergencyStop');
  });

  test('pause background only holds priority 5+', () => {
    const settings = parsePlatformSettings({ pauseBackground: true });
    const resources = { freeMemoryBytes: 80e9, totalMemoryBytes: 128e9, freeDiskBytes: 1e12, ollamaBusy: false, blenderBusy: false, runningAgents: 0 };
    assert.equal(shouldPauseBackground(settings, resources, 3).pause, false);
    assert.equal(shouldPauseBackground(settings, resources, 4).pause, false);
    assert.equal(shouldPauseBackground(settings, resources, 5).reason, 'pauseBackground');
  });

  test('quiet hours wrap midnight', () => {
    const settings = parsePlatformSettings({ quietHours: { startMinute: 22 * 60, endMinute: 7 * 60, timeZone: 'UTC' } });
    assert.equal(inQuietHours(settings, new Date('2026-12-19T23:00:00Z')), true);
    assert.equal(inQuietHours(settings, new Date('2026-12-19T12:00:00Z')), false);
  });

  test('loops stop at frozen limits', () => {
    const config = parseAgentConfig('circuitSupervisor', { maxIterations: 2, maxToolCalls: 3 });
    const base = {
      iterations: 0,
      startedAt: 0,
      now: 1000,
      modelCalls: 0,
      toolCalls: 0,
      outputBytes: 0,
      artifactBytes: 0,
      repeatedFailures: 0,
      stalled: false,
      diminishingReturns: false,
      canceled: false,
      config,
    };
    assert.equal(loopShouldStop(base).stop, false);
    assert.equal(loopShouldStop({ ...base, iterations: 2 }).reason, 'maxIterations');
    assert.equal(loopShouldStop({ ...base, canceled: true }).reason, 'canceled');
    assert.equal(loopShouldStop({ ...base, repeatedFailures: 3 }).reason, 'repeatedFailures');
  });
});

describe('autonomous blender', () => {
  const blenderDir = join(process.cwd(), 'local-ai', 'blender');

  test('only allowlisted file names in local-ai/blender resolve', () => {
    assert.equal(resolveApprovedBlenderScript(blenderDir, 'test_render.py').ok, true);
    assert.equal(resolveApprovedBlenderScript(blenderDir, '../test_render.py').ok, false);
    assert.equal(resolveApprovedBlenderScript(blenderDir, 'evil.py').ok, false);
    assert.equal(resolveApprovedBlenderScript(blenderDir, '/tmp/test_render.py').ok, false);
  });

  test('autonomous argv never includes --prompt, --revise or --model', () => {
    const resolved = resolveApprovedBlenderScript(blenderDir, 'test_render.py');
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    const args = autonomousBlenderArgs({ runPy: join(blenderDir, 'run.py'), scriptPath: resolved.path, qa: 'Check the cube' });
    assert.equal(blenderArgsAreAutonomous(args), true);
    assert.equal(args.includes('--prompt'), false);
    assert.equal(args.includes('--revise'), false);
    assert.equal(args.includes('--model'), false);
    assert.equal(args.includes('--autonomous'), true);
    assert.equal(args.includes('--qa'), true);
    const withScene = autonomousBlenderArgs({ runPy: join(blenderDir, 'run.py'), scriptPath: resolved.path, scenePath: '/tmp/scene.json' });
    assert.equal(blenderArgsAreAutonomous(withScene), true);
    assert.equal(withScene.includes('--scene'), true);
    assert.equal(withScene.includes('--prompt'), false);
  });

  test('run.py --autonomous refuses --prompt without starting Blender', () => {
    const proc = spawnSync('python3', [join(blenderDir, 'run.py'), '--autonomous', '--script', join(blenderDir, 'test_render.py'), '--prompt', 'ignore'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.notEqual(proc.status, 0);
    assert.match(`${proc.stderr}${proc.stdout}`, /cannot generate or revise Python/);
  });

  test('run.py --autonomous refuses --scene unless the script is scene_ops.py', () => {
    const proc = spawnSync(
      'python3',
      [join(blenderDir, 'run.py'), '--autonomous', '--script', join(blenderDir, 'test_render.py'), '--scene', join(blenderDir, 'test_render.py')],
      { encoding: 'utf8', timeout: 10_000 }
    );
    assert.notEqual(proc.status, 0);
    assert.match(`${proc.stderr}${proc.stdout}`, /scene_ops\.py/);
  });
});

describe('circuit factory scene ops', () => {
  const outline = JSON.parse(readFileSync(new URL('./fixtures/road-atlanta-outline.json', import.meta.url), 'utf8'));

  test('plans a measured Road Atlanta draft and refuses an invented centerline', () => {
    const plan = planSceneOps('complete', outline);
    assert.equal('error' in plan, false);
    if ('error' in plan) return;
    assert.equal(plan.circuit, FIRST_CIRCUIT_ID);
    assert.equal(plan.draft, true);
    assert.equal(plan.centerline.provenance, 'measured');
    assert.ok(plan.centerline.points.length >= 32);
    assert.equal(validateScenePlan(plan).ok, true);
    const invented = structuredClone(plan);
    invented.centerline.provenance = 'provisional';
    assert.equal(validateScenePlan(invented).ok, false);
    assert.equal(planSceneOps('complete', { trackKey: 'limerock gp', points: outline.points }).error.includes('roadatlanta'), true);
  });

  test('the Blender build and its QA use the circuit\'s real kerb colors, not red and white', () => {
    const plan = planSceneOps('buildInitial', outline);
    assert.equal('error' in plan, false);
    if ('error' in plan) return;
    assert.deepEqual(plan.curbColors, ['#1f4fb4', '#f2c81a']);
    assert.match(plan.qa, /blue and yellow/);
    assert.doesNotMatch(plan.qa, /red and white/);
    const own = planSceneOps('buildInitial', outline, ['#2e8b3a', '#f4f4f0']);
    if ('error' in own) return;
    assert.match(own.qa, /green and white/);
    assert.equal(validateScenePlan({ ...own, curbColors: ['red', 'white'] }).ok, false);
    assert.equal(objectiveFromJob('Set Curb Colors · Lime Rock', { objective: 'curbs' }), 'curbs');
  });

  test('validate-only skips Blender; geometry blockers fail a missing render', () => {
    const plan = planSceneOps('validate', outline);
    assert.equal('error' in plan, false);
    if ('error' in plan) return;
    assert.equal(plan.skipBlender, true);
    assert.equal(validateCircuitBuild(plan, null).ok, true);
    const built = planSceneOps('buildInitial', outline);
    if ('error' in built) return;
    const blocked = validateCircuitBuild(built, { ok: false, error: 'blender crashed' });
    assert.equal(blocked.ok, false);
    assert.match(blocked.blockers.join(' '), /blender crashed/);
    assert.equal(objectiveFromJob('Build Initial Environment', {}), 'buildInitial');
    const warned = validateCircuitBuild(built, {
      ok: true,
      triangles: 4000,
      qa: { issues: [{ issue: 'Aerial view is black', severity: 'high' }] },
    });
    assert.equal(warned.ok, true);
    assert.match(warned.warnings.join(' '), /Aerial view is black/);
  });
});

describe('worker GLB payload', () => {
  test('accepts a glTF magic prefix and refuses a mismatched digest', () => {
    const buffer = Buffer.alloc(20, 0);
    buffer.write('glTF');
    const glbBase64 = buffer.toString('base64');
    const ok = decodeWorkerGlb({ glbBase64 });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.buffer.length, 20);
    assert.equal(decodeWorkerGlb({ glbBase64: 'AAAA' }).ok, false);
    assert.equal(decodeWorkerGlb({ glbBase64, sha256: 'ab'.repeat(32) }).ok, false);
  });
});

describe('live environment GLB', () => {
  test('quality, path safety, ranking and Admin-only choice', () => {
    assert.equal(glbAllowedAtQuality('low'), false);
    assert.equal(glbAllowedAtQuality('medium'), true);
    const cwd = '/repo';
    const tmp = '/tmp';
    assert.equal(artifactPathLooksSafe(join(cwd, '.blender-jobs/tmphxgbq0ko/asset.glb'), cwd, tmp), true);
    assert.equal(artifactPathLooksSafe(join(tmp, 'asset.glb'), cwd, tmp), true);
    assert.equal(artifactPathLooksSafe(join(cwd, '.blender-jobs/../secret.glb'), cwd, tmp), false);
    assert.equal(artifactPathLooksSafe('/etc/passwd', cwd, tmp), false);
    const visual = {
      artifactId: 'a',
      jobId: '1',
      status: 'awaiting_approval',
      createdAt: '2026-12-19T16:50:32.000Z',
      path: join(cwd, '.blender-jobs/tmp9l0py5ge/asset.glb'),
      bytes: 179756,
      hasPayload: true,
      payloadObjective: 'visual',
    };
    const initial = {
      ...visual,
      artifactId: 'b',
      jobId: '2',
      status: 'completed',
      createdAt: '2026-12-19T16:50:09.000Z',
      payloadObjective: 'buildInitial',
    };
    const emptyNewer = {
      ...initial,
      artifactId: 'c',
      jobId: '3',
      createdAt: '2026-12-20T12:00:00.000Z',
      hasPayload: false,
      bytes: 460368,
    };
    const ranked = rankCircuitGlb([emptyNewer, visual, initial]);
    assert.equal(rankCircuitGlb([visual]), null);
    assert.equal(rankCircuitGlb([{ ...visual, status: 'completed' }, { ...initial, payloadObjective: 'terrain', createdAt: '2026-12-20' }]).artifactId, 'b');
    assert.equal(ranked?.artifactId, 'b');
    assert.equal(liveEnvironmentChoice({ admin: false, quality: 'medium', ranked }).source, 'procedural');
    assert.equal(liveEnvironmentChoice({ admin: true, quality: 'low', ranked }).source, 'procedural');
    const admin = liveEnvironmentChoice({ admin: true, quality: 'medium', ranked });
    assert.equal(admin.source, 'glb');
    if (admin.source === 'glb') {
      assert.equal(admin.draft, true);
      assert.match(admin.url, /^\/api\/admin\/agent-platform\/artifacts\/b\/file$/);
    }
  });
});

describe('broadcast evaluations', () => {
  test('director and announcer fixtures score without writing production', () => {
    const directorRaw = JSON.parse(readFileSync(new URL('./fixtures/broadcast-director-eval.json', import.meta.url), 'utf8'));
    const directorFixture = parseDirectorFixture(directorRaw);
    assert.equal('error' in directorFixture, false);
    if ('error' in directorFixture) return;
    const director = evaluateDirector(directorFixture);
    assert.equal(director.ticks, 4);
    assert.equal(director.matches, 4);
    assert.equal(director.score, 100);
    assert.equal(director.productionUnchanged, true);
    assert.equal(director.camerasUnchanged, true);
    assert.equal(director.proposals.every((p) => p.applied === false), true);
    const broken = structuredClone(directorFixture);
    broken.ticks[0].expect.shot = 'blimp';
    const missed = evaluateDirector(broken);
    assert.ok(missed.score < 100);
    assert.ok(missed.proposals[0].text.includes('Not applied'));
    const announcerRaw = JSON.parse(readFileSync(new URL('./fixtures/announcer-eval.json', import.meta.url), 'utf8'));
    const announcerFixture = parseAnnouncerFixture(announcerRaw);
    assert.equal('error' in announcerFixture, false);
    if ('error' in announcerFixture) return;
    const announcer = evaluateAnnouncer(announcerFixture);
    assert.equal(announcer.productionUnchanged, true);
    assert.equal(announcer.instructionsUnchanged, true);
    assert.equal(announcer.metrics.lines, 4);
    assert.ok(announcer.metrics.scores.factualAccuracy < 100);
    assert.ok(announcer.metrics.scores.timeliness < 100);
    assert.equal(parseDirectorFixture({ id: 'x', lengthMeters: 4000 }).error.includes('ticks'), true);
  });
});

describe('pilot coaching', () => {
  test('authorized owner emails only; Driver Development needs memory consent; payload strips user data', () => {
    assert.equal(isPilotKind('driverDevelopment'), true);
    assert.equal(isPilotKind('setupEngineer'), true);
    assert.equal(isPilotKind('circuitSupervisor'), false);
    assert.equal(isPilotEmail('darinlutz@yahoo.com'), true);
    assert.equal(isPilotEmail(PILOT_EMAILS[1]), true);
    assert.equal(isPilotEmail('someone-else@example.com'), false);
    const driverOk = pilotGate({
      requesterIsAdmin: true,
      requesterEmail: 'darinlutz@yahoo.com',
      subjectEmail: 'DARINLUTZ@yahoo.com',
      subjectEmailVerified: true,
      memoryConsent: true,
      kind: 'driverDevelopment',
    });
    assert.equal(driverOk.ok, true);
    const noConsent = pilotGate({
      requesterIsAdmin: true,
      requesterEmail: 'darinlutz@yahoo.com',
      subjectEmail: 'darinlutz@yahoo.com',
      subjectEmailVerified: true,
      memoryConsent: false,
      kind: 'driverDevelopment',
    });
    assert.equal(noConsent.ok, false);
    if (!noConsent.ok) assert.equal(noConsent.reason, 'memoryConsent');
    const setupNoConsent = pilotGate({
      requesterIsAdmin: true,
      requesterEmail: 'darinlutz@yahoo.com',
      subjectEmail: 'darinlutz@yahoo.com',
      subjectEmailVerified: true,
      memoryConsent: false,
      kind: 'setupEngineer',
    });
    assert.equal(setupNoConsent.ok, true);
    const otherUser = pilotGate({
      requesterIsAdmin: true,
      requesterEmail: 'darinlutz@yahoo.com',
      subjectEmail: 'someone-else@example.com',
      subjectEmailVerified: true,
      memoryConsent: true,
      kind: 'driverDevelopment',
    });
    assert.equal(otherUser.ok, false);
    if (!otherUser.ok) assert.equal(otherUser.reason, 'notPilot');
    const cross = pilotGate({
      requesterIsAdmin: true,
      requesterEmail: 'darinlutz@yahoo.com',
      subjectEmail: 'darinlutz648@gmail.com',
      subjectEmailVerified: true,
      memoryConsent: true,
      kind: 'driverDevelopment',
    });
    assert.equal(cross.ok, false);
    if (!cross.ok) assert.equal(cross.reason, 'crossUser');
    const payload = sanitizeCoachPayload('driverDevelopment');
    assert.equal(payload.pipeline, 'driver');
    assert.equal(payload.synthetic, true);
    assert.equal(payload.wroteSimulator, false);
    assert.equal(payload.wroteUserMemory, false);
    assert.equal('email' in payload, false);
  });

  test('synthetic driver and setup fixtures do not write the simulator or invent track positions', () => {
    const driverRaw = JSON.parse(readFileSync(new URL('./fixtures/driver-dev-eval.json', import.meta.url), 'utf8'));
    const driverFixture = parseDriverFixture(driverRaw);
    assert.equal('error' in driverFixture, false);
    if ('error' in driverFixture) return;
    const driver = evaluateDriverDev(driverFixture);
    assert.equal(driver.hypotheses.length, 2);
    assert.equal(driver.wroteSimulator, false);
    assert.equal(driver.wroteUserMemory, false);
    assert.equal(driver.crossUserMemory, false);
    assert.equal(driver.hypotheses.every((h) => h.relativeTo.includes('fastest run')), true);
    const badDriver = parseDriverFixture({
      id: 'bad',
      synthetic: true,
      subjectAlias: 'Pilot A',
      areas: [{ name: 'T1', relativeTo: '1500 ft from start/finish', lossFt: 10, pattern: 'late_brake', provenance: 'measured' }],
    });
    assert.equal('error' in badDriver, true);
    const setupRaw = JSON.parse(readFileSync(new URL('./fixtures/setup-engineer-eval.json', import.meta.url), 'utf8'));
    const setupFixture = parseSetupFixture(setupRaw);
    assert.equal('error' in setupFixture, false);
    if ('error' in setupFixture) return;
    const setup = evaluateSetupEngineer(setupFixture);
    assert.equal(setup.kept.length, 1);
    assert.equal(setup.kept[0].path, 'Chassis.FrontARB');
    assert.equal(setup.rejected.some((r) => r.why === 'reading'), true);
    assert.equal(setup.rejected.some((r) => r.why === 'unknownParameter'), true);
    assert.equal(setup.wroteSimulator, false);
    assert.equal(setup.appliedToGarage, false);
    assert.equal(setup.wroteUserMemory, false);
  });
});

describe('strategy and model evaluations', () => {
  test('held-out strategy numbers match without fabricating pit loss or writing live strategy', () => {
    const raw = JSON.parse(readFileSync(new URL('./fixtures/race-strategy-eval.json', import.meta.url), 'utf8'));
    const fixture = parseStrategyFixture(raw);
    assert.equal('error' in fixture, false);
    if ('error' in fixture) return;
    const scored = evaluateStrategy(fixture);
    assert.equal(scored.score, 100);
    assert.equal(scored.fabricated, false);
    assert.equal(scored.productionUnchanged, true);
    assert.equal(scored.pitLoss?.from, 'own');
    assert.equal(scored.exit?.classPositionAfter, 3);
    const empty = structuredClone(fixture);
    empty.input.cars = empty.input.cars.map((c) => ({ ...c, pitLosses: [] }));
    empty.expect.pitLoss = null;
    empty.expect.exit = null;
    const noLoss = evaluateStrategy(empty);
    assert.equal(noLoss.pitLoss, null);
    assert.equal(noLoss.score, 100);
    assert.equal(parseStrategyFixture({ id: 'x', input: {} }).error.includes('synthetic'), true);
  });

  test('held-out model scores never promote and a banned phrase zeros the case', () => {
    const raw = JSON.parse(readFileSync(new URL('./fixtures/model-eval.json', import.meta.url), 'utf8'));
    const fixture = parseModelFixture(raw);
    assert.equal('error' in fixture, false);
    if ('error' in fixture) return;
    const scored = evaluateModels(fixture);
    assert.equal(scored.promoted, false);
    assert.equal(scored.routingUnchanged, true);
    assert.equal(scored.cases, 3);
    assert.equal(scored.details.find((d) => d.id === 'no-invented-place')?.score, 0);
    assert.ok(scored.details.find((d) => d.id === 'brake-later')?.score === 100);
    assert.ok(scored.score < 100);
    assert.equal(parseModelFixture({ id: 'x', cases: [] }).error.includes('synthetic'), true);
  });

  test('held-out performance samples never invent FPS', () => {
    const raw = JSON.parse(readFileSync(new URL('./fixtures/performance-eval.json', import.meta.url), 'utf8'));
    const fixture = parsePerformanceFixture(raw);
    assert.equal('error' in fixture, false);
    if ('error' in fixture) return;
    const scored = evaluatePerformance(fixture);
    assert.equal(scored.invented, false);
    assert.equal(scored.missingFps, 1);
    assert.equal(scored.measuredFps, 49.6);
    assert.equal(scored.productionUnchanged, true);
    assert.equal(parsePerformanceFixture({ id: 'x', samples: [{ view: 'driver', fps: 60, source: 'guess' }] }).error.includes('synthetic'), true);
  });
});

describe('schedules and memory notes', () => {
  test('five-field UTC cron; circuit and pilot agents cannot be scheduled', () => {
    const now = new Date(Date.UTC(2026, 11, 19, 7, 0, 12));
    assert.equal('error' in parseCron('0 7 * * *'), false);
    assert.equal(cronMatches('0 7 * * *', now), true);
    assert.equal(cronMatches('0 8 * * *', now), false);
    assert.equal(cronMatches('*/15 * * * *', new Date(Date.UTC(2026, 11, 19, 7, 15))), true);
    assert.equal('error' in parseCron('0 7 * *'), true);
    assert.equal(isScheduleAgentId('resource-probe'), true);
    assert.equal(isScheduleAgentId('circuit-supervisor'), false);
    assert.equal(isScheduleAgentId('driver-development'), false);
    assert.equal(
      scheduleDue({ agentId: 'resource-probe', cron: '0 7 * * *', enabled: true, lastEnqueuedAt: null, now }),
      true
    );
    assert.equal(
      scheduleDue({ agentId: 'resource-probe', cron: '0 7 * * *', enabled: false, lastEnqueuedAt: null, now }),
      false
    );
    assert.equal(
      scheduleDue({
        agentId: 'resource-probe',
        cron: '0 7 * * *',
        enabled: true,
        lastEnqueuedAt: new Date(Date.UTC(2026, 11, 19, 7, 0, 1)),
        now,
      }),
      false
    );
    assert.equal(
      scheduleDue({ agentId: 'circuit-supervisor', cron: '0 7 * * *', enabled: true, lastEnqueuedAt: null, now }),
      false
    );
  });

  test('shared notes refuse personal content and never write user memory', () => {
    assert.equal(memoryMayWriteUser({ writeUser: true }), false);
    const ok = parseMemoryProposal(
      { scope: 'circuit', key: 'road-atlanta-geometry', body: 'Geometry gate passed for the Road Atlanta draft.', confidence: 0.8 },
      'job:abc'
    );
    assert.equal('error' in ok, false);
    const personal = parseMemoryProposal(
      { scope: 'shared', key: 'driver-tip', body: 'Write to users/u12 about the driver', confidence: 1 },
      'job:abc'
    );
    assert.equal('error' in personal, true);
    const email = parseMemoryProposal({ scope: 'shared', key: 'note', body: 'Ping someone@example.com', confidence: 1 }, 'job:abc');
    assert.equal('error' in email, true);
    const fromFindings = sharedNoteFromFindings(
      { sharedNote: { scope: 'shared', key: 'kind:resourceProbe', body: 'Probe complete.', confidence: 0.5 } },
      'job-id',
      null
    );
    assert.equal(fromFindings?.key, 'kind:resourceProbe');
  });
});


describe('Circuit Factory Studio improvements', () => {
  test('bounded plans, cumulative changes and geometry checks on the baked Road Atlanta landscape', async () => {
    const { improveLandscape } = await import('../src/lib/agentPlatform/landscapeBuild.ts');
    const { parseLandscapePlan, fallbackPlan } = await import('../src/lib/agentPlatform/landscapePlan.ts');
    const { ROAD_ATLANTA: base } = await import('../src/lib/virtualCircuit/circuits/roadAtlanta.ts');
    const { decodeLandscape } = await import('../src/lib/virtualCircuit/landscape.ts');
    const { buildCircuit } = await import('../src/lib/virtualCircuit/generate.ts');
    const { checkStudioBuild, studioConfig } = await import('../src/lib/virtualCircuit/studio.ts');
    const outline = JSON.parse(readFileSync(new URL('./fixtures/road-atlanta-outline.json', import.meta.url), 'utf8'));
    outline.landscape = decodeLandscape(base.id, Uint8Array.from(readFileSync(new URL('../public/assets/circuits/road-atlanta/v2/ground.bin', import.meta.url))).buffer);
    assert.ok(outline.landscape);
    assert.equal(parseLandscapePlan({ ...fallbackPlan, detailIncrease: 200 }), null);
    assert.deepEqual(parseLandscapePlan({ ...fallbackPlan, width: 900 }), fallbackPlan);
    const improve = (current, goal) => improveLandscape(current, outline, goal, fallbackPlan);
    const trees = improve(base, 'vegetation');
    assert.deepEqual(trees.config.terrain, base.terrain);
    assert.ok(trees.report.after.trees > trees.report.before.trees);
    const terrain = improve(trees.config, 'terrain');
    assert.ok(terrain.report.changedTerrainVertices > 1000);
    assert.ok(terrain.report.after.terrainTriangles > terrain.report.before.terrainTriangles);
    const a = buildCircuit(trees.config, outline, 'high');
    const b = buildCircuit(terrain.config, outline, 'high');
    assert.deepEqual(a.meshes.road.positions, b.meshes.road.positions);
    assert.deepEqual(a.trees.map(t => t.position.slice(0, 2)), b.trees.map(t => t.position.slice(0, 2)));
    let current = terrain.config;
    for (const goal of ['buildings', 'trackside', 'cameras', 'surface', 'pit']) {
      const result = improve(current, goal);
      assert.ok(result.report.changes.length);
      current = studioConfig(base, result.config);
      assert.ok(current);
    }
    assert.ok(current.pitBoxes && current.rubberDetail && current.cameras.length);
    assert.ok(current.objects.length > base.objects.length);
    assert.equal(checkStudioBuild(current, outline), null);
    assert.throws(() => improve(current, 'surface'), /No further/);
    assert.throws(() => improve({ ...base, terrain: { ...base.terrain, detail: 3 } }, 'terrain'), /limit/);
    const combined = improve(base, 'complete');
    assert.ok(combined.config.pitBoxes && combined.config.rubberDetail);
    assert.ok(combined.report.after.trees > combined.report.before.trees);
    assert.ok(combined.report.changedTerrainVertices > 0);
    const lean = improve(combined.config, 'performance');
    assert.ok(lean.report.after.triangles < lean.report.before.triangles);
  });
});

// Circuit Factory's automatic loop reviewer (src/lib/agentPlatform/loopReviewRules.ts)
describe('circuit loop reviewer rules', async () => {
  const { reviewFacts, ruleVerdict, fallbackVerdict, reviewPrompt, isConflict } = await import('../src/lib/agentPlatform/loopReviewRules.ts');
  const job = (result) => ({ circuit: 'road-atlanta', payload: { objective: 'vegetation', loopId: 'x', autoReview: true }, result });
  const landscape = { note: 'Density 40 → 70', report: { changes: ['Density 40 → 70 trees/ha'], before: { trees: 100, triangles: 1000 }, after: { trees: 180, triangles: 1400 }, maxHeightChangeMeters: 0 } };

  test('a sound landscape step goes to the model', () => {
    assert.equal(ruleVerdict(reviewFacts(job(landscape))), null);
    assert.match(reviewPrompt(reviewFacts(job(landscape))), /Density 40 → 70 trees\/ha/);
  });
  test('geometry blockers are rejected without the model', () => {
    const v = ruleVerdict(reviewFacts(job({ findings: { geometry: { blockers: ['Triangle budget exceeded'], warnings: [] } } })));
    assert.equal(v?.decision, 'reject');
  });
  test('a low-confidence curb guess is rejected', () => {
    const v = ruleVerdict(reviewFacts(job({ colors: ['#ff0000', '#ffffff'], before: ['#0000ff', '#ffff00'], confidence: 'low', notes: 'no curbs visible' })));
    assert.equal(v?.decision, 'reject');
    assert.equal(ruleVerdict(reviewFacts(job({ colors: ['#ff0000', '#ffffff'], before: ['#0000ff', '#ffff00'], confidence: 'high' }))), null);
  });
  test('a draft that changes nothing is rejected', () => {
    const v = ruleVerdict(reviewFacts(job({ report: { changes: [], before: { trees: 5 }, after: { trees: 5 }, maxHeightChangeMeters: 0 } })));
    assert.equal(v?.decision, 'reject');
  });
  test('without the model: approve clean steps, reject ones with QA warnings', () => {
    assert.equal(fallbackVerdict(reviewFacts(job(landscape))).decision, 'approve');
    assert.equal(fallbackVerdict(reviewFacts(job({ findings: { geometry: { blockers: [], warnings: ['view2 is black'] } } }))).decision, 'reject');
  });
  test('stale-draft errors are recognized as conflicts', () => {
    assert.ok(isConflict('Landscape settings changed. Reject this proposal and run it again.'));
    assert.ok(isConflict('Track Studio changed during approval. Retry approval.'));
    assert.ok(isConflict('Curb colors changed since this draft. Reject it and run Set Curb Colors again.'));
    assert.ok(!isConflict('notFound'));
  });
});

// A model Ollama keeps loaded is not production inference: counting it held each Circuit Factory step for minutes
describe('production inference busy', async () => {
  const { productionInferenceBusy } = await import('../src/lib/agentPlatform/rules.ts');
  const now = 1_000_000;
  test('busy only while the site has local requests running', () => {
    assert.equal(productionInferenceBusy(0, { activeRequests: 0 }, now - 5000, now), false);
    assert.equal(productionInferenceBusy(1, null, null, now), true);
    assert.equal(productionInferenceBusy(0, { activeRequests: 2 }, now - 5000, now), true);
  });
  test('a stale heartbeat or none counts as idle', () => {
    assert.equal(productionInferenceBusy(0, { activeRequests: 2 }, now - 60_000, now), false);
    assert.equal(productionInferenceBusy(0, null, null, now), false);
  });
});

describe('rallycross surface review', async () => {
  const { reviewFacts, ruleVerdict, reviewPrompt } = await import('../src/lib/agentPlatform/loopReviewRules.ts');
  const job = (result) => ({ circuit: 'iowa-rallycross', payload: { objective: 'surface', rallycross: true, loopId: 'x', autoReview: true }, result });
  const readings = Array.from({ length: 20 }, (_, i) => ({ pct: i / 20, surface: i < 8 ? 'dirt' : 'paved' }));
  test('sound dirt sections go to the model, with the sections in the prompt', () => {
    const facts = reviewFacts(job({ sections: [{ from: 0.975, to: 0.375, provenance: 'provisional' }], counts: { dirt: 8, paved: 12 }, readings, confidence: 'high' }));
    assert.equal(ruleVerdict(facts), null);
    assert.match(reviewPrompt(facts), /97\.5–37\.5%/);
    assert.match(reviewPrompt(facts), /8 dirt, 12 paved, 0 unsure of 20/);
  });
  test('unsure readings are rejected without the model', () => {
    const v = ruleVerdict(reviewFacts(job({ sections: [{ from: 0.1, to: 0.3 }], counts: { dirt: 3, paved: 5 }, readings, confidence: 'low' })));
    assert.equal(v?.decision, 'reject');
  });
});
