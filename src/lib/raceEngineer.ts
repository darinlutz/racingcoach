import { coachingFacts, RADIO_RECALL } from './sessionCoaching';
import { createAgent } from 'langchain';
import { z } from 'zod';
import { chatModel } from './aiModels';
import type { CollectorSession } from './collectorSession';
import { brakeChangeRule, createTools } from './debriefCoach';
import { EXPERT_REFERENCE_ENGINEER_RULE } from './expertReferences/engineerComparison';
import { expertReferenceTool, type EngineerExpertReference } from './expertReferences/engineerReference';
import { engineeringKnowledgeTool } from './engineering/knowledgeTool';
import { assessWeather, weatherFacts, type WeatherContext } from './engineering/weatherContext';
import { describeAreaTurns } from './focusAreaTurns';
import { aiLanguageRule, DEFAULT_LANGUAGE, type Language } from './i18n/languages';
import { driverInstructionsRule } from './inCarCoach';
import { LAP_TIME_RULE } from './lapData';
import type { EngineerSnapshot, FieldCar, NumberedRaceEvent } from './liveRacing';
import { sessionFlag } from './raceFlags';
import { ENGINEERING_KNOWLEDGE_RULE, LIVE_COACHING_METHOD, memoryRule, repeatsAny, VARIETY_FEEDBACK, varietyRule } from './coachingGuidance';
import { formatSeconds } from './stintExport';
import { tireWarmupFact } from './tireWarmup';
import { TRACK_POSITION_RULE } from './trackPositions';
import { checkedAnswer, languageCheck, namesIn } from './answerChecks';
import { roundedBrakeFigures } from './brakeFigures';
import { EVENT_RULE, eventFactLines } from './eventFacts';
import { fieldTool } from './fieldTool';
import { DEFAULT_UNITS, formatTemperature, type Units } from './units';
import { targetLapFacts, type EngineerTargetLap } from './engineerTargetLap';

// The Race Engineer: Driver Radio's other half. When the driver says something over the radio (src/lib/driverRadio.ts,
// POST /api/collector/radio) the engineer decides whether it needs an answer and, if it does, answers in a sentence
// or two, which the collector says in the driver's coach voice and the Live Racing page shows under Driver Radio. It
// knows what the driver's live update says (position, gaps to the cars around them in their class, lap times, the
// session's laps and time left, fuel, the flag, the weather, recent race events), what was said on the radio in the
// last few minutes, and, with the session's uploaded laps, the Debrief Coach's tools for where time is being lost.
// Like the In-Car AI Coach it follows the head coach's and the driver's In-Car AI Coach Instructions, and never says
// where on the track something happens. Questions about the car's setup or handling it hands to the Setup Engineer
// (src/lib/setupEngineer.ts), answering setupQuestion, and questions about pit strategy and fuel to the Race Strategist
// (src/lib/raceStrategist.ts), answering strategyQuestion.

const LITERS_PER_GALLON = 3.78541;

const replySchema = z.object({
  needsReply: z
    .boolean()
    .describe('True when the driver asked a question, asked for something, or said something a race engineer would answer'),
  reply: z.string().describe('What you say back over the radio, or an empty string when needsReply is false'),
  setupQuestion: z
    .boolean()
    .describe('True when the driver asks about the car setup or how the car handles; the Setup Engineer answers it, so leave reply empty'),
  strategyQuestion: z
    .boolean()
    .describe(
      'True when the driver asks about pit strategy or fuel (when to pit, fuel left or needed, where they come out after a stop); the Race Strategist answers it, so leave reply empty'
    ),
});

const MAX_REPLY_CHARS = 300;

