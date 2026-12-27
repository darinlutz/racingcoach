// Agent Studio's pure modules (docs/agent-studio.md): graph validation, the scheduler (dependencies, parallel
// branches, merges, conditions, bounded loops, approvals, budgets, resume and retry), templates, agent configs,
// findings, quality checks and the queue rules. Then, with AGENT_STUDIO_TEST_DATABASE_URL set to a local Postgres,
// scripts/agent-studio-db.test.mjs runs the store, idempotency and the engine against it.
// Run: node --test scripts/agent-studio.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyResult, initRun, markRunning, overBudget, publishIssues, readyNodes, resumeRun, retryNode, runOutcome, validateGraph } from '../src/lib/agentStudio/graph.ts';
import { WORKFLOW_TEMPLATES } from '../src/lib/agentStudio/templates.ts';
import { HANDLER_SPECS } from '../src/lib/agentStudio/handlerSpecs.ts';
import { CATALOG } from '../src/lib/agentStudio/catalog.ts';
import { defaultAgentConfig, parseAgentConfig } from '../src/lib/agentStudio/agentConfig.ts';
import { analyzeFindings } from '../src/lib/agentStudio/findings.ts';
import { checkCoaching, normalizeForRepeat } from '../src/lib/agentStudio/quality.ts';
import { classifyUrgency, commsVerdict } from '../src/lib/agentStudio/live.ts';
import { laneSlots, pickLane, retryDelayMs } from '../src/lib/agentStudio/queueRules.ts';
import { DEFAULT_LIMITS, laneOf } from '../src/lib/agentStudio/types.ts';

const template = (key) => structuredClone(WORKFLOW_TEMPLATES.find((t) => t.key === key).graph);

// Drives a graph to the end with scripted outcomes per node ({ nodeId: [outcome, ...] } taken in order)
function drive(graph, script = {}, input = {}) {
  const run = initRun(graph, input, 0);
  const order = [];
  for (let guard = 0; guard < 200; guard++) {
    const ready = readyNodes(graph, run);
    if (ready.length === 0) break;
    for (const id of ready) {
      const node = graph.nodes.find((n) => n.id === id);
      markRunning(run, id);
      order.push(id);
      const queue = script[id] ?? [];
      const scripted = queue.length ? queue.shift() : undefined;
      let outcome = scripted ?? 'success';
      if (!scripted && node.kind === 'evaluator') outcome = 'pass';
      if (!scripted && node.kind === 'approval') outcome = 'approved';
      if (!scripted && node.kind === 'condition') outcome = 'true';
      applyResult(graph, run, id, { outcome, output: node.output ? { from: id, pass: run.nodes[id].runs } : undefined, error: outcome === 'failure' ? 'boom' : undefined });
    }
  }
  return { run, order, status: runOutcome(graph, run) };
}

test('every template validates; only bound ones publish', () => {
  for (const t of WORKFLOW_TEMPLATES) {
    assert.deepEqual(validateGraph(t.graph), [], t.key);
  }
  const unbound = WORKFLOW_TEMPLATES.filter((t) => publishIssues(t.graph).length > 0).map((t) => t.key);
  assert.deepEqual(unbound, ['visual-coaching']);
});

test('every handler belongs to a registered agent', () => {
  for (const h of HANDLER_SPECS) assert.ok(CATALOG.some((a) => a.id === h.agentId), h.id);
  assert.equal(new Set(CATALOG.map((a) => a.id)).size, CATALOG.length);
});

test('post-race: dependencies, parallel specialists, merge, then the coach', () => {
  const graph = template('post-race-analysis');
  const { order, status, run } = drive(graph);
  assert.equal(status, 'completed');
  const at = (id) => order.indexOf(id);
  assert.ok(at('find') < at('validate') && at('validate') < at('measure'));
  assert.ok(at('measure') < at('analyst'));
  for (const id of ['analyst', 'circuit', 'dynamics', 'history', 'rating']) assert.ok(at(id) < at('join'), id);
  assert.ok(at('join') < at('coach') && at('coach') < at('qa') && at('qa') < at('publish'));
  assert.equal(run.terminal, 'success');
  assert.equal(order.filter((id) => id === 'join').length, 1);
});

