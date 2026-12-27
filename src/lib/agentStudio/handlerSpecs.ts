import type { NodeKind } from './types.ts';

// What each node handler needs and does, shared by the Graph Builder's palette, the validator and the server's
// implementations (handlers.ts, which must implement every spec with bound: true). No imports but types, so the
// browser and Node's tests use it.
//
// permissions are fixed here, in code: an Admin can't grant a handler more, and no agent can change its own. They say
// what the server implementation touches, so the registry can show it.
//
// No handler takes a user: every one works for the execution's subject driver only (ctx.subjectUserId, fixed when the
// execution starts), so no workflow input can point one at another driver's laps or memory.

export type HandlerPermission =
  | 'readOwnLaps'
  | 'readTrackData'
  | 'readCarData'
  | 'readDriverHistory'
  | 'readEngineeringKnowledge'
  | 'readLiveState'
  | 'callModel'
  | 'writeExecutionResult'
  | 'startMeshyGeneration'
  | 'readAssetPipeline';

export type HandlerSpec = {
  id: string;
  label: string;
  // The node kinds that may run it
  kinds: readonly NodeKind[];
  // The registered agent it belongs to (catalog.ts)
  agentId: string;
  description: string;
  inputs: readonly { name: string; required: boolean; description: string }[];
  // Outcomes besides success/failure it may report: an evaluator's pass/fail
  outcomes: readonly ('success' | 'failure' | 'pass' | 'fail')[];
  permissions: readonly HandlerPermission[];
  // Calls a model (counts tokens and cost; the Testing Lab's dry run stubs it)
  usesModel: boolean;
  // Has an effect outside the execution (a write, a paid job): run once per execution and node, never on replay,
  // and only after an approval node when the agent requires approval
  consequential: boolean;
  // Implemented on the server. An unbound handler can be drawn but never published
  bound: boolean;
};

const io = (name: string, required: boolean, description: string) => ({ name, required, description });