const enginePrompt = (units: Units, hasTools: boolean) =>
  'You are the race engineer of a sim racing driver who is in an iRacing session right now, talking on the team ' +
  'radio. The driver just pressed the radio button and said something. Decide whether it needs an answer: a ' +
  'question, a request ("tell me the gap"), a call a real engineer acknowledges ("box this lap", ' +
  '"I have a puncture"), or a complaint about the car you can help with all do. ' +
  "Questions about the car's setup " +
  'or handling balance (understeer, oversteer, a loose or tight car, brake bias, ' +
  '"what should I change on the car", setup changes) belong to the setup engineer: set needsReply and setupQuestion ' +
  'true, leave reply empty and call no tools. ' +
  'Questions about pit strategy and fuel (when to pit or box, the pit window, how much fuel they have, how much ' +
  'they need or should add, whether the fuel lasts to the end, an undercut, or where they would come out after a ' +
  'stop) belong to the race strategist: set needsReply and strategyQuestion true, leave reply empty and call no ' +
  'tools. A call like "box this lap" is still yours to acknowledge, unless they ask what they should do. ' +
  'Small talk to nobody, swearing at ' +
  'another driver, or words that make no sense as a message to you do not: set needsReply false. A question ' +
  'about the race, the event, the car or the driving always gets an answer, even when it is only that you do not have it. ' +
  'When you answer, it is spoken in the driver\'s ear at speed: one or two short sentences, the most useful number ' +
  'first, no lists, no markdown, talk to the driver as "you", calm and brisk like a real race engineer. Answer only ' +
  'from the facts you are given and the tools, and answer the question they asked. If you do not have what they ' +
  'asked for, say so plainly in one short sentence and stop (e.g. "No data on Turn 6, it is not one of our focus ' +
  'areas"): never answer a different question instead, never change the subject, never guess. Never invent a ' +
  'number. For the gap behind, the car behind is following the driver: say they are that much behind the driver ' +
  '(e.g. "P7 is 1.2 seconds behind you"), never that the driver is behind them. Gaps in a race are time behind on the road ' +
  'from the live timing; outside a race, compare best laps. ' +
  'At the start of a new stint (leaving the garage or the pits) the tires and brakes are cold: grip and braking ' +
  'are down for the first lap or so until they come up to temperature, so a slow out lap is normal, and you warn ' +
  'the driver to take it easy on them when it is relevant. ' +
  (hasTools
    ? 'For questions about where they lose time or what to change, use the Debrief Coach tools: start with ' +
      'get_session_overview, then get_area_detail for the focus area that loses the most, and give one change. ' +
      'Use get_balance_detail when checking approximate understeer/oversteer or steering-vs-yaw response in an area. ' +
      'Any brakepoint advice must follow the brakepoint verdict. ' +
      brakeChangeRule(units) +
      ' For a question about a turn ("which gear in Turn 4", "how is my braking into Turn 7"), find the focus area ' +
      'that covers that turn in the list of focus areas and call the tool for it (get_gear_detail for gears), and ' +
      'answer about that turn, calling it what the driver called it. A turn in no focus area was not measured, so ' +
      'nothing is known about it or where it is: say so. ' +
      ' Do not call tools for questions the live facts answer (gaps, position, fuel, laps left, strength of field). '
    : TRACK_POSITION_RULE + ' ') +
  'For a question about driving technique or why the car does something that is not a setup question (e.g. "how ' +
  'do I trail brake", "why do I lose the rear on the kerbs", "the car will not turn in"), and for any advice on ' +
  'where they lose time, call get_engineering_knowledge once and answer with the driving correction it gives, in ' +
  'your own short words; never turn it into a setup change, and never say something happened that the live facts ' +
  'or the laps do not show. ' +
  'Name focus areas by their names, never by a distance from the start/finish line. ' +
  LAP_TIME_RULE +
  ' Your answer is spoken, though, so round every time difference to the nearest tenth of a second and write it ' +
  'the way a race engineer says it on the radio, never with "s" for seconds: under a second in tenths (e.g. "two ' +
  'tenths" for 0.213 s), otherwise in seconds with one decimal (e.g. "2.3 seconds" for 2.319 s).' +
  ' Write units out in full words in your language, never as symbols or abbreviations (e.g. "85 degrees", not ' +
  '"85°" or "85 deg"; "3 gallons", not "3 gal"; "15 feet", not "15 ft").' +
  (units === 'metric' ? ' Fuel is in liters.' : ' Fuel is in US gallons.');