test('the specialists started in the same step run concurrently', () => {
  const graph = template('post-race-analysis');
  const run = initRun(graph, {}, 0);
  for (const id of ['start', 'find', 'validate', 'fanout']) {
    assert.deepEqual(readyNodes(graph, run), [id]);
    markRunning(run, id);
    applyResult(graph, run, id, { outcome: id === 'validate' ? 'pass' : 'success', output: {} });
  }
  assert.deepEqual(readyNodes(graph, run).sort(), ['circuit', 'dynamics', 'history', 'measure', 'rating']);
});

test('a failed optional specialist still reaches the merge', () => {
  const { status, run } = drive(template('post-race-analysis'), { dynamics: ['failure'], rating: ['failure'] });
  assert.equal(status, 'completed');
  assert.equal(run.nodes.dynamics.status, 'failed');
  assert.equal(run.nodes.coach.status, 'completed');
});

test('validation failure goes to its failure terminal and skips the rest', () => {
  const { status, run } = drive(template('post-race-analysis'), { validate: ['fail'] });
  assert.equal(status, 'failed');
  assert.equal(run.nodes.notEnough.status, 'completed');
  assert.equal(run.nodes.coach.status, 'skipped');
  assert.equal(run.nodes.measure.status, 'skipped');
});

test('QA refinement loop runs again and stops at its limit', () => {
  const twice = drive(template('post-race-analysis'), { qa: ['fail', 'pass'] });
  assert.equal(twice.status, 'completed');
  assert.equal(twice.order.filter((id) => id === 'coach').length, 2);
  assert.equal(twice.run.state.recommendations.pass, 1);

  const never = drive(template('post-race-analysis'), { qa: ['fail', 'fail', 'fail', 'fail', 'fail'] });
  assert.equal(never.order.filter((id) => id === 'qa').length, 3);
  assert.equal(never.status, 'failed');
  assert.equal(never.run.nodes.unvalidated.status, 'completed');
  assert.match(never.run.notice, /not validated/);
});

test('approval pauses the run; rejection fails it', () => {
  const graph = template('setup-engineering');
  const run = initRun(graph, {}, 0);
  for (let i = 0; i < 20; i++) {
    const ready = readyNodes(graph, run);
    if (!ready.length) break;
    for (const id of ready) {
      const node = graph.nodes.find((n) => n.id === id);
      markRunning(run, id);
      if (node.kind === 'approval') {
        run.nodes[id].status = 'awaitingApproval';
        continue;
      }
      applyResult(graph, run, id, { outcome: node.kind === 'evaluator' ? 'pass' : 'success', output: {} });
    }
  }
  assert.equal(runOutcome(graph, run), 'awaitingApproval');
  applyResult(graph, run, 'approve', { outcome: 'rejected' });
  assert.deepEqual(readyNodes(graph, run), ['rejected']);
  markRunning(run, 'rejected');
  applyResult(graph, run, 'rejected', { outcome: 'success' });
  assert.equal(runOutcome(graph, run), 'failed');
  assert.equal(run.nodes.publish.status, 'skipped');
});

test('validation catches missing inputs, unbounded cycles, bad edges and two writers', () => {
  const g = template('post-race-analysis');
  g.nodes.find((n) => n.id === 'coach').inputs = {};
  assert.ok(validateGraph(g).some((i) => i.code === 'inputMissing'));

  const cyc = template('live-race-engineering');
  cyc.edges.push({ id: 'x', source: 'engineer', target: 'classify', on: 'next' });
  assert.ok(validateGraph(cyc).some((i) => i.code === 'cycle'));

  const bad = template('live-race-engineering');
  bad.edges.push({ id: 'y', source: 'classify', target: 'done', on: 'pass' });
  assert.ok(validateGraph(bad).some((i) => i.code === 'edgeKind'));

  const two = template('live-race-engineering');
  two.nodes.find((n) => n.id === 'policy').output = 'reply';
  assert.ok(validateGraph(two).some((i) => i.code === 'stateOwner'));

  const unreachable = template('live-race-engineering');
  unreachable.nodes.push({ id: 'lonely', kind: 'success', label: 'Lonely', position: { x: 0, y: 0 } });
  assert.ok(validateGraph(unreachable).some((i) => i.code === 'unreachable'));

  const loopy = template('post-race-analysis');
  loopy.nodes.find((n) => n.id === 'qa').config.maxIterations = 50;
  assert.ok(validateGraph(loopy).some((i) => i.code === 'loopLimit'));
});

