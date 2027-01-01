import type { EngineerSnapshot } from '../liveRacing';
import { projectPitExit } from '../raceStrategy';
import { strategyInput } from '../raceStrategist';
import type { RadioSnapshot } from './snapshot';

// The RacingCoach Engineering Tool Gateway's tools (docs/live-radio.md): what the ElevenLabs Race Engineer agent may
// ask RacingCoach for, by name. Each is read only and answers from the driver's own snapshot (snapshot.ts), in server
// memory, so it runs in well under a millisecond. Every answer says when its data was measured, how old it is, whether
// it's stale, what's not available and what's estimated rather than measured. The agent calls them as client tools: the
// driver's own browser runs them with its own sign-in (POST /api/voice/tools), so a tool can only ever read the
// signed-in account's session, whatever the model asks for, and no tool takes a user or session ID from the model.

export const TOOL_CATEGORIES = ['liveSession', 'raceStrategy', 'driverPerformance', 'carEngineering', 'trackWeather', 'driverMemory'] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

type ToolContext = { snapshot: RadioSnapshot; engineer: EngineerSnapshot | null };
type ToolData = { data: Record<string, unknown>; unavailable?: string[]; estimated?: string[] };

export type RadioTool = {
  name: string;
  category: ToolCategory;
  // What the agent is told the tool does (its description in the agent's configuration)
  description: string;
  // Where its data comes from, for the Admin page
  source: string;
  run: (context: ToolContext) => ToolData;
};

const missing = (entries: Record<string, unknown>) => Object.keys(entries).filter((k) => entries[k] == null);

