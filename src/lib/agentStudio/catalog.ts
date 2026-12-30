import type { Department, Priority } from './types.ts';

// The Agent Registry's built-in agents: every AI feature and specialized worker RacingCoach already has, registered
// through adapters rather than rewritten (docs/agent-studio.md, Agent inventory). No imports but types.
//
// integration says how Agent Studio reaches it:
// - orchestrated: graph nodes run it through a handler (handlerSpecs.ts); its runs are Agent Studio executions
// - direct: it keeps its own path (live radio, the broadcast, the In-Car AI Coach, which can't wait for a queue) and
//   Agent Studio observes it through AiInferenceEvents by its AI feature
// - external: a pipeline with its own durable queue (Meshy, the Mac's Blender worker), started and watched by nodes
//
// kind: llm (a model call through chatModel and its AI Model Control feature), deterministic (code, no model),
// external (a third-party service or the Mac), voice (ElevenLabs).

export type AgentKind = 'llm' | 'deterministic' | 'external' | 'voice';
export type Integration = 'orchestrated' | 'direct' | 'external';

export type CatalogAgent = {
  id: string;
  name: string;
  department: Department;
  role: string;
  description: string;
  kind: AgentKind;
  integration: Integration;
  // The AI Model Control feature (aiModelList.ts) whose model it uses and whose calls AiInferenceEvents records
  aiFeature?: string;
  // Where it lives
  source: string;
  // What it may touch, fixed in code (handlerSpecs.ts says the same per handler)
  tools: string[];
  knowledge: string[];
  status: 'production' | 'experimental';
  defaultPriority: Priority;
  // Capabilities a model must have to run it
  capabilities: ('tools' | 'structuredOutput' | 'vision' | 'longContext' | 'embeddings' | 'speech')[];
};