export const HANDLER_SPECS: readonly HandlerSpec[] = [
  {
    id: 'session.findLatest',
    label: 'Find completed session',
    kinds: ['tool'],
    agentId: 'session-locator',
    description: "The subject driver's newest session (same track, car and iRacing session; else 30 minutes apart), or the laps named in the input.",
    inputs: [io('clientLapIds', false, 'Laps to use instead of the newest session')],
    outcomes: ['success', 'failure'],
    permissions: ['readOwnLaps'],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'telemetry.validate',
    label: 'Validate telemetry',
    kinds: ['evaluator', 'calculation'],
    agentId: 'telemetry-validator',
    description: 'Passes when the session has at least 3 timed laps on one track and car; fails with the reason otherwise.',
    inputs: [io('session', true, 'The found session')],
    outcomes: ['pass', 'fail', 'success', 'failure'],
    permissions: [],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'telemetry.measure',
    label: 'Measure focus areas',
    kinds: ['tool'],
    agentId: 'telemetry-analyst',
    description: "Measures every lap in the track's focus areas, as Debrief Coach does (measureCollectorSession).",
    inputs: [io('session', true, 'The found session')],
    outcomes: ['success', 'failure'],
    permissions: ['readOwnLaps', 'readTrackData', 'readCarData'],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'telemetry.findings',
    label: 'Telemetry Analyst findings',
    kinds: ['agent', 'calculation'],
    agentId: 'telemetry-analyst',
    description: 'Deterministic findings per focus area: time lost to the best run, consistency, brakepoint, minimum and exit speed spread, each with an evidence ID.',
    inputs: [io('measured', true, 'The measured session')],
    outcomes: ['success', 'failure'],
    permissions: [],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'circuit.context',
    label: 'Circuit Specialist',
    kinds: ['agent', 'tool'],
    agentId: 'circuit-specialist',
    description: "Track Data's layout facts: focus areas, length, corners, Racecar Analysis notes. Never invents a track fact.",
    inputs: [io('session', true, 'The found session')],
    outcomes: ['success', 'failure'],
    permissions: ['readTrackData'],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'vehicle.rotation',
    label: 'Vehicle Dynamics (Rotation Model)',
    kinds: ['agent', 'tool'],
    agentId: 'vehicle-dynamics',
    description: "The Rotation Model's understeer and oversteer over the session's laps, labelled approximate for uncalibrated cars.",
    inputs: [io('session', true, 'The found session')],
    outcomes: ['success', 'failure'],
    permissions: ['readOwnLaps', 'readCarData'],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'driver.history',
    label: 'Driver history',
    kinds: ['tool'],
    agentId: 'knowledge-manager',
    description: "The driver's last debrief advice at this track and car, and their Driver Rating (read only).",
    inputs: [io('session', true, 'The found session')],
    outcomes: ['success', 'failure'],
    permissions: ['readDriverHistory'],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'coach.synthesize',
    label: 'Driver Coach synthesis',
    kinds: ['agent', 'model'],
    agentId: 'driver-coach',
    description: "Turns the findings into at most 3 recommendations, each tied to a finding's evidence ID; QA feedback from a failed check is given back on the next pass.",
    inputs: [
      io('findings', true, 'Telemetry Analyst findings'),
      io('circuit', false, 'Circuit facts'),
      io('rotation', false, 'Vehicle dynamics'),
      io('history', false, 'Driver history'),
      io('feedback', false, "QA's feedback from the last pass"),
      io('language', false, 'Answer language (default the driver’s)'),
    ],
    outcomes: ['success', 'failure'],
    permissions: ['callModel'],
    usesModel: true,
    consequential: false,
    bound: true,
  },
  {
    id: 'qa.coaching',
    label: 'Quality Assurance: coaching',
    kinds: ['evaluator'],
    agentId: 'quality-assurance',
    description: 'Deterministic checks: every recommendation names a measured focus area and a real evidence ID, says no place on the track, is in the right language, and changed since the last pass.',
    inputs: [io('recommendations', true, 'The Driver Coach output'), io('findings', true, 'The findings it must cite'), io('language', false, 'The language the answer must be in')],
    outcomes: ['pass', 'fail'],
    permissions: [],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'setup.context',
    label: 'Setup context',
    kinds: ['tool'],
    agentId: 'setup-engineer',
    description: "The session's car, setup name and whether the setup is fixed, from the uploaded laps.",
    inputs: [io('session', true, 'The found session')],
    outcomes: ['success', 'failure'],
    permissions: ['readOwnLaps'],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'setup.recommend',
    label: 'Setup Engineer',
    kinds: ['agent', 'model'],
    agentId: 'setup-engineer',
    description: 'Root cause first, one primary correction, grounded in the Race Engineering knowledge base and the measured rotation; in-car adjustments only for a fixed setup.',
    inputs: [
      io('symptom', true, 'What the driver reports'),
      io('setup', true, 'Setup context'),
      io('rotation', false, 'Vehicle dynamics'),
      io('feedback', false, "QA's feedback from the last pass"),
      io('language', false, 'Answer language'),
    ],
    outcomes: ['success', 'failure'],
    permissions: ['callModel', 'readEngineeringKnowledge'],
    usesModel: true,
    consequential: false,
    bound: true,
  },
  {
    id: 'qa.setup',
    label: 'Quality Assurance: setup',
    kinds: ['evaluator'],
    agentId: 'quality-assurance',
    description: "Refuses parameters the car can't change in this session (checkSetupAnswer), places on the track, and unchanged rewrites.",
    inputs: [io('recommendation', true, 'The Setup Engineer output'), io('setup', true, 'Setup context')],
    outcomes: ['pass', 'fail'],
    permissions: ['readEngineeringKnowledge'],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'driverRating.read',
    label: 'Driver Rating',
    kinds: ['tool'],
    agentId: 'driver-evaluator',
    description: "The driver's current Driver Rating from the existing scoring system (read only; recalculation stays the Driver Rating jobs').",
    inputs: [],
    outcomes: ['success', 'failure'],
    permissions: ['readDriverHistory'],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'live.classify',
    label: 'Classify event urgency',
    kinds: ['calculation'],
    agentId: 'workflow-supervisor',
    description: 'Rules, no model: a driver question is P1, a flag or incident P0, anything else P2.',
    inputs: [io('question', true, 'What the driver said or the event text')],
    outcomes: ['success'],
    permissions: [],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'engineer.answer',
    label: 'Unified Race Engineer',
    kinds: ['agent'],
    agentId: 'race-engineer',
    description: "Driver Radio's Race Engineer (engineerAnswer), which consults the Setup Engineer and Race Strategist itself; answers as the one engineer.",
    inputs: [io('question', true, 'What the driver said'), io('clientLapIds', false, "The session's uploaded laps")],
    outcomes: ['success', 'failure'],
    permissions: ['callModel', 'readLiveState', 'readOwnLaps', 'readEngineeringKnowledge'],
    usesModel: true,
    consequential: false,
    bound: true,
  },
  {
    id: 'comms.policy',
    label: 'Communication policy',
    kinds: ['evaluator'],
    agentId: 'workflow-supervisor',
    description: 'Passes a reply that is fresh, not a repeat of the last ones, and short enough to say on the radio.',
    inputs: [io('reply', true, 'The engineer reply'), io('classification', true, 'The urgency')],
    outcomes: ['pass', 'fail'],
    permissions: [],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'result.publish',
    label: 'Publish result',
    kinds: ['tool'],
    agentId: 'workflow-supervisor',
    description: 'Marks the execution’s result published (once per execution; a retry or replay never publishes twice).',
    inputs: [io('result', true, 'What to publish')],
    outcomes: ['success', 'failure'],
    permissions: ['writeExecutionResult'],
    usesModel: false,
    consequential: true,
    bound: true,
  },
  {
    id: 'asset.generate',
    label: 'Meshy generation',
    kinds: ['tool', 'agent'],
    agentId: 'meshy-integration',
    description: "Starts the Vehicle Generation pilot's Meshy job for a car (costs Meshy credits; the existing pipeline's budget applies).",
    inputs: [io('carKey', true, "The car's iRacing car path")],
    outcomes: ['success', 'failure'],
    permissions: ['startMeshyGeneration'],
    usesModel: false,
    consequential: true,
    bound: true,
  },
  {
    id: 'asset.await',
    label: 'Wait for prepared model',
    kinds: ['tool'],
    agentId: 'asset-validation',
    description: 'Checks the pilot every minute, without holding a worker, until the Mac has prepared the model (Blender, LODs, anchors) or it failed.',
    inputs: [io('carKey', true, "The car's iRacing car path")],
    outcomes: ['success', 'failure'],
    permissions: ['readAssetPipeline'],
    usesModel: false,
    consequential: false,
    bound: true,
  },
  {
    id: 'visual.lesson',
    label: 'Visual lesson',
    kinds: ['agent'],
    agentId: 'visual-coaching',
    description: "Visual Coaching's lesson generator. Not bound yet: it needs the page's lesson request and the driver's rate limit.",
    inputs: [io('findings', true, 'The weakness to teach')],
    outcomes: ['success', 'failure'],
    permissions: ['callModel', 'readOwnLaps'],
    usesModel: true,
    consequential: true,
    bound: false,
  },
];

export const handlerSpec = (id: string | undefined): HandlerSpec | undefined => HANDLER_SPECS.find((h) => h.id === id);