test('an unhandled failure stops the run', () => {
  const { status, run } = drive(template('post-race-analysis'), { coach: ['failure'] });
  assert.equal(status, 'failed');
  assert.match(run.stopReason, /Driver Coach failed/);
});

test('resume restarts running nodes; retry reopens a failed one', () => {
  const graph = template('post-race-analysis');
  const { run } = drive(graph, { coach: ['failure'] });
  assert.equal(runOutcome(graph, run), 'failed');
  assert.ok(retryNode(graph, run, 'coach'));
  assert.deepEqual(readyNodes(graph, run), ['coach']);
  markRunning(run, 'coach');
  assert.deepEqual(resumeRun(run), ['coach']);
  assert.equal(run.nodes.coach.status, 'pending');
});

test('budgets', () => {
  const run = initRun(template('live-race-engineering'), {}, 0);
  assert.equal(overBudget(DEFAULT_LIMITS, run, 1000), null);
  run.usage.costUsd = 0.6;
  assert.match(overBudget(DEFAULT_LIMITS, run, 1000), /Cost/);
  run.usage.costUsd = 0;
  assert.match(overBudget(DEFAULT_LIMITS, run, DEFAULT_LIMITS.maxDurationMs + 1), /Time/);
});

test('agent configs are clamped and models must be offered', () => {
  const agent = CATALOG.find((a) => a.id === 'driver-coach');
  const config = parseAgentConfig({ primaryModel: 'gpt-evil', fallbackModels: ['gpt-6-luna', 'nope', 'gpt-6-luna'], timeoutMs: 1, maxRetries: 99, priority: 9, instructions: 'x'.repeat(9000) }, agent, ['gpt-6-luna']);
  assert.equal(config.primaryModel, null);
  assert.deepEqual(config.fallbackModels, ['gpt-6-luna']);
  assert.equal(config.timeoutMs, 1000);
  assert.equal(config.maxRetries, 5);
  assert.equal(config.priority, agent.defaultPriority);
  assert.equal(config.instructions.length, 4000);
  const det = parseAgentConfig({ primaryModel: 'gpt-6-luna' }, CATALOG.find((a) => a.id === 'telemetry-analyst'), ['gpt-6-luna']);
  assert.equal(det.primaryModel, null);
  assert.equal(defaultAgentConfig(CATALOG.find((a) => a.id === 'meshy-integration')).requiresApproval, true);
});

const measured = {
  track: 'Lime Rock', car: 'Mazda MX-5',
  laps: [{ id: 'Lap 2', lapSeconds: 61 }, { id: 'Lap 3', lapSeconds: 60.4 }, { id: 'Lap 4', lapSeconds: 60.9 }],
  session: {
    areas: [
      { name: 'T1', runs: [
        { lap: 'Lap 2', seconds: 8.4, brakeFeet: 900, maxBrakePct: 80, minSpeedMph: 52, exitSpeedMph: 70 },
        { lap: 'Lap 3', seconds: 8.0, brakeFeet: 930, maxBrakePct: 85, minSpeedMph: 55, exitSpeedMph: 73 },
        { lap: 'Lap 4', seconds: 8.3, brakeFeet: 905, maxBrakePct: 82, minSpeedMph: 53, exitSpeedMph: 71 },
      ] },
      { name: 'Big Bend', runs: [
        { lap: 'Lap 2', seconds: 6.02, brakeFeet: null, maxBrakePct: 0, minSpeedMph: 80, exitSpeedMph: 90 },
        { lap: 'Lap 3', seconds: 6.0, brakeFeet: null, maxBrakePct: 0, minSpeedMph: 80.5, exitSpeedMph: 90 },
        { lap: 'Lap 4', seconds: 6.01, brakeFeet: null, maxBrakePct: 0, minSpeedMph: 80.2, exitSpeedMph: 90 },
      ] },
    ],
  },
};

test('findings rank areas by time lost, with relative brakepoints only', () => {
  const f = analyzeFindings(measured);
  assert.equal(f.areas[0].area, 'T1');
  assert.ok(f.items[0].id.startsWith('F'));
  assert.equal(f.areas[0].timeLostSeconds, 0.23);
  const text = JSON.stringify(f);
  assert.doesNotMatch(text, /930|905|900 ft/);
  assert.match(text, /later than|earlier than/);
});