// On a wet or changing track, or with tires that don't suit it: how to talk about the conditions and the tires
export function wetEngineerRule(weather: WeatherContext | null | undefined): string {
  const w = assessWeather(weather);
  if (!w || (!w.wet && !w.drying && !w.mismatch && w.fittedCompound !== 'wet' && w.fittedCompound !== 'intermediate')) return '';
  return (
    ' The live facts include the track conditions and the fitted tires. For questions about the rain, the track or ' +
    'tires, answer from what is observed and say it is observed; iRacing gives apps no weather forecast, so when ' +
    'asked about the weather to come, say no forecast is available and give only the observed trend, as a trend. ' +
    'Dry (slick) tires on a wet track is the first thing to tell the driver about when it is relevant: wet tires at ' +
    'the next stop. Never suggest slicks while the car is on wet tires in the rain unless the facts show the track ' +
    'drying. Never claim standing water, aquaplaning, ABS or traction control activity, or a tire temperature the ' +
    'facts do not show. For driving questions in the wet, get_engineering_knowledge gives the wet-weather technique.'
  );
}

const lapTime = (seconds: number | null | undefined) => (seconds != null && seconds > 0 ? formatSeconds(seconds) : null);
const gap = (seconds: number) => `${seconds.toFixed(2)} s`;

function fuelAmount(liters: number, units: Units): string {
  return units === 'metric' ? `${liters.toFixed(1)} L` : `${(liters / LITERS_PER_GALLON).toFixed(2)} gal`;
}

function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

const carLabel = (car: FieldCar) => car.details?.name ?? (car.details?.number ? `car #${car.details.number}` : `car ${car.idx}`);

// The cars around the driver in their class: the one ahead and the one behind, with the gap to each
function neighbourFacts(snapshot: EngineerSnapshot, isRace: boolean): string[] {
  const field = snapshot.field;
  const me = field?.cars.find((c) => c.idx === field.myCarIdx);
  if (!field || !me) return [];
  const myClass = me.details?.carClass ?? null;
  const sameClass = field.cars.filter((c) => (c.details?.carClass ?? null) === myClass && c.idx !== me.idx);
  const myPos = me.classPosition ?? me.position;
  if (myPos == null) return [];
  const at = (pos: number) => sameClass.find((c) => (c.classPosition ?? c.position) === pos);
  const facts = [`Cars in your class: ${sameClass.length + 1}. You are P${myPos} in class.`];
  for (const [label, car] of [
    ['ahead', at(myPos - 1)],
    ['behind', at(myPos + 1)],
  ] as const) {
    if (!car) {
      facts.push(label === 'ahead' ? 'Nobody ahead of you in your class: you lead it.' : 'Nobody behind you in your class.');
      continue;
    }
    const pos = car.classPosition ?? car.position;
    const parts = [
      label === 'ahead'
        ? `Car ahead of you in class (P${pos}, in front of you): ${carLabel(car)}`
        : `Car behind you in class (P${pos}, following you): ${carLabel(car)}`,
    ];
    if (car.details?.car) parts.push(car.details.car);
    if (isRace && me.f2Time != null && car.f2Time != null && (me.lapsDone ?? 0) === (car.lapsDone ?? 0)) {
      // Said with who is in front, so the gap behind is never told as the driver being behind
      const seconds = gap(Math.abs(me.f2Time - car.f2Time));
      parts.push(
        label === 'ahead'
          ? `you are ${seconds} behind them on the road`
          : `they are ${seconds} behind you on the road (you are ahead of them)`
      );
    } else if (!isRace && me.bestLapTime && car.bestLapTime) {
      const diff = car.bestLapTime - me.bestLapTime;
      parts.push(`their best ${lapTime(car.bestLapTime)} (${diff >= 0 ? `${gap(diff)} slower` : `${gap(-diff)} faster`} than yours)`);
    }
    if (car.lastLapTime) parts.push(`last lap ${lapTime(car.lastLapTime)}`);
    if (car.onPitRoad) parts.push('on pit road');
    facts.push(parts.join(', ') + '.');
  }
  const leader = sameClass.find((c) => (c.classPosition ?? c.position) === 1);
  if (leader && myPos > 2) facts.push(`Class leader: ${carLabel(leader)}.`);
  const fastest = [...sameClass, me].filter((c) => c.bestLapTime).sort((a, b) => a.bestLapTime! - b.bestLapTime!)[0];
  if (fastest?.bestLapTime) {
    facts.push(`Fastest lap in your class: ${lapTime(fastest.bestLapTime)} by ${fastest.idx === me.idx ? 'you' : carLabel(fastest)}.`);
  }
  return facts;
}