export const RADIO_TOOLS: RadioTool[] = [
  {
    name: 'get_session_information',
    category: 'liveSession',
    description:
      'The driver’s current session: simulator, car, track, session type and name, whether they are on track, in the pits or in the garage, the lap, laps and time remaining, and the communication profile (practice, qualifying, race, garage). Call it first when you are unsure what the driver is doing.',
    source: 'Collector live update',
    run: ({ snapshot: s }) => {
      const data = {
        simulator: s.simulator, car: s.car, track: s.track, sessionType: s.sessionType, sessionName: s.sessionName,
        profile: s.profile, onTrack: s.onTrack, onPitRoad: s.onPitRoad, lap: s.lap, lapsTotal: s.lapsTotal,
        lapsRemaining: s.lapsRemaining, timeRemainingSeconds: s.timeRemainingSeconds,
      };
      return { data, unavailable: missing(data) };
    },
  },
  {
    name: 'get_race_status',
    category: 'liveSession',
    description:
      'Position overall and in class, the lap, laps and time remaining, last and best lap times, the delta to the best lap on this lap, incidents and the flag. Use it for "how are we doing", position and lap time questions.',
    source: 'Collector live update and field timing',
    run: ({ snapshot: s }) => {
      const data = {
        position: s.position, classPosition: s.classPosition, classCars: s.classCars, lap: s.lap, lapsRemaining: s.lapsRemaining,
        timeRemainingSeconds: s.timeRemainingSeconds, lastLapSeconds: s.lastLap, bestLapSeconds: s.bestLap,
        deltaToBestSeconds: s.deltaToBest, incidents: s.incidents, flag: s.flag?.flag ?? null,
      };
      return { data, unavailable: missing(data) };
    },
  },
  {
    name: 'get_driver_gaps',
    category: 'liveSession',
    description:
      'The cars just ahead and just behind in the driver’s class: name, car number, class position, the gap in seconds (on the road from live timing in a race; the difference of best laps otherwise, positive meaning slower than the driver), their last and best laps and whether they are in the pits. The car behind is behind the driver: never say the driver is behind it.',
    source: 'Field timing (CarIdxF2Time, best laps)',
    run: ({ snapshot: s }) => ({ data: { ahead: s.ahead, behind: s.behind, classPosition: s.classPosition, classCars: s.classCars }, unavailable: missing({ ahead: s.ahead, behind: s.behind }) }),
  },
  {
    name: 'get_fuel_status',
    category: 'raceStrategy',
    description:
      'Fuel in the tank (measured), use per lap (the collector’s average of recent green laps), and laps of fuel left, laps to go and fuel short or spare to the finish (estimated from those). Amounts are in the unit given.',
    source: 'Collector live update (FuelLevel), raceStrategy.ts',
    run: ({ snapshot: s }) => {
      if (!s.fuel) return { data: { fuel: null }, unavailable: ['fuel'] };
      const f = s.fuel;
      const data = { unit: f.unit, level: f.level, perLap: f.perLap, lapsOfFuel: f.lapsOfFuel, lapsToGo: f.lapsToGo, lapsToGoFrom: f.lapsToGoFrom, shortToFinish: f.short };
      return { data, unavailable: missing(data), estimated: ['lapsOfFuel', 'lapsToGo', 'shortToFinish'] };
    },
  },
  {
    name: 'get_fuel_strategy',
    category: 'raceStrategy',
    description:
      'The fuel plan to the end: fuel needed to finish, how much short, stops needed, what to add at a stop now, and the pit window (the last lap to stop on before running dry, the first from which one stop reaches the end). All estimated from measured fuel and pace.',
    source: 'raceStrategy.ts fuelPlan',
    run: ({ snapshot: s, engineer }) => {
      if (!s.fuel || !engineer) return { data: { plan: null }, unavailable: ['fuel'] };
      const f = s.fuel;
      return {
        data: {
          unit: f.unit, level: f.level, perLap: f.perLap, neededToFinish: f.neededToFinish, short: f.short, stopsNeeded: f.stopsNeeded,
          addNowToFinish: f.addNowToFinish, lapsToGo: f.lapsToGo, latestStopInLaps: f.latestStopInLaps, earliestOneStopInLaps: f.earliestOneStopInLaps,
        },
        estimated: ['neededToFinish', 'short', 'stopsNeeded', 'addNowToFinish', 'lapsToGo', 'latestStopInLaps', 'earliestOneStopInLaps'],
        unavailable: missing({ perLap: f.perLap, lapsToGo: f.lapsToGo }),
      };
    },
  },
  {
    name: 'get_pit_strategy',
    category: 'raceStrategy',
    description:
      'What a pit stop now would cost and where the driver would rejoin: the measured time a stop loses (the driver’s own stops, else their class’s, else the field’s), and a projection of class and overall position after stopping now, who would get by, the cars just ahead and behind after the stop and traffic where they rejoin. Always say it is a projection. With no measured stop it says so: never guess a stop time.',
    source: 'Race Broadcast tracker pit report, raceStrategy.ts projectPitExit',
    run: ({ snapshot: s, engineer }) => {
      if (!engineer) return { data: { projection: null }, unavailable: ['liveSession'] };
      if (!s.pitLoss) return { data: { pitLoss: null, projection: null }, unavailable: ['pitLoss', 'projection'] };
      const exit = projectPitExit(strategyInput(engineer), s.pitLoss.seconds);
      return {
        data: {
          pitLoss: s.pitLoss,
          projection: exit && {
            classPositionNow: exit.classPositionNow, classPositionAfter: exit.classPositionAfter,
            positionNow: exit.positionNow, positionAfter: exit.positionAfter,
            passedBy: exit.passedBy.slice(0, 4).map((c) => ({ driver: c.driver, number: c.number, gapNowSeconds: Math.round(c.gapNow * 10) / 10 })),
            aheadAfter: exit.aheadAfter, behindAfter: exit.behindAfter,
            trafficCount: exit.traffic.length, aheadYetToStop: exit.aheadYetToStop.slice(0, 4),
          },
        },
        estimated: ['projection'],
        unavailable: exit ? [] : ['projection'],
      };
    },
  },
  {
    name: 'get_flag_status',
    category: 'liveSession',
    description: 'The session’s flag (green, yellow, white, checkered, ...), whether it is waving, its notes (last lap, one to green, ...), and the driver’s own flags (blue, black, repair).',
    source: 'iRacing SessionFlags and SessionState',
    run: ({ snapshot: s }) => ({ data: { flag: s.flag }, unavailable: s.flag ? [] : ['flag'] }),
  },
  {
    name: 'get_live_telemetry',
    category: 'liveSession',
    description: 'The car right now: speed and gear, the lap, the delta to the best lap on this lap, the focus area (corner) it is in or between, pit road and pit limiter.',
    source: 'Collector live update',
    run: ({ snapshot: s }) => {
      const data = { speed: s.speed, gear: s.gear, lap: s.lap, deltaToBestSeconds: s.deltaToBest, corner: s.corner, onPitRoad: s.onPitRoad, pitLimiter: s.pitLimiter };
      return { data, unavailable: missing(data) };
    },
  },
  {
    name: 'get_current_corner',
    category: 'trackWeather',
    description: 'The Track Data focus area (corner) the car is in, or the two it is between. Null when the track has no focus areas or the car is not on track.',
    source: 'Track Data focus areas and LapDistPct',
    run: ({ snapshot: s }) => ({ data: { corner: s.corner, track: s.track }, unavailable: s.corner ? [] : ['corner'] }),
  },
  {
    name: 'get_weather_conditions',
    category: 'trackWeather',
    description:
      'Track and air temperature, rain, track wetness and whether the session is declared wet, and the trend over the last minutes. iRacing shares no forecast with apps: never claim one.',
    source: 'iRacing weather in the collector live update',
    run: ({ snapshot: s }) => ({ data: { weather: s.weather, forecastAvailable: false }, unavailable: s.weather ? ['forecast'] : ['weather', 'forecast'] }),
  },
  {
    name: 'get_vehicle_status',
    category: 'carEngineering',
    description:
      'Damage and repairs: iRacing’s repair times (measured) and the collector’s impact estimate per zone, 1-10 (estimated from accelerations; when damageReportedByIRacing isn’t null, only the impacts iRacing agrees did damage, and false means no damage), plus incidents and pit limiter. No tire wear, tire temperatures on track or brake temperatures are available live: say so if asked.',
    source: 'Collector live update (PitRepairLeft, impact estimator)',
    run: ({ snapshot: s, engineer }) => {
      const damage = engineer?.update.damage ?? null;
      return {
        data: {
          repairSeconds: damage?.repairSeconds ?? null,
          optionalRepairSeconds: damage?.optionalRepairSeconds ?? null,
          impacts: damage?.impacts ?? null,
          damageReportedByIRacing: damage?.reported ?? null,
          incidents: s.incidents,
          pitLimiter: s.pitLimiter,
        },
        estimated: ['impacts'],
        unavailable: ['tireWear', 'liveTireTemperatures', 'brakeTemperatures', ...(damage ? [] : ['damage'])],
      };
    },
  },
  {
    name: 'get_car_setup',
    category: 'carEngineering',
    description: 'The loaded setup’s name, whether the session is fixed setup (only in-car adjustments possible), and the in-car brake bias.',
    source: 'iRacing session info (DriverSetupName, load type) and dcBrakeBias',
    run: ({ snapshot: s }) => ({ data: { setup: s.setup }, unavailable: s.setup ? [] : ['setup'] }),
  },
  {
    name: 'get_recent_events',
    category: 'driverPerformance',
    description: 'The driver’s own events of the last two minutes, newest last: laps completed and new bests, pit road in and out, off tracks, incidents and positions gained or lost.',
    source: 'Race events detected from the live updates',
    run: ({ snapshot: s }) => ({ data: { events: s.recentEvents }, unavailable: s.recentEvents.length ? [] : ['events'] }),
  },
];

