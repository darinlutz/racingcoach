import { DEFAULT_LIMITS, type EdgeDef, type EdgeKind, type GraphDefinition, type NodeDef } from './types.ts';

// Agent Studio's workflow templates (docs/agent-studio.md, Workflow templates). Seeded as workflows the first time
// the tables are made (store.ts), each published as version 1 when every handler it uses is bound, else left a draft.
// No imports but types.

export type WorkflowTemplate = { key: string; name: string; description: string; trigger: string; graph: GraphDefinition };

type N = Omit<NodeDef, 'position'> & { at: [number, number] };
const node = (n: N): NodeDef => {
  const { at, ...rest } = n;
  return { ...rest, position: { x: at[0] * 240, y: at[1] * 120 } };
};
const edges = (list: [string, string, EdgeKind][]): EdgeDef[] => list.map(([source, target, on], i) => ({ id: `e${i + 1}`, source, target, on }));

const POST_RACE: GraphDefinition = {
  schemaVersion: 1,
  input: { clientLapIds: 'string[]', language: 'string' },
  priority: 3,
  limits: { ...DEFAULT_LIMITS, maxCostUsd: 0.5, maxDurationMs: 10 * 60_000 },
  nodes: [
    node({ id: 'start', kind: 'trigger', label: 'Session completed', at: [0, 2] }),
    node({ id: 'find', kind: 'tool', label: 'Find session', handler: 'session.findLatest', inputs: { clientLapIds: 'input.clientLapIds' }, output: 'session', at: [1, 2] }),
    node({ id: 'validate', kind: 'evaluator', label: 'Validate telemetry', handler: 'telemetry.validate', inputs: { session: 'session' }, output: 'validation', at: [2, 2] }),
    node({ id: 'fanout', kind: 'parallel', label: 'Dispatch specialists', at: [3, 2] }),
    node({ id: 'measure', kind: 'tool', label: 'Measure focus areas', handler: 'telemetry.measure', inputs: { session: 'session' }, output: 'measured', timeoutMs: 120_000, at: [4, 0] }),
    node({ id: 'analyst', kind: 'agent', label: 'Telemetry Analyst', handler: 'telemetry.findings', inputs: { measured: 'measured' }, output: 'findings', at: [5, 0] }),
    node({ id: 'circuit', kind: 'agent', label: 'Circuit Specialist', handler: 'circuit.context', inputs: { session: 'session' }, output: 'circuit', at: [4, 1] }),
    node({ id: 'dynamics', kind: 'agent', label: 'Vehicle Dynamics', handler: 'vehicle.rotation', inputs: { session: 'session' }, output: 'rotation', timeoutMs: 120_000, at: [4, 2] }),
    node({ id: 'history', kind: 'tool', label: 'Driver history', handler: 'driver.history', inputs: { session: 'session' }, output: 'history', at: [4, 3] }),
    node({ id: 'rating', kind: 'tool', label: 'Driver Rating', handler: 'driverRating.read', output: 'rating', at: [4, 4] }),
    node({ id: 'join', kind: 'merge', label: 'Combine findings', at: [6, 2] }),
    node({
      id: 'coach', kind: 'agent', label: 'Driver Coach', handler: 'coach.synthesize', output: 'recommendations', maxRetries: 1,
      inputs: { findings: 'findings', circuit: 'circuit', rotation: 'rotation', history: 'history', feedback: 'qa.feedback', language: 'input.language' },
      at: [7, 2],
    }),
    node({ id: 'qa', kind: 'evaluator', label: 'Quality Assurance', handler: 'qa.coaching', inputs: { recommendations: 'recommendations', findings: 'findings', language: 'input.language' }, output: 'qa', config: { maxIterations: 3 }, at: [8, 2] }),
    node({ id: 'result', kind: 'output', label: 'Debrief', config: { paths: ['recommendations', 'findings.summary', 'rating', 'qa'] }, at: [9, 2] }),
    node({ id: 'publish', kind: 'tool', label: 'Publish debrief', handler: 'result.publish', inputs: { result: 'recommendations' }, output: 'published', at: [10, 2] }),
    node({ id: 'done', kind: 'success', label: 'Published', at: [11, 2] }),
    node({ id: 'notEnough', kind: 'failure', label: 'Not enough telemetry', at: [3, 4] }),
    node({ id: 'unvalidated', kind: 'failure', label: 'Could not be validated', at: [9, 4] }),
  ],
  edges: edges([
    ['start', 'find', 'next'], ['find', 'validate', 'next'], ['validate', 'fanout', 'pass'], ['validate', 'notEnough', 'fail'],
    ['fanout', 'measure', 'next'], ['fanout', 'circuit', 'next'], ['fanout', 'dynamics', 'next'], ['fanout', 'history', 'next'], ['fanout', 'rating', 'next'],
    ['measure', 'analyst', 'next'], ['analyst', 'join', 'next'], ['circuit', 'join', 'next'], ['circuit', 'join', 'failure'],
    ['dynamics', 'join', 'next'], ['dynamics', 'join', 'failure'], ['history', 'join', 'next'], ['history', 'join', 'failure'],
    ['rating', 'join', 'next'], ['rating', 'join', 'failure'],
    ['join', 'coach', 'next'], ['coach', 'qa', 'next'], ['qa', 'result', 'pass'], ['qa', 'coach', 'fail'], ['qa', 'unvalidated', 'exhausted'],
    ['result', 'publish', 'next'], ['publish', 'done', 'next'],
  ]),
};