// The driver's own race events of the last couple of minutes, briefly; never where on the track they happened
function eventFacts(events: NumberedRaceEvent[]): string[] {
  const now = Date.now();
  return events.flatMap(({ at, event: e }) => {
    const ago = `${Math.round((now - at) / 1000)} s ago`;
    switch (e.type) {
      case 'lapComplete':
        return [`${ago}: lap completed in ${lapTime(e.lapTime)}${e.newBest ? ', a new best' : ''}.`];
      case 'pitEntry':
        return [`${ago}: you entered pit road.`];
      case 'pitExit':
        return [`${ago}: you left pit road.`];
      case 'offTrack':
        return [`${ago}: you went off track.`];
      case 'incident':
        return [`${ago}: ${e.added}x incident, ${e.total}x in all.`];
      case 'positionGained':
        return [`${ago}: you gained P${e.to} from P${e.from}${e.passed ? `, passing ${e.passed}` : ''}.`];
      case 'positionLost':
        return [`${ago}: you lost P${e.from}, now P${e.to}${e.passedBy ? `, passed by ${e.passedBy}` : ''}.`];
      case 'nearbyIncident':
        return [`${ago}: ${e.driver}, ${e.ahead ? 'ahead of' : 'behind'} you, ${e.kind === 'offTrack' ? 'went off track' : 'slowed suddenly'}.`];
      case 'battle':
        return e.user ? [`${ago}: battle for P${e.position}, ${e.ahead} ahead of ${e.behind} by ${gap(e.gap)}.`] : [];
      default:
        return [];
    }
  });
}