test('coaching QA: evidence, areas, places on track and repeats', () => {
  const findings = analyzeFindings(measured);
  const ok = { headline: 'Brake later into T1', recommendations: [{ area: 'T1', evidenceIds: [findings.items[0].id], problem: 'You brake 20 ft earlier than your fastest run.', fix: 'Brake 20 ft later.' }] };
  assert.equal(checkCoaching(ok, findings, { language: 'en' }).pass, true);
  const wrongArea = structuredClone(ok);
  wrongArea.recommendations[0].area = 'T9';
  assert.equal(checkCoaching(wrongArea, findings, { language: 'en' }).pass, false);
  const fake = structuredClone(ok);
  fake.recommendations[0].evidenceIds = ['F99'];
  assert.equal(checkCoaching(fake, findings, { language: 'en' }).pass, false);
  const place = structuredClone(ok);
  place.recommendations[0].fix = 'Brake at 1,200 ft from the start/finish line.';
  assert.equal(checkCoaching(place, findings, { language: 'en' }).pass, false);
  const same = checkCoaching(ok, findings, { language: 'en', previous: normalizeForRepeat(ok) });
  assert.equal(same.unchanged, true);
});

test('live classification and communication policy', () => {
  assert.equal(classifyUrgency('Box this lap?').priority, 1);
  assert.equal(classifyUrgency('Black flag for car 12').priority, 0);
  assert.equal(commsVerdict({ reply: 'Copy, box this lap.', engineer: 'answered' }, { priority: 1 }, []).pass, true);
  assert.equal(commsVerdict({ reply: null, engineer: 'silent' }, { priority: 1 }, []).pass, false);
  assert.equal(commsVerdict({ reply: 'Copy, box this lap.', engineer: 'answered' }, { priority: 2 }, ['Copy, box this lap.']).pass, false);
});

test('queue lanes keep live work ahead of background work', () => {
  assert.equal(laneOf(0), 'live');
  assert.equal(laneOf(2), 'interactive');
  assert.equal(laneOf(4), 'background');
  const slots = laneSlots({ live: 4, interactive: 2, background: 1 }, { live: 0, interactive: 2, background: 1 });
  assert.deepEqual(slots, ['live']);
  assert.equal(pickLane(['background', 'live']), 'live');
  assert.ok(retryDelayMs(3) > retryDelayMs(1));
  assert.ok(retryDelayMs(30) <= 10 * 60_000);
});

// ---- Route guards: every Agent Studio route is Admins only, and reads bodies with a cap ----
import { readdirSync as listDir, readFileSync as readSource, statSync as statPath } from 'node:fs';
import { join as joinPath } from 'node:path';

function routeFiles(dir) {
  return listDir(dir).flatMap((name) => {
    const path = joinPath(dir, name);
    return statPath(path).isDirectory() ? routeFiles(path) : name === 'route.ts' ? [path] : [];
  });
}

test('every Agent Studio route checks the Admin role before anything else and never reads an uncapped body', () => {
  const files = routeFiles('src/app/api/admin/agent-studio');
  assert.ok(files.length >= 8);
  for (const file of files) {
    const source = readSource(file, 'utf8');
    for (const method of source.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\([^)]*\)[^{]*\{\n([^\n]*)\n([^\n]*)/g)) {
      assert.match(method[2] + method[3], /studioAdmin\(\)/, `${file} ${method[1]} must check studioAdmin first`);
    }
    assert.doesNotMatch(source, /request\.(json|text|formData|arrayBuffer)\(\)/, `${file} reads an uncapped body`);
  }
});

test('the Admin page and the client components never import server-only Agent Studio modules', () => {
  const dir = 'src/components/agentStudio';
  for (const name of listDir(dir)) {
    const source = readSource(joinPath(dir, name), 'utf8');
    assert.doesNotMatch(source, /agentStudio\/(store|engine|queue|handlers|service|routeHelpers)['"]/, `${name} imports a server module`);
    assert.doesNotMatch(source, /from ['"]zod['"]/, `${name} imports zod`);
  }
});