export const RADIO_TOOL_NAMES = RADIO_TOOLS.map((t) => t.name);
const byName = new Map(RADIO_TOOLS.map((t) => [t.name, t]));
export const findRadioTool = (name: unknown): RadioTool | undefined => (typeof name === 'string' ? byName.get(name) : undefined);

export type ToolAnswer = {
  tool: string;
  ok: boolean;
  // When the data was measured, how old it is and whether it's stale (older than STALE_AFTER_MS)
  measuredAt: string | null;
  dataAgeMs: number | null;
  stale: boolean;
  live: boolean;
  units: string;
  data: Record<string, unknown>;
  unavailable: string[];
  estimated: string[];
  note?: string;
};

export function runRadioTool(tool: RadioTool, context: ToolContext): ToolAnswer {
  const s = context.snapshot;
  const base = { tool: tool.name, measuredAt: s.receivedAt, dataAgeMs: s.ageMs, stale: s.stale, live: s.live, units: s.units };
  if (!s.live) {
    return { ...base, ok: true, data: {}, unavailable: ['liveSession'], estimated: [], note: 'No live session from this driver: the RacingCoach Collector is not sending, or iRacing is closed. Say so; never guess.' };
  }
  const result = tool.run(context);
  return {
    ...base,
    ok: true,
    data: result.data,
    unavailable: result.unavailable ?? [],
    estimated: result.estimated ?? [],
    ...(s.stale ? { note: 'The live data is stale: the collector has not sent an update recently. Say the data may be out of date.' } : {}),
  };
}