const SETUP: GraphDefinition = {
  schemaVersion: 1,
  input: { symptom: 'string', clientLapIds: 'string[]', language: 'string' },
  priority: 2,
  limits: { ...DEFAULT_LIMITS, maxCostUsd: 0.3, maxDurationMs: 5 * 60_000 },
  nodes: [
    node({ id: 'start', kind: 'trigger', label: 'Handling problem reported', at: [0, 1] }),
    node({ id: 'find', kind: 'tool', label: 'Find session', handler: 'session.findLatest', inputs: { clientLapIds: 'input.clientLapIds' }, output: 'session', at: [1, 1] }),
    node({ id: 'fanout', kind: 'parallel', label: 'Gather evidence', at: [2, 1] }),
    node({ id: 'setup', kind: 'tool', label: 'Setup context', handler: 'setup.context', inputs: { session: 'session' }, output: 'setup', at: [3, 0] }),
    node({ id: 'dynamics', kind: 'agent', label: 'Vehicle Dynamics', handler: 'vehicle.rotation', inputs: { session: 'session' }, output: 'rotation', timeoutMs: 120_000, at: [3, 2] }),
    node({ id: 'join', kind: 'merge', label: 'Evidence ready', at: [4, 1] }),
    node({
      id: 'engineer', kind: 'agent', label: 'Setup Engineer', handler: 'setup.recommend', output: 'recommendation',
      inputs: { symptom: 'input.symptom', setup: 'setup', rotation: 'rotation', feedback: 'qa.feedback', language: 'input.language' }, at: [5, 1],
    }),
    node({ id: 'qa', kind: 'evaluator', label: 'Validate ranges', handler: 'qa.setup', inputs: { recommendation: 'recommendation', setup: 'setup' }, output: 'qa', config: { maxIterations: 3 }, at: [6, 1] }),
    node({ id: 'approve', kind: 'approval', label: 'Approve recommendation', config: { prompt: 'Publish this setup recommendation to the driver?' }, at: [7, 1] }),
    node({ id: 'publish', kind: 'tool', label: 'Publish', handler: 'result.publish', inputs: { result: 'recommendation' }, output: 'published', at: [8, 1] }),
    node({ id: 'done', kind: 'success', label: 'Recommended', at: [9, 1] }),
    node({ id: 'rejected', kind: 'failure', label: 'Rejected', at: [8, 3] }),
    node({ id: 'unvalidated', kind: 'failure', label: 'Could not be validated', at: [7, 3] }),
  ],
  edges: edges([
    ['start', 'find', 'next'], ['find', 'fanout', 'next'], ['fanout', 'setup', 'next'], ['fanout', 'dynamics', 'next'],
    ['setup', 'join', 'next'], ['dynamics', 'join', 'next'], ['dynamics', 'join', 'failure'], ['join', 'engineer', 'next'],
    ['engineer', 'qa', 'next'], ['qa', 'approve', 'pass'], ['qa', 'engineer', 'fail'], ['qa', 'unvalidated', 'exhausted'],
    ['approve', 'publish', 'approved'], ['approve', 'rejected', 'rejected'], ['publish', 'done', 'next'],
  ]),
};

const LIVE: GraphDefinition = {
  schemaVersion: 1,
  input: { question: 'string', clientLapIds: 'string[]' },
  priority: 1,
  limits: { ...DEFAULT_LIMITS, maxCostUsd: 0.1, maxDurationMs: 60_000, maxNodeRuns: 10 },
  nodes: [
    node({ id: 'start', kind: 'trigger', label: 'Driver question', at: [0, 1] }),
    node({ id: 'classify', kind: 'calculation', label: 'Classify urgency', handler: 'live.classify', inputs: { question: 'input.question' }, output: 'classification', at: [1, 1] }),
    node({ id: 'engineer', kind: 'agent', label: 'Race Engineer', handler: 'engineer.answer', inputs: { question: 'input.question', clientLapIds: 'input.clientLapIds' }, output: 'reply', timeoutMs: 30_000, at: [2, 1] }),
    node({ id: 'policy', kind: 'evaluator', label: 'Communication policy', handler: 'comms.policy', inputs: { reply: 'reply', classification: 'classification' }, output: 'comms', at: [3, 1] }),
    node({ id: 'result', kind: 'output', label: 'Radio reply', config: { paths: ['reply', 'classification', 'comms'] }, at: [4, 0] }),
    node({ id: 'done', kind: 'success', label: 'Said', at: [5, 0] }),
    node({ id: 'held', kind: 'success', label: 'Held back', at: [4, 2] }),
    node({ id: 'failed', kind: 'failure', label: 'No answer', at: [3, 3] }),
  ],
  edges: edges([
    ['start', 'classify', 'next'], ['classify', 'engineer', 'next'], ['engineer', 'policy', 'next'], ['engineer', 'failed', 'failure'],
    ['policy', 'result', 'pass'], ['policy', 'held', 'fail'], ['result', 'done', 'next'],
  ]),
};