export const CATALOG: readonly CatalogAgent[] = [
  // Live Racing Operations
  {
    id: 'race-engineer', name: 'Race Engineer', department: 'liveRacing', role: 'Unified engineer and driver coach on the radio',
    description: 'Driver Radio’s and Live Radio’s one engineer; consults the Setup Engineer and Race Strategist behind the scenes (engineeringTeam.ts).',
    kind: 'llm', integration: 'direct', aiFeature: 'raceEngineer', source: 'src/lib/raceEngineer.ts, src/lib/engineeringTeam.ts',
    tools: ['Debrief Coach tools', 'get_engineering_knowledge', 'get_expert_reference'], knowledge: ['Race Engineering Knowledge', 'AI Memory', 'Target Lap'],
    status: 'production', defaultPriority: 1, capabilities: ['tools'],
  },
  {
    id: 'race-strategist', name: 'Race Strategist', department: 'liveRacing', role: 'Pit strategy and fuel',
    description: 'Pit window, fuel and where the driver rejoins; its numbers come from raceStrategy.ts, never the model.',
    kind: 'llm', integration: 'direct', aiFeature: 'raceStrategist', source: 'src/lib/raceStrategist.ts, src/lib/raceStrategy.ts',
    tools: ['project_pit_exit'], knowledge: [], status: 'production', defaultPriority: 1, capabilities: ['tools'],
  },
  {
    id: 'live-radio', name: 'Live Radio', department: 'liveRacing', role: 'Real-time voice link (ElevenLabs Agent)',
    description: 'WebRTC conversation with the ElevenLabs Agent; its decision engine (radioEngine.ts) decides every unsolicited call.',
    kind: 'voice', integration: 'direct', source: 'src/lib/liveRadio/', tools: ['Engineering Tool Gateway', 'consult_engineering_team'], knowledge: ['AI Memory'],
    status: 'production', defaultPriority: 1, capabilities: ['speech'],
  },
  {
    id: 'broadcast-director', name: 'Broadcast Director', department: 'liveRacing', role: 'Decides what the broadcast covers',
    description: 'The Commentary Director (deterministic priorities P0-P4) and the Broadcast Director’s clip schedule.',
    kind: 'deterministic', integration: 'direct', source: 'src/lib/broadcastDirector.ts', tools: [], knowledge: [],
    status: 'production', defaultPriority: 0, capabilities: [],
  },
  {
    id: 'lead-commentator', name: 'Lead Commentator', department: 'liveRacing', role: 'Play-by-play',
    description: 'The Race Announcers’ Lead voice; lines written by the RaceAnnouncer agent and checked by broadcastValidation.ts.',
    kind: 'llm', integration: 'direct', aiFeature: 'raceAnnouncer', source: 'src/lib/raceAnnouncer.ts', tools: [], knowledge: ['Broadcast vocabulary'],
    status: 'production', defaultPriority: 0, capabilities: ['structuredOutput'],
  },
  {
    id: 'color-commentator', name: 'Color Commentator', department: 'liveRacing', role: 'Analysis between the moments',
    description: 'The Color voice; routine moments use raceAnnouncerRoutine or fixed wording.',
    kind: 'llm', integration: 'direct', aiFeature: 'raceAnnouncerRoutine', source: 'src/lib/raceAnnouncer.ts', tools: [], knowledge: ['Broadcast vocabulary'],
    status: 'production', defaultPriority: 2, capabilities: ['structuredOutput'],
  },
  {
    id: 'trackside-reporter', name: 'Trackside Reporter', department: 'liveRacing', role: 'Pit lane and trackside reports',
    description: 'The third broadcast voice (src/lib/reporter/), behind its own rollout switch.',
    kind: 'llm', integration: 'direct', aiFeature: 'raceReporter', source: 'src/lib/reporter/', tools: [], knowledge: ['Reporter vocabulary'],
    status: 'experimental', defaultPriority: 2, capabilities: ['structuredOutput'],
  },
  // Driver Development
  {
    id: 'driver-coach', name: 'Driver Coach', department: 'driverDevelopment', role: 'Synthesizes recommendations from findings',
    description: 'In Agent Studio, turns the Telemetry Analyst’s findings into at most 3 evidence-tied recommendations. Debrief Coach itself (debriefCoach.ts) keeps its own route.',
    kind: 'llm', integration: 'orchestrated', aiFeature: 'agentStudio', source: 'src/lib/agentStudio/handlers.ts (coach.synthesize); src/lib/debriefCoach.ts',
    tools: [], knowledge: ['Race Engineering Knowledge'], status: 'experimental', defaultPriority: 3, capabilities: ['structuredOutput'],
  },
  {
    id: 'debrief-coach', name: 'Debrief Coach', department: 'driverDevelopment', role: 'Session Debrief on the Racing page',
    description: 'The tool-using debrief agent with the optimal lap, practice items and the knowledge tool.',
    kind: 'llm', integration: 'direct', aiFeature: 'debriefCoach', source: 'src/lib/debriefCoach.ts', tools: ['Debrief Coach tools', 'assemble_optimal_lap', 'get_expert_reference', 'get_engineering_knowledge'],
    knowledge: ['Race Engineering Knowledge', 'Driver file', 'Expert Reference Library'], status: 'production', defaultPriority: 3, capabilities: ['tools', 'structuredOutput'],
  },
  {
    id: 'in-car-coach', name: 'In-Car AI Coach', department: 'driverDevelopment', role: 'Rules and lap callouts in the car',
    description: 'The collector’s coach: a rule plan and a callout every few laps.',
    kind: 'llm', integration: 'direct', aiFeature: 'inCarCoachCallouts', source: 'src/lib/inCarCoach.ts', tools: ['Debrief Coach tools'], knowledge: ['Race Engineering Knowledge'],
    status: 'production', defaultPriority: 1, capabilities: ['tools', 'structuredOutput'],
  },
  {
    id: 'telemetry-analyst', name: 'Telemetry Analyst', department: 'driverDevelopment', role: 'Measures laps in focus areas',
    description: 'Deterministic: measureCollectorSession, then findings with evidence IDs. No model.',
    kind: 'deterministic', integration: 'orchestrated', source: 'src/lib/collectorSession.ts, src/lib/agentStudio/findings.ts', tools: ['measureCollectorSession'],
    knowledge: ['Track Data', 'Target Lap'], status: 'production', defaultPriority: 3, capabilities: [],
  },
  {
    id: 'telemetry-validator', name: 'Telemetry Validator', department: 'driverDevelopment', role: 'Checks a session can be analysed',
    description: 'Deterministic: enough timed laps of one track and car.', kind: 'deterministic', integration: 'orchestrated', source: 'src/lib/agentStudio/handlers.ts',
    tools: [], knowledge: [], status: 'production', defaultPriority: 3, capabilities: [],
  },
  {
    id: 'session-locator', name: 'Session Locator', department: 'driverDevelopment', role: 'Finds the completed session',
    description: 'Deterministic: the driver’s newest session from their unexpired laps.', kind: 'deterministic', integration: 'orchestrated', source: 'src/lib/agentStudio/sessions.ts',
    tools: [], knowledge: [], status: 'production', defaultPriority: 3, capabilities: [],
  },
  {
    id: 'expert-lap-analyst', name: 'Expert Lap Analyst', department: 'driverDevelopment', role: 'Compares with expert references',
    description: 'Expert Reference Library comparisons (engineerComparison.ts); Admin drivers only.', kind: 'deterministic', integration: 'direct',
    source: 'src/lib/expertReferences/engineerComparison.ts', tools: ['get_expert_reference'], knowledge: ['Expert Reference Library'], status: 'experimental', defaultPriority: 3, capabilities: [],
  },
  {
    id: 'driver-evaluator', name: 'Driver Evaluator', department: 'driverDevelopment', role: 'Driver Rating',
    description: 'The Driver Rating’s scoring (deterministic) and its Coach’s Assessment.', kind: 'llm', integration: 'orchestrated', aiFeature: 'driverRating',
    source: 'src/lib/driverRating/', tools: [], knowledge: [], status: 'production', defaultPriority: 3, capabilities: ['structuredOutput'],
  },
  {
    id: 'visual-coaching', name: 'Visual Coaching Agent', department: 'driverDevelopment', role: 'Animated lessons',
    description: 'Visual Lesson Generator and the lesson Coach; lessons built by fixed templates, the AI writes words only.', kind: 'llm', integration: 'direct',
    aiFeature: 'visualLessonGenerator', source: 'src/lib/visualCoaching/', tools: [], knowledge: ['Expert Reference Library'], status: 'experimental', defaultPriority: 3, capabilities: ['structuredOutput'],
  },
  // Vehicle Engineering
  {
    id: 'setup-engineer', name: 'Setup Engineer', department: 'vehicleEngineering', role: 'Setup and handling',
    description: 'Root cause first, one primary correction, in-car only for a fixed setup; checkSetupAnswer refuses parameters the car can’t change. Agent Studio runs it with QA; the radio keeps its own path.',
    kind: 'llm', integration: 'orchestrated', aiFeature: 'setupEngineer', source: 'src/lib/setupEngineer.ts', tools: ['engineeringContext'], knowledge: ['Race Engineering Knowledge', 'Setup capabilities'],
    status: 'production', defaultPriority: 2, capabilities: ['structuredOutput'],
  },
  {
    id: 'vehicle-dynamics', name: 'Vehicle Dynamics Specialist', department: 'vehicleEngineering', role: 'Understeer and oversteer',
    description: 'The Rotation Model over the session’s laps (deterministic; approximate for uncalibrated cars).', kind: 'deterministic', integration: 'orchestrated',
    source: 'src/lib/rotationModel.ts, src/lib/setupEngineer.ts (measureSessionRotation)', tools: [], knowledge: ['Rotation calibrations'], status: 'production', defaultPriority: 3, capabilities: [],
  },
  {
    id: 'circuit-specialist', name: 'Circuit Specialist', department: 'vehicleEngineering', role: 'Track facts',
    description: 'Track Data’s focus areas, length, corners and Racecar Analysis notes; never a fact Track Data doesn’t have.', kind: 'deterministic', integration: 'orchestrated',
    source: 'src/lib/tracks.ts', tools: [], knowledge: ['Track Data'], status: 'production', defaultPriority: 3, capabilities: [],
  },
  {
    id: 'racecar-analysis', name: 'Racecar Analysis', department: 'vehicleEngineering', role: 'Car and track questions (RAG)',
    description: 'The Cars & Tracks page’s RAG over Car Data and Track Data.', kind: 'llm', integration: 'direct', aiFeature: 'racecarAnalysis',
    source: 'src/racecar_analysis_rag.py', tools: [], knowledge: ['Car Data', 'Track Data'], status: 'production', defaultPriority: 3, capabilities: ['embeddings'],
  },
  // 3D Asset Production
  {
    id: 'meshy-integration', name: 'Meshy Integration Agent', department: 'assetProduction', role: 'Generates a car model',
    description: 'Vehicle Generation pilot: Meshy job from the car’s catalog photo, within its credit budget.', kind: 'external', integration: 'external',
    source: 'src/lib/vehicleGeneration/pilot.ts', tools: ['Meshy API'], knowledge: [], status: 'experimental', defaultPriority: 4, capabilities: ['vision'],
  },
  {
    id: 'blender-automation', name: 'Blender Automation Agent', department: 'assetProduction', role: 'Prepares models on the Mac',
    description: 'The Mac’s car-enhancement worker: orientation, scale, wheels, LODs, anchors (prepare_generated.py).', kind: 'external', integration: 'external',
    source: 'local-ai/car-enhancement/', tools: ['Blender'], knowledge: [], status: 'experimental', defaultPriority: 4, capabilities: [],
  },
  {
    id: 'asset-validation', name: '3D Asset Validation Agent', department: 'assetProduction', role: 'Checks a model before approval',
    description: 'glb.ts checks and the prepared version’s measured anchors; approval stays the Admin’s.', kind: 'deterministic', integration: 'external',
    source: 'src/lib/carModels/glb.ts', tools: [], knowledge: [], status: 'experimental', defaultPriority: 4, capabilities: [],
  },
  // Knowledge and Research
  {
    id: 'knowledge-manager', name: 'Knowledge Manager', department: 'knowledge', role: 'Engineering knowledge and driver history',
    description: 'Race Engineering Knowledge retrieval and the driver’s past advice; read only.', kind: 'deterministic', integration: 'orchestrated',
    source: 'src/lib/engineering/knowledgeService.ts, src/lib/debriefHistory.ts', tools: [], knowledge: ['Race Engineering Knowledge'], status: 'production', defaultPriority: 3, capabilities: [],
  },
  {
    id: 'memory-manager', name: 'Memory Manager', department: 'knowledge', role: 'AI Memory',
    description: 'The Memory Service (src/lib/memory/): per-user memory with consent; read through userMemory.ts only.', kind: 'llm', integration: 'direct',
    source: 'src/lib/memory/', tools: [], knowledge: ['AI Memory'], status: 'experimental', defaultPriority: 4, capabilities: ['embeddings'],
  },
  // System Operations
  {
    id: 'quality-assurance', name: 'Quality Assurance Agent', department: 'systemOperations', role: 'Validates other agents’ work',
    description: 'Deterministic checks first (evidence, places on the track, language, setup parameters, unchanged rewrites); never one model grading another alone.',
    kind: 'deterministic', integration: 'orchestrated', source: 'src/lib/agentStudio/quality.ts', tools: [], knowledge: [], status: 'production', defaultPriority: 3, capabilities: [],
  },
  {
    id: 'workflow-supervisor', name: 'Workflow Supervisor', department: 'systemOperations', role: 'Master Orchestrator',
    description: 'The deterministic orchestrator: dispatch, dependencies, budgets, retries, approvals, publishing.', kind: 'deterministic', integration: 'orchestrated',
    source: 'src/lib/agentStudio/engine.ts', tools: [], knowledge: [], status: 'production', defaultPriority: 2, capabilities: [],
  },
  {
    id: 'model-router', name: 'Model Router', department: 'systemOperations', role: 'Local and cloud routing',
    description: 'AI Model Control plus Local AI Server Mode (localAi/router.ts); Agent Studio adds per-agent overrides and recommendations an Admin accepts.', kind: 'deterministic',
    integration: 'direct', source: 'src/lib/aiModels.ts, src/lib/localAi/router.ts', tools: [], knowledge: [], status: 'production', defaultPriority: 2, capabilities: [],
  },
  {
    id: 'resource-manager', name: 'Resource Manager', department: 'systemOperations', role: 'Lanes and model slots',
    description: 'Lane slots (live, interactive, background) and per-model concurrency in the queue worker.', kind: 'deterministic', integration: 'orchestrated',
    source: 'src/lib/agentStudio/queue.ts', tools: [], knowledge: [], status: 'production', defaultPriority: 2, capabilities: [],
  },
];

export const catalogAgent = (id: string) => CATALOG.find((a) => a.id === id);