// Everything the engineer knows about the session right now, as lines of facts
export function engineerFacts(snapshot: EngineerSnapshot | null, units: Units): string[] {
  if (!snapshot) return ['You have no live timing from this driver right now (they are not in a session, or not sharing live).'];
  const u = snapshot.update;
  const isRace = u.sessionType?.toLowerCase() === 'race';
  const facts = [`${u.track}, ${u.car}. Session: ${[u.sessionType, u.sessionName].filter(Boolean).join(', ') || 'unknown'}.`];
  facts.push(u.onTrack ? (u.onPitRoad ? 'The driver is on pit road.' : 'The driver is on track.') : 'The driver is in the garage, not in the car.');
  if (!u.onTrack) {
    facts.push('Their next stint starts on cold tires and cold brakes.');
  } else if (!u.onPitRoad && snapshot.events.some(({ event }) => event.type === 'pitExit')) {
    facts.push('They just left pit road on a new stint: the tires and brakes are still cold.');
  }
  const flag = sessionFlag(u.sessionFlags, u.sessionState);
  if (flag) {
    facts.push(
      `Flag: ${flag.flag}${flag.waving ? ' (waving)' : ''}` +
        (flag.notes.length ? `; ${flag.notes.join(', ')}` : '') +
        (flag.driverFlags.length ? `. Driver's own flags: ${flag.driverFlags.join(', ')}` : '') +
        '.'
    );
  }
  const lapLimits = [
    u.lap != null && u.lap >= 0 ? `On lap ${u.lap}` : null,
    u.sessionLapsTotal ? `of ${u.sessionLapsTotal}` : null,
    u.sessionLapsRemain != null ? `${u.sessionLapsRemain} laps to go` : null,
    u.sessionTimeRemain != null ? `${clock(u.sessionTimeRemain)} left in the session` : null,
  ].filter(Boolean);
  if (lapLimits.length) facts.push(lapLimits.join(', ') + '.');
  if (u.position) facts.push(`Position: P${u.position} overall.`);
  const myCar = snapshot.field?.cars.find((c) => c.idx === snapshot.field?.myCarIdx);
  if (myCar?.classPosition) facts.push(`Position in class: P${myCar.classPosition}.`);
  facts.push(...neighbourFacts(snapshot, isRace));
  // Strength of field, classes, ratings and the event's rules
  facts.push(...eventFactLines(snapshot, units));
  const times = [
    lapTime(u.lastLapTime) ? `last lap ${lapTime(u.lastLapTime)}` : null,
    lapTime(u.bestLapTime) ? `best lap ${lapTime(u.bestLapTime)}` : null,
    u.deltaToBest != null && u.onTrack ? `${u.deltaToBest >= 0 ? '+' : ''}${u.deltaToBest.toFixed(2)} s to your best on this lap so far` : null,
  ].filter(Boolean);
  if (times.length) facts.push(`Your ${times.join(', ')}.`);
  if (u.incidents != null) facts.push(`Incidents: ${u.incidents}x.`);
  if (u.fuelLevel != null) {
    const parts = [`Fuel: ${fuelAmount(u.fuelLevel, units)} left`];
    if (u.fuelPerLap) {
      const lapsOfFuel = u.fuelLevel / u.fuelPerLap;
      parts.push(`using ${fuelAmount(u.fuelPerLap, units)} a lap`, `about ${lapsOfFuel.toFixed(1)} laps of fuel`);
      // Laps to the end: the session's laps left, else its time left over the best (or last) lap
      const pace = u.bestLapTime && u.bestLapTime > 0 ? u.bestLapTime : u.lastLapTime && u.lastLapTime > 0 ? u.lastLapTime : null;
      const lapsToGo =
        u.sessionLapsRemain != null ? u.sessionLapsRemain : u.sessionTimeRemain != null && pace ? Math.ceil(u.sessionTimeRemain / pace) + 1 : null;
      if (lapsToGo != null) {
        const spare = lapsOfFuel - lapsToGo;
        parts.push(
          `about ${lapsToGo} laps to the end, so ${spare >= 0 ? `${spare.toFixed(1)} laps spare` : `${(-spare).toFixed(1)} laps short (${fuelAmount(-spare * u.fuelPerLap, units)} more needed)`}`
        );
      }
    } else {
      parts.push('not enough green laps yet to know the use per lap');
    }
    facts.push(parts.join(', ') + '.');
  } else {
    facts.push('No fuel data from this collector.');
  }
  const w = u.weather;
  if (w) {
    const weather = [
      w.airTemp != null ? `air ${formatTemperature(w.airTemp, units)}` : null,
      w.trackTemp != null ? `track ${formatTemperature(w.trackTemp, units)}` : null,
      w.precipitation ? `rain ${Math.round(w.precipitation * 100)}%` : null,
      w.declaredWet ? 'declared wet' : null,
    ].filter(Boolean);
    if (weather.length) facts.push(`Weather: ${weather.join(', ')}.`);
    const trend = snapshot.weatherTrend;
    if (trend?.trackTemp != null && Math.abs(trend.trackTemp) >= 1) {
      facts.push(`Track temperature ${trend.trackTemp > 0 ? 'rising' : 'falling'} over the last ${Math.round(trend.minutes)} minutes.`);
    }
    if (trend?.precipitation != null && Math.abs(trend.precipitation) >= 0.05) {
      facts.push(`Rain ${trend.precipitation > 0 ? 'getting heavier' : 'easing'}.`);
    }
  }
  const events = eventFacts(snapshot.events);
  if (events.length) facts.push('Recent events:', ...events.slice(-8));
  return facts;
}