// The engineering team (src/lib/engineeringTeam.ts): the existing Race Engineer with the session's measured laps, the
// Setup Engineer and the Race Strategist, for questions the live facts can't answer (where time is lost, technique,
// reference laps, setup changes, strategy). The unified Race Engineer passes the driver's question on and says the
// answer in its own voice, so the driver hears one engineer. Its one parameter is the question, never an ID: the
// server still picks the driver from the sign-in (POST /api/voice/tools). Slower than the live tools (an AI call).
export const CONSULT_TOOL = {
  name: 'consult_engineering_team',
  description:
    'Ask RacingCoach’s engineering analysis for a detailed answer: where the driver is losing time and why (measured laps through each corner, braking, throttle, steering, reference lap, and the driver’s Target Lap: its time and what it does in each corner), driving technique, consistency, car setup and handling changes (including brake bias), and pit and fuel strategy with where they would rejoin. Pass the driver’s question in their words. Say the answer in your own words as one engineer; never mention a team or another engineer. Takes a few seconds.',
  maxQuestionLength: 300,
  timeoutSeconds: 20,
} as const;

// Visual Coaching (docs/visual-coaching.md, Phase 5): the driver reviewing a session can have the engineer open and
// control an animated lesson open in another tab of their browser (src/lib/visualCoaching/radioBridge.ts). Its one
// parameter is the driver's request in their words; the browser runs it through the Visual Coaching Coach and answers
// what was done. Gold members and Admins only, as Visual Coaching is; never while the driver is out on track.
export const VISUAL_COACHING_TOOL = {
  name: 'control_visual_coaching',
  description:
    'Open or control a Visual Coaching lesson (an animated replay of the driver’s lap against a reference lap through one corner) when the driver is reviewing a session and asks to see something: "show me what I’m doing wrong in Turn 7", "show me the expert’s line", "replay that", "slow it down", "pause here", "zoom into the apex", "show me only the expert", "explain this". Pass the driver’s request in their words. It answers what was done, or why not (Visual Coaching not open in their browser, or the driver out on track); say that briefly in your own words. Never use it while the driver is driving.',
  maxRequestLength: 300,
  timeoutSeconds: 20,
} as const;

// The tools as the agent's configuration declares them: client tools that wait for the answer (scripts/liveRadioAgent.mjs
// prints this for the ElevenLabs dashboard, or applies it with the owner's approval)
export function agentToolConfig() {
  return [
    ...RADIO_TOOLS.map((t) => ({
      type: 'client',
      name: t.name,
      description: t.description,
      expects_response: true,
      response_timeout_secs: 5,
      parameters: { type: 'object', properties: {}, required: [] as string[] },
    })),
    {
      type: 'client',
      name: CONSULT_TOOL.name,
      description: CONSULT_TOOL.description,
      expects_response: true,
      response_timeout_secs: CONSULT_TOOL.timeoutSeconds,
      parameters: {
        type: 'object',
        properties: { question: { type: 'string', description: 'The driver’s question, in their words' } },
        required: ['question'],
      },
    },
    {
      type: 'client',
      name: VISUAL_COACHING_TOOL.name,
      description: VISUAL_COACHING_TOOL.description,
      expects_response: true,
      response_timeout_secs: VISUAL_COACHING_TOOL.timeoutSeconds,
      parameters: {
        type: 'object',
        properties: { request: { type: 'string', description: 'The driver’s request, in their words' } },
        required: ['request'],
      },
    },
  ];
}