const ASSET: GraphDefinition = {
  schemaVersion: 1,
  input: { carKey: 'string' },
  priority: 4,
  limits: { ...DEFAULT_LIMITS, maxCostUsd: 0.01, maxDurationMs: 60 * 60_000, maxNodeRuns: 200 },
  nodes: [
    node({ id: 'start', kind: 'trigger', label: 'Car selected', at: [0, 1] }),
    node({ id: 'approve', kind: 'approval', label: 'Approve Meshy credits', config: { prompt: 'Start a Meshy generation for this car? It uses Meshy credits.' }, at: [1, 1] }),
    node({ id: 'generate', kind: 'agent', label: 'Meshy generation', handler: 'asset.generate', inputs: { carKey: 'input.carKey' }, output: 'generation', at: [2, 1] }),
    node({ id: 'await', kind: 'tool', label: 'Blender preparation', handler: 'asset.await', inputs: { carKey: 'input.carKey' }, output: 'prepared', timeoutMs: 30_000, at: [3, 1] }),
    node({ id: 'result', kind: 'output', label: 'Prepared model', config: { paths: ['prepared'] }, at: [4, 1] }),
    node({ id: 'done', kind: 'success', label: 'Ready for review in 3D Car Models', at: [5, 1] }),
    node({ id: 'rejected', kind: 'failure', label: 'Not approved', at: [2, 3] }),
    node({ id: 'failed', kind: 'failure', label: 'Generation failed', at: [4, 3] }),
  ],
  edges: edges([
    ['start', 'approve', 'next'], ['approve', 'generate', 'approved'], ['approve', 'rejected', 'rejected'], ['generate', 'await', 'next'],
    ['generate', 'failed', 'failure'], ['await', 'result', 'next'], ['await', 'failed', 'failure'], ['result', 'done', 'next'],
  ]),
};

const VISUAL: GraphDefinition = {
  schemaVersion: 1,
  input: { clientLapIds: 'string[]' },
  priority: 3,
  limits: { ...DEFAULT_LIMITS },
  nodes: [
    node({ id: 'start', kind: 'trigger', label: 'Weakness identified', at: [0, 1] }),
    node({ id: 'find', kind: 'tool', label: 'Find session', handler: 'session.findLatest', inputs: { clientLapIds: 'input.clientLapIds' }, output: 'session', at: [1, 1] }),
    node({ id: 'measure', kind: 'tool', label: 'Measure focus areas', handler: 'telemetry.measure', inputs: { session: 'session' }, output: 'measured', at: [2, 1] }),
    node({ id: 'analyst', kind: 'agent', label: 'Telemetry Analyst', handler: 'telemetry.findings', inputs: { measured: 'measured' }, output: 'findings', at: [3, 1] }),
    node({ id: 'lesson', kind: 'agent', label: 'Visual lesson', handler: 'visual.lesson', inputs: { findings: 'findings' }, output: 'lesson', at: [4, 1] }),
    node({ id: 'done', kind: 'success', label: 'Lesson ready', at: [5, 1] }),
  ],
  edges: edges([['start', 'find', 'next'], ['find', 'measure', 'next'], ['measure', 'analyst', 'next'], ['analyst', 'lesson', 'next'], ['lesson', 'done', 'next']]),
};

export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  { key: 'post-race-analysis', name: 'Post-Race Driver Analysis', trigger: 'Completed session', description: 'Validate telemetry, dispatch the Telemetry Analyst, Circuit Specialist, Vehicle Dynamics, driver history and Driver Rating in parallel, have the Driver Coach synthesize, check it with Quality Assurance (up to 3 passes) and publish.', graph: POST_RACE },
  { key: 'setup-engineering', name: 'Setup Engineering', trigger: 'Driver reports a handling problem', description: 'Setup context and measured rotation, the Setup Engineer’s recommendation, range validation with refinement, and an Admin’s approval before publishing.', graph: SETUP },
  { key: 'live-race-engineering', name: 'Live Race Engineering', trigger: 'Driver question', description: 'Urgency by rules, the unified Race Engineer, and the communication policy (fresh, not repeated, short). The live radio keeps its own low-latency path; this runs the same engineer through the orchestrator for testing and asynchronous questions.', graph: LIVE },
  { key: '3d-asset-production', name: '3D Asset Production', trigger: 'Administrator selects a car', description: 'Approval of the Meshy credits, the Vehicle Generation pilot’s Meshy job, then the Mac’s Blender preparation, watched without holding a worker. Approval and activation stay in 3D Car Models.', graph: ASSET },
  { key: 'visual-coaching', name: 'Visual Coaching', trigger: 'Significant weakness identified', description: 'Draft: the lesson node isn’t bound to Visual Coaching’s generator yet, so this can be drawn and validated but not published.', graph: VISUAL },
];