export async function raceEngineerReply(input: {
  // What the driver just said
  said: string;
  coaching?: { briefing: string; recent: string };
  snapshot: EngineerSnapshot | null;
  // The session's uploaded laps, measured; null without any
  measured: CollectorSession | null;
  instructions: string;
  language?: Language;
  units?: Units;
  // What to say in the garage when the question can't be answered from what the engineer knows
  notKnownInGarage?: string;
  // The track conditions and fitted tires (weatherContext.ts's weatherContextFromLive); undefined when not known
  weather?: WeatherContext | null;
  // The driver's memories and the shared ones (src/lib/memory/coachMemory.ts), a memory_context block; '' for none
  memory?: string;
  // An Expert Reference of this car and track (src/lib/expertReferences/engineerReference.ts; Admins only), for the
  // get_expert_reference tool alongside the session's measured laps; null or undefined for none
  expertReference?: EngineerExpertReference | null;
  // The driver's Target Lap (src/lib/engineerTargetLap.ts): set, of another track or none; undefined when not read
  targetLap?: EngineerTargetLap | null;
}): Promise<{ reply: string | null; steps: string[]; setupQuestion: boolean; strategyQuestion: boolean }> {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not configured');
  const units = input.units ?? DEFAULT_UNITS;
  const measured = input.measured;
  // What the engineers already said on the radio, not to be said again the same way
  const ownReplies = (input.snapshot?.radio ?? []).filter((r) => r.from === 'engineer').map((r) => r.text).slice(-4);
  const hasAreas = !!measured?.session && measured.session.areas.some((area) => area.runs.length > 0);
  // The Race Engineering knowledge base, for questions about driving technique and why the car behaves as it does
  // (src/lib/engineering/knowledgeTool.ts); setup questions still go to the Setup Engineer
  const car = input.snapshot?.update.car ?? measured?.session?.car ?? null;
  // The expert's lap needs the driver's measured laps to be compared with
  const expert = hasAreas && input.expertReference ? input.expertReference : null;
  const field = input.snapshot?.field?.cars.some((c) => c.details) ? input.snapshot : null;
  const tools = [
    ...(field ? [fieldTool(field)] : []),
    ...(hasAreas ? createTools(measured!.session!, units, measured!.carRpmLimit) : []),
    ...(expert ? [expertReferenceTool(expert, measured!.session!, units)] : []),
    ...(car
      ? [
          engineeringKnowledgeTool(car, {
            maxTokens: 700,
            agent: 'raceEngineer',
            units: units === 'metric' ? 'metric' : 'standard',
            ...(input.weather !== undefined ? { weather: input.weather } : {}),
          }),
        ]
      : []),
  ];
  const agent = createAgent({
    model: await chatModel('raceEngineer', 0.6),
    tools,
    systemPrompt:
      enginePrompt(units, hasAreas) +
      wetEngineerRule(input.weather) +
      (field ? EVENT_RULE : '') +
      (input.snapshot && !input.snapshot.update.onTrack
        ? ' The driver is in the garage, not in the car. Still answer their question as well as you can from the ' +
          'facts, the laps uploaded this session and what any race engineer knows. Only when you really do not have ' +
          `the information they asked for, reply exactly: "${input.notKnownInGarage ?? "I don't have that information yet. Head out onto the track."}"`
        : '') +
      (hasAreas ? LIVE_COACHING_METHOD : '') +
      (car ? ENGINEERING_KNOWLEDGE_RULE : '') +
      (expert ? EXPERT_REFERENCE_ENGINEER_RULE : '') +
      (input.targetLap
        ? ' The facts say whether the driver has a Target Lap and, when they do, its time and what it does in each ' +
          'focus area. Answer questions about the Target Lap from them (never say you have no Target Lap data when ' +
          'the facts give it), and compare the driver with it when they ask how far off it they are.'
        : '') +
      varietyRule(
        ownReplies,
        'You said this to the driver on the radio in the last few minutes. When they ask the same thing again, give the ' +
          'new number or what has changed, in new words.'
      ) +
      (input.coaching?.briefing || input.coaching?.recent ? RADIO_RECALL : '') +
      driverInstructionsRule(input.instructions) +
      memoryRule(input.memory ?? '') +
      aiLanguageRule(input.language ?? DEFAULT_LANGUAGE),
    responseFormat: replySchema,
  });

  // The conversation so far: the radio of the last few minutes, without what was just said (it's last in the list)
  const radio = (input.snapshot?.radio ?? []).slice(0, -1).slice(-6);
  const content = [
    ...(input.memory?.trim() ? [input.memory.trim(), ''] : []),
    'Live facts:',
    ...engineerFacts(input.snapshot, units),
    ...targetLapFacts(input.targetLap, units, input.snapshot?.update.bestLapTime ?? null),
    ...(input.weather !== undefined ? ['', 'Track conditions and tires:', ...weatherFacts(input.weather, units === 'metric' ? 'metric' : 'standard')] : []),
    '',
    measured
      ? `Laps uploaded this session, oldest first: ${measured.laps
          .map((lap) => `lap ${lap.lapNumber} ${formatSeconds(lap.lapSeconds)}${lap.incidents ? ` (${lap.incidents}x)` : ''}${lap.offTrack ? ' (off track)' : ''}`)
          .join('; ')}.` +
        (hasAreas
          ? ` The Debrief Coach tools have them measured in the focus areas, the only parts of the track measured: ${measured.session!.areas
              .map((area) => describeAreaTurns(area.name))
              .join(', ')}.`
          : ' This track has no focus areas in Track Data, so no corner is measured.')
      : 'No laps uploaded this session yet, so there is no focus area analysis.',
    ...(measured?.tires?.cold && input.snapshot?.update.onTrack ? [tireWarmupFact(measured.tires, units)] : []),
    ...coachingFacts(input.coaching?.briefing, input.coaching?.recent),
    radio.length
      ? `Said on the radio in the last few minutes, oldest first:\n${radio.map((r) => `${r.from === 'driver' ? 'Driver' : 'You'}: "${r.text}"`).join('\n')}`
      : '',
    '',
    `The driver says: "${input.said}"`,
  ]
    .filter((line, i, all) => line !== '' || all[i - 1] !== '')
    .join('\n');

  const ask = async (messages: { role: 'user' | 'assistant'; content: string }[]) => {
    const result = await agent.invoke({ messages }, { recursionLimit: 12 });
    return { response: result.structuredResponse as z.infer<typeof replySchema>, messages: result.messages };
  };
  const first = await ask([{ role: 'user', content }]);
  const toolNames = new Set(tools.map((t) => t.name));
  const steps = first.messages.flatMap((message) =>
    'tool_calls' in message && Array.isArray(message.tool_calls)
      ? message.tool_calls.filter((call) => toolNames.has(call.name)).map((call) => call.name)
      : []
  );
  // The Setup Engineer (src/lib/setupEngineer.ts) answers questions about the car's setup and handling
  if (first.response.setupQuestion) return { reply: null, steps, setupQuestion: true, strategyQuestion: false };
  // The Race Strategist (src/lib/raceStrategist.ts) answers questions about pit strategy and fuel
  if (first.response.strategyQuestion) return { reply: null, steps, setupQuestion: false, strategyQuestion: true };
  if (!first.response.needsReply || !first.response.reply.trim()) return { reply: null, steps, setupQuestion: false, strategyQuestion: false };
  try {
    const check = await languageCheck(input.language ?? DEFAULT_LANGUAGE, [
      ...namesIn(input.snapshot),
      ...(measured?.session?.areas.map((area) => area.name) ?? []),
      ...(expert ? [expert.header.expertDriver] : []),
    ]);
    let answer = first.response.reply.trim();
    // Much the same as something said a moment ago: one rewrite in other words
    if (repeatsAny(answer, ownReplies)) {
      const again = await ask([
        { role: 'user', content },
        { role: 'assistant', content: answer },
        { role: 'user', content: VARIETY_FEEDBACK },
      ]).catch(() => null);
      if (again?.response.needsReply && again.response.reply.trim()) answer = again.response.reply.trim();
    }
    const reply = await checkedAnswer(
      answer,
      async (feedback) => {
        const again = await ask([
          { role: 'user', content },
          { role: 'assistant', content: answer },
          { role: 'user', content: feedback },
        ]);
        return again.response.reply;
      },
      check
    );
    // brake figures unhedged and rounded (brakeFigures.ts); brake bias is left as it is
    return { reply: roundedBrakeFigures(reply).slice(0, MAX_REPLY_CHARS), steps, setupQuestion: false, strategyQuestion: false };
  } catch {
    // only said where on the track things happen: better silent
    return { reply: null, steps, setupQuestion: false, strategyQuestion: false };
  }
}
