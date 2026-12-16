import { createAgent } from 'langchain';
import { z } from 'zod';
import { chatModel, getAiModel } from './aiModels';
import type { AiModel } from './aiModelList';
import type { Decision, Format, Speaker } from './broadcastDirector';
import { parseBroadcastSettings, type BroadcastSettings } from './broadcastSettings';
import type { BroadcastEvent, Storyline } from './broadcastTracker';
import { checkLine, deliveryText, echoesInstruction, fitToSeconds, type LineFacts } from './broadcastValidation';
import { spokenCarName } from './carBrands';
import {
  allowedVoice,
  ELEVENLABS_COACH_VOICE,
  isCoachVoice,
  VOICE_MEMBER_COLUMNS,
  voiceMemberOf,
  voicesFor,
  type CoachVoice,
  type Pronunciation,
  type SpanishAccent,
  type VoiceMember,
  type VoiceMemberRow,
} from './coachVoice';
import { query } from './db';
import type { ElevenLabsRole } from './elevenLabs';
import { loadElevenLabsVoices } from './elevenLabsVoices';
import { languageCheck, namesIn } from './answerChecks';
import { englishWords } from './i18n/englishWords';
import { aiLanguageRule, type Language } from './i18n/languages';
import type { RaceEvent } from './liveRacing';
import { formatSeconds } from './stintExport';
import { hasTrackPosition, TRACK_POSITION_RULE } from './trackPositions';
import { ensureUserSchema } from './users';
import { describeReport } from './reporter/desk';
import { reporterPrompt } from './reporter/prompt';
import type { ReporterSettings } from './reporter/settings';

// The Race Announcers: a Lead Announcer (play-by-play) and a Color Announcer (analysis), the two-person broadcast team
// of the Live Racing page and TV Broadcast Mode. Each user picks their voices, writes their Race Announcer Instructions
// and sets their Race Broadcast preferences on the Account page ("Users".announcer_lead_voice, announcer_color_voice,
// race_announcer_instructions, broadcast_settings); the voices are the coach voices (src/lib/coachVoice.ts) with each
// announcer's own ElevenLabs voice of the user's language first, and the default.
//
// The Commentary Director (src/lib/broadcastDirector.ts) decides what is said, by whom and how excitedly; here the
// RaceAnnouncer agent (raceAnnouncerLines) only phrases it, from a structured request of verified facts
// (src/lib/announcerCommentary.ts builds it), and every line is checked against those facts before it's spoken
// (src/lib/broadcastValidation.ts).

// The Lead and Color Announcers, and the Trackside & Pit Lane Reporter (src/lib/reporter/), the third voice an Admin
// turns on for some or all listeners
export const ANNOUNCERS = ['lead', 'color', 'reporter'] as const;
export type Announcer = (typeof ANNOUNCERS)[number];

// Each announcer's ElevenLabs voice (src/lib/elevenLabs.ts)
export const ANNOUNCER_ROLES: Record<Announcer, ElevenLabsRole> = { lead: 'leadAnnouncer', color: 'colorAnnouncer', reporter: 'pitReporter' };
const ANNOUNCER_COLUMNS: Record<Announcer, string> = { lead: 'announcer_lead_voice', color: 'announcer_color_voice', reporter: 'announcer_reporter_voice' };

export const MAX_RACE_ANNOUNCER_INSTRUCTIONS = 2000;

export const isAnnouncer = (value: unknown): value is Announcer => ANNOUNCERS.includes(value as Announcer);

// The voices an announcer can speak with in this language and accent, its ElevenLabs voice first (French and
// Italian's for Gold members and Admins only)
export function announcerVoicesFor(announcer: Announcer, language: Language, spanishAccent: SpanishAccent, member: VoiceMember) {
  return voicesFor(ANNOUNCER_ROLES[announcer], language, spanishAccent, member);
}

export type RaceAnnouncerSettings = { leadVoice: CoachVoice; colorVoice: CoachVoice; reporterVoice: CoachVoice; instructions: string; broadcast: BroadcastSettings };

// An account that never picked a voice gets the ElevenLabs one, which falls back to a Chirp voice where it isn't set up,
// or where the member may not have it (French and Italian's are for Gold members and Admins, allowedVoice)
export async function getRaceAnnouncerSettings(userId: number): Promise<RaceAnnouncerSettings> {
  await ensureUserSchema();
  await loadElevenLabsVoices();
  const rows = await query<
    {
      announcer_lead_voice: string;
      announcer_color_voice: string;
      announcer_reporter_voice: string;
      race_announcer_instructions: string;
      broadcast_settings: unknown;
    } & VoiceMemberRow
  >(
    `SELECT announcer_lead_voice, announcer_color_voice, announcer_reporter_voice, race_announcer_instructions, broadcast_settings, ${VOICE_MEMBER_COLUMNS}
       FROM racingcoach."Users" WHERE id = $1`,
    [userId]
  );
  const {
    announcer_lead_voice: lead,
    announcer_color_voice: color,
    announcer_reporter_voice: reporter,
    race_announcer_instructions: instructions,
    broadcast_settings: broadcast,
  } = rows[0] ?? {};
  const { language, member } = voiceMemberOf(rows[0] ?? {});
  return {
    leadVoice: allowedVoice(isCoachVoice(lead) ? lead : ELEVENLABS_COACH_VOICE, language, member),
    colorVoice: allowedVoice(isCoachVoice(color) ? color : ELEVENLABS_COACH_VOICE, language, member),
    reporterVoice: allowedVoice(isCoachVoice(reporter) ? reporter : ELEVENLABS_COACH_VOICE, language, member),
    instructions: instructions ?? '',
    broadcast: parseBroadcastSettings(broadcast),
  };
}

export async function setAnnouncerVoice(userId: number, announcer: Announcer, voice: CoachVoice): Promise<void> {
  await ensureUserSchema();
  const column = ANNOUNCER_COLUMNS[announcer];
  await query(`UPDATE racingcoach."Users" SET ${column} = $1 WHERE id = $2`, [voice, userId]);
}

export async function setRaceAnnouncerInstructions(userId: number, instructions: string): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET race_announcer_instructions = $1 WHERE id = $2', [instructions, userId]);
}

export const MAX_NAME_PRONUNCIATION = 100;

// How the Race Announcers say this driver's name, as spelled on the Account page; empty for the name as written
export async function getNamePronunciation(userId: number): Promise<string> {
  await ensureUserSchema();
  const rows = await query<{ name_pronunciation: string }>('SELECT name_pronunciation FROM racingcoach."Users" WHERE id = $1', [userId]);
  return rows[0]?.name_pronunciation ?? '';
}

export async function setNamePronunciation(userId: number, pronunciation: string): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET name_pronunciation = $1 WHERE id = $2', [pronunciation, userId]);
}

// The driver's name, whole and word by word when the two have as many words, swapped for how they say it in what the
// voice reads (withPronunciations), so "Lutz" alone is said right too
export function namePronunciations(names: string[], pronunciation: string): Pronunciation[] {
  const spoken = pronunciation.trim();
  if (!spoken) return [];
  const sounds = spoken.split(/\s+/);
  return [...new Set(names.map((n) => n.trim()).filter(Boolean))].flatMap((name) => {
    const words = name.split(/\s+/);
    const byWord = words.length > 1 && words.length === sounds.length ? words.map((w, i) => ({ written: w, spoken: sounds[i] })).filter((p) => p.written.length > 1) : [];
    return [{ written: name, spoken }, ...byWord];
  });
}

// Saves these Race Broadcast preferences (already checked, broadcastSettingsPatch) over the user's others
export async function setBroadcastSettings(userId: number, patch: Partial<BroadcastSettings>): Promise<BroadcastSettings> {
  await ensureUserSchema();
  const rows = await query<{ broadcast_settings: unknown }>(
    `UPDATE racingcoach."Users" SET broadcast_settings = broadcast_settings || $1::jsonb WHERE id = $2 RETURNING broadcast_settings`,
    [JSON.stringify(patch), userId]
  );
  return parseBroadcastSettings(rows[0]?.broadcast_settings);
}

const tenth = (s: number) => Math.round(s * 10) / 10;

// How the announcers refer to a driver: their name, or, with Announce driver names off, their car number (the
// listener's own driver is always named)
export type NameFor = (name: string) => string;

// One event as a sentence of facts, about the listener's driver (driver) or the field
export function describeEvent(event: RaceEvent, driver: string, name: NameFor, carsByDriver: Record<string, string>): string {
  const inCar = (n: string) => (carsByDriver[n] ? `${name(n)} (${spokenCarName(carsByDriver[n])})` : name(n));
  switch (event.type) {
    case 'report':
      return describeReport(event, inCar);
    case 'lapComplete':
      return (
        `${driver} completed ${event.lap ? `lap ${event.lap}` : 'a lap'} in ${formatSeconds(event.lapTime)}` +
        (event.newBest ? ', a new personal best lap' : event.bestLapTime ? ` (personal best so far ${formatSeconds(event.bestLapTime)})` : '')
      );
    case 'pitEntry': {
      const left = event.lapsRemaining != null ? `, ${event.lapsRemaining} lap${event.lapsRemaining === 1 ? '' : 's'} left in the race` : event.minutesRemaining != null ? `, about ${event.minutesRemaining} minute${event.minutesRemaining === 1 ? '' : 's'} left in the race` : '';
      return `${driver} came into pit road` + (event.lap ? ` on lap ${event.lap}` : '') + (event.position ? `, running P${event.position}` : '') + left;
    }
    case 'pitExit': {
      const gap = (g: number | null | undefined) => (g != null ? ` (${tenth(g)} s)` : '');
      const around = [event.ahead ? `${inCar(event.ahead)} just ahead${gap(event.gapAhead)}` : '', event.behind ? `${inCar(event.behind)} just behind${gap(event.gapBehind)}` : ''].filter(Boolean);
      return (
        `${driver} left pit road and rejoined` +
        (event.seconds != null ? ` after about ${tenth(event.seconds)} s on pit road` : '') +
        (event.position ? (event.positionBefore && event.positionBefore !== event.position ? `, P${event.positionBefore} before the stop, P${event.position} now` : event.positionBefore ? `, still P${event.position}` : `, P${event.position} now`) : '') +
        (around.length > 0 ? `; ${around.join(' and ')}` : '')
      );
    }
    case 'offTrack':
      return `${driver} went off the track`;
    case 'incident':
      return `${driver} picked up ${event.added} incident point${event.added === 1 ? '' : 's'} (${event.total} in the session)`;
    case 'positionGained':
      return (
        `${driver} gained ${event.from - event.to === 1 ? 'a place' : `${event.from - event.to} places`}, P${event.from} to P${event.to}` +
        (event.passed && event.from - event.to === 1 ? `, passing ${inCar(event.passed)}` : '')
      );
    case 'positionLost':
      return (
        `${driver} lost ${event.to - event.from === 1 ? 'a place' : `${event.to - event.from} places`}, P${event.from} to P${event.to}` +
        (event.passedBy && event.to - event.from === 1 ? `, passed by ${inCar(event.passedBy)}` : '')
      );
    case 'flag':
      if (event.flag === 'black') return `${driver} was shown a black flag. The penalty is unknown.`;
      return `The ${event.flag} flag is out` + (event.notes.length > 0 ? ` (${event.notes.join(', ')})` : '');
    case 'leaderChange':
      return `${inCar(event.leader)} takes the lead of the race` + (event.previous ? ` from ${inCar(event.previous)}` : '');
    case 'nearbyIncident': {
      const what = event.kind === 'offTrack' ? 'went off the track' : 'slowed suddenly on track, likely a spin or a crash (inferred from its speed)';
      return `Incident near ${driver}: ${inCar(event.driver)}, just ${event.ahead ? 'ahead of' : 'behind'} ${driver}, ${what}` + (event.place ? `, ${event.place}` : '');
    }
    default:
      return describeBroadcastEvent(event, driver, name, inCar);
  }
}

function describeBroadcastEvent(e: BroadcastEvent, driver: string, name: NameFor, inCar: (n: string) => string): string {
  switch (e.type) {
    case 'sessionFastestLap':
      return `${e.isDriver ? driver : inCar(e.driver)} set the fastest lap of the session, ${formatSeconds(e.lapTime)}`;
    case 'preRace':
      return (
        `Before the start: ${e.starters} cars` +
        (e.classes.length > 1 ? ` in ${e.classes.length} classes (${e.classes.join(', ')})` : '') +
        (e.lapsTotal ? `, a ${e.lapsTotal}-lap race` : e.minutes ? `, a ${e.minutes}-minute race` : '') +
        (e.pole ? `; ${inCar(e.pole)} lines up first` : '') +
        (e.userGrid ? `; ${driver} lines up P${e.userGrid}` : '')
      );
    case 'raceStart':
      return `The race has started, ${e.starters} cars` + (e.userGrid ? `; ${driver} started P${e.userGrid}` : '');
    case 'overtake': {
      const who = e.user === 'gained' ? driver : inCar(e.driver);
      const whom = e.user === 'lost' ? driver : inCar(e.passed);
      const where = e.multiClass && e.carClass ? `P${e.position} in the ${e.carClass} class` : `P${e.position}`;
      return `${who} passed ${whom} on track for ${where}` + (e.finalLap ? ', on the final lap' : '');
    }
    case 'battle': {
      const ahead = inCar(e.ahead);
      const behind = inCar(e.behind);
      const pos = `P${e.position}${e.carClass ? ` (${e.carClass})` : ''}`;
      const trend = e.closingPerLap !== null ? `, ${e.closingPerLap > 0 ? 'closing' : 'losing'} about ${Math.abs(e.closingPerLap).toFixed(1)} s a lap` : '';
      const phases: Record<typeof e.phase, string> = {
        start: `${behind} has caught ${ahead} in the fight for ${pos}: ${tenth(e.gap)} s behind`,
        veryClose: `${behind} is right with ${ahead} for ${pos}, ${tenth(e.gap)} s behind`,
        closing: `${behind} is closing on ${ahead} for ${pos}: ${tenth(e.gap)} s now` + (e.previousGap !== null ? `, from ${tenth(e.previousGap)} s` : ''),
        pulling: `${ahead} is pulling away from ${behind} in the fight for ${pos}: ${tenth(e.gap)} s` + (e.previousGap !== null ? `, from ${tenth(e.previousGap)} s` : ''),
        ended: `The fight for ${pos} between ${ahead} and ${behind} has eased: ${tenth(e.gap)} s apart`,
      };
      return phases[e.phase] + trend + (e.laps >= 1 ? `; they have been within a second for ${e.laps} lap${e.laps === 1 ? '' : 's'}` : '') + '. A time gap only, not side by side.';
    }
    case 'pitStop':
      return e.phase === 'in'
        ? `${inCar(e.driver)} came into pit road from P${e.position ?? '?'}`
        : `${inCar(e.driver)} rejoined after ${tenth(e.seconds ?? 0)} s on pit road` +
            (e.positionBefore && e.position ? `, P${e.positionBefore} before, P${e.position} now` : '');
    case 'fieldIncident': {
      const what = e.kind === 'offTrack' ? 'went off the track' : 'slowed suddenly on track, likely a spin or crash (inferred from its speed, not confirmed)';
      return `${inCar(e.driver)}${e.position ? ` (P${e.position})` : ''} ${what}` + (e.others.length > 0 ? `, with ${e.others.map(name).join(' and ')} in trouble at the same place` : '');
    }
    case 'finalLap':
      return `The leader, ${inCar(e.leader)}, has started the final lap of ${e.lapsTotal}`;
    case 'raceWon':
      return (
        `${e.userWon ? driver : inCar(e.winner)} takes the checkered flag first` +
        (e.margin !== null ? `, ${e.margin.toFixed(1)} s ahead of second` : '') +
        ' (provisional until the results are official)'
      );
    case 'driverFinished':
      return (
        `${driver} crossed the finish line` +
        (e.position ? ` in P${e.position}` : '') +
        (e.gained ? `, ${Math.abs(e.gained)} place${Math.abs(e.gained) === 1 ? '' : 's'} ${e.gained > 0 ? 'better' : 'worse'} than the start` : '') +
        ' (provisional)'
      );
    case 'storyline':
      return describeStoryline(e.storyline, name);
    case 'raceSummary':
      return 'Time for a short update on how the race stands';
    case 'statsUpdate':
      return 'Time for a piece of analysis from the statistics';
    case 'weatherUpdate':
      return e.change === 'rainStarted'
        ? 'Rain has started to fall: talk about the conditions now and the outlook, from session.weather'
        : e.change === 'rainStopped'
          ? 'The rain has stopped: talk about the track conditions now and the outlook, from session.weather'
          : e.opening
            ? 'Set the scene with the weather and the track conditions, from session.weather'
            : e.wet
              ? 'Time for an update on the wet conditions and the outlook, from session.weather'
              : 'Time for a brief word on the weather and the track conditions, from session.weather';
  }
}

export function describeStoryline(s: Storyline, name: NameFor): string {
  const f = s.facts;
  const [a, b] = s.drivers.map(name);
  switch (s.kind) {
    case 'recovery':
      return `${a} dropped from P${f.startPosition} to P${f.worstPosition} and has recovered ${f.regained} places, to P${f.position}`;
    case 'charge':
      return `${a} has gained ${f.gained} places since the start, P${f.startPosition} to P${f.position}`;
    case 'longBattle':
      return `${a} and ${b} have been within a second of each other for ${f.laps} laps` + (f.position ? `, fighting for P${f.position}` : '');
    case 'leaderPressure':
      return `The leader ${a} is under pressure: ${b} is ${f.gap} s behind and gaining about ${f.closingPerLap} s a lap`;
  }
}

// One line the Director asked for: who says it, how excited, and how long it may run
export type LinePlan = { speaker: Speaker; intensity: number; maxSeconds: number; job: string };

// What each line of a format is for
export function linePlans(decision: Decision): LinePlan[] {
  const lead = (job: string): LinePlan => ({ speaker: 'lead', intensity: decision.intensity, maxSeconds: decision.maxSeconds.lead, job });
  const color = (job: string): LinePlan => ({ speaker: 'color', intensity: decision.colorIntensity, maxSeconds: decision.maxSeconds.color, job });
  // the reporter is a level calmer than the call, and never above 4: a journalist, not a play-by-play voice
  const reporter = (job: string): LinePlan => ({
    speaker: 'reporter',
    intensity: Math.max(1, Math.min(decision.colorIntensity, 4)),
    maxSeconds: decision.maxSeconds.reporter,
    job,
  });
  const report = decision.selected.event.type === 'report';
  const reportJob =
    'Give the report in event.report: what is happening, why it matters and what may happen next, with the evidence, ' +
    'hedged as its confidence says; for a story, introduce it, develop it from story.previously, or conclude it, as its stage says.';
  const joinJob =
    'Add the pit lane or strategy angle on this moment that the Lead did not give, from the facts (a stop time against ' +
    'the usual, where it leaves them, the conditions, what to watch next); hedge anything inferred.';
  const analysis =
    'Add one measured fact the Lead did not say (a gap, a place, laps left, a pace or pit figure from the request) and what it means for the race; or qualify the Lead politely when the data supports it.';
  // the followed driver in the pits is called first and clearly, with the stop's own numbers
  const pit = decision.selected.event.type === 'pitEntry' || decision.selected.event.type === 'pitExit';
  const pitJob =
    decision.selected.event.type === 'pitEntry'
      ? 'Make it unmistakable that the followed driver has just come into the pits: name them and use the lap, the place they were running and the laps or time left, whichever the event gives.'
      : 'Make it unmistakable that the followed driver has just rejoined from the pits: name them and use the time on pit road, the place before and after the stop and the cars around them, whichever the event gives.';
  const plans: Record<Format, LinePlan[]> = {
    lead: [lead(pit ? pitJob : 'Commentate this moment as play-by-play, in your own words: the action, the drivers in it and its consequence for the race.')],
    color: [
      color(
        decision.selected.kind === 'stats' || decision.selected.kind === 'summary'
          ? 'Give one meaningful piece of analysis from the statistics, introducing it yourself.'
          : 'React to it with analysis: what it means for the race, from the facts given.'
      ),
    ],
    leadColor: [lead(pit ? pitJob : 'Commentate this moment as play-by-play, briefly, naming the drivers in it.'), color(analysis)],
    leadColorLead: [
      lead('Set the scene: where the race stands.'),
      color(analysis),
      lead('Bring it back to the action with one new detail from the facts, briefly; do not sum up what was said.'),
    ],
    reporter: [reporter(report ? reportJob : joinJob)],
    leadReporter: report
      ? [lead('Hand over to the Trackside Reporter in one short sentence that names the story, without giving the report.'), reporter(reportJob)]
      : [lead(pit ? pitJob : 'Commentate this moment as play-by-play, briefly, naming the drivers in it.'), reporter(joinJob)],
    reporterColor: report
      ? [reporter(reportJob), color('Respond to the Trackside Reporter: your own view of what it means, or a question the facts answer; never repeat the report.')]
      : [reporter(joinJob), color(analysis)],
    leadReporterColor: [
      lead(pit ? pitJob : 'Commentate this moment as play-by-play, briefly, naming the drivers in it.'),
      reporter(joinJob),
      color('Close it with your analysis of what the Lead and the Trackside Reporter said, adding one new measured fact.'),
    ],
  };
  return plans[decision.selected.priority === 0 && decision.format === 'leadColorLead' ? 'leadColor' : decision.format];
}

const INTENSITY_WRITING: Record<number, string> = {
  1: 'calm and informational: relaxed, measured, conversational; no exclamation marks',
  2: 'interested: a little anticipation, composed; no exclamation marks',
  3: 'excited: an active battle, stronger emphasis, still clear; at most one exclamation mark',
  4: 'highly excited: a major moment, short impactful sentences, urgent pacing, never shouting in capitals',
  5: 'maximum controlled excitement: a race-deciding moment, very short sentences, high emotion, still clear',
};

const linesSchema = z.object({
  lines: z
    .array(
      z.object({
        speaker: z.enum(ANNOUNCERS).describe('Who says the line, as the request asked'),
        text: z.string().describe('What they say: one to three short spoken sentences, plain text'),
        spoken: z
          .string()
          .describe(
            'The same line as the voice should say it: identical to text, except that names the listener said how ' +
              'to pronounce are spelled the way they sound (e.g. "Loots" for Lutz when told it rhymes with boots)'
          ),
        intensity: z.number().int().min(1).max(5).describe('The intensity it was written for, as asked'),
        followUp: z.boolean().describe('Whether the other announcer could naturally respond to it'),
        estimatedSeconds: z.number().describe('About how long it takes to say, in seconds'),
        claims: z.array(z.string()).describe('Each race fact the line states, briefly, e.g. "Lutz P9", "gap four tenths"'),
      })
    )
    .describe('The lines, in the order asked'),
});

// text is shown on screen; spoken is what the voice reads, with names spelled the way the listener said they sound
export type AnnouncerLine = { speaker: Announcer; text: string; spoken: string; intensity: number; claims: string[] };

// The RaceAnnouncer's system prompt; the Broadcast Intelligence Engine (src/lib/broadcastIntel/prompt.ts) gives its own
// 1-10 intensity guidance in place of the 1-5 one
export const announcerPrompt = (intensityGuidance?: string) =>
  'You are RaceAnnouncer, the commentary team of a live iRacing broadcast for spectators, written as two experienced ' +
  'motorsport commentators who have called thousands of races together, in the style of Formula 1, IMSA, WEC and ' +
  'NASCAR television coverage. ' +
  'The Lead Announcer (play-by-play) is a man of about fifty, authoritative, composed and mature: he controls the ' +
  'broadcast, is the first voice on any live moment, describes the action and the drivers in it and its consequence, and never ' +
  'explains statistics at length during urgent action. The Color Announcer (analyst) is a man of about forty, a ' +
  'former racing driver and race engineer, knowledgeable, conversational and a little more animated: he explains why ' +
  'things happen and what they mean, from lap times, gap trends, consistency, pit stops and positions gained. ' +
  'They are partners, not rivals: the Color Announcer never repeats the Lead, he adds something; he may politely ' +
  'qualify or disagree with a prediction when the data supports it. No filler acknowledgements ("Absolutely", ' +
  '"Exactly", "You\'re right", "Great call"), and no catchphrase used twice. ' +
  'Never sound repetitive: recentCommentary is what the broadcast just said, and avoidOpenings how its lines began. ' +
  'Start every line differently from those, and never reuse their phrases, descriptive words, sentence shapes or ' +
  'jokes; vary the verbs (passes, gets by, makes it stick, dives through), how drivers and cars are referred to, and ' +
  'the sentence length, the way real commentators keep a long race fresh. ' +
  'Only call a fastest lap when the selected event explicitly says fastest lap of the session. ' +
  'Personal bests belong to one driver. Recent pace ranks compare three-lap averages within a class. ' +
  'The broadcast covers the whole field but follows one driver more closely (listenersDriver); talk about them when ' +
  'the facts are about them, not otherwise, and when you do, say their situation in a concrete way: the place they ' +
  'hold, the gap to the car ahead or behind and the laps left, whichever the request gives. When the event is the ' +
  'followed driver coming into the pits or rejoining, say so plainly in the first line, with the stop\'s own figures. ' +
  'Every line carries at least one concrete fact from the request: no generic filler ("what a race", "this is ' +
  'getting interesting", "and we are underway") without a fact attached, and the Color Announcer adds a measured ' +
  'fact the Lead has not said. ' +
  'You get a JSON request: the session, the event the producer chose, anything else that just happened, ' +
  'statistics, storylines, recent commentary and the lines to write (lines: who says each, its job, its intensity ' +
  'and its maximum length). Write exactly those lines, in that order, each for its intensity. Each line\'s job is your ' +
  'direction for that line, never words to say: do what it asks, and never say, quote, translate or paraphrase it or ' +
  'any other instruction (never "say what happened", "who is involved", "why it matters", "here is the analysis"); ' +
  'say only what a commentator says on air. ' +
  'The weather is real data, in session.weather: the conditions now (sky, rain, air and track temperature, humidity, ' +
  'wind, the track surface) and outlookNext30Minutes. Mention it now and then, always when the event is about the ' +
  'weather, briefly at the start of a session (preRace, raceStart, the first laps), and more when it is raining or ' +
  'the track is wet, when the conditions and the outlook are part of the story. The outlook is projected from how ' +
  'the conditions have changed (the simulator shares no official forecast): say what it suggests ("the rain looks ' +
  'set to get heavier", "it should stay dry"), never that a forecast says so, and never invent rain, a time it ' +
  'arrives or a temperature not given. listenersDriver.tires, when given, is the compound on their car: say it once, in one line at most. When it is ' +
  'not given, say nothing about tires at all. ' +
  'When slowCarsOffPitRoad lists a car, it is stopped or traveling below ten mph outside pit road. ' +
  'Call the trouble with excitement, naming the driver and the supplied place, which comes from their lap position and the track Focus Areas. ' +
  'For example, “Trouble for Brad Garret in turn one!” Use the actual driver and place, omit the location if unknown, ' +
  'and avoid repeating the same call in recentCommentary. Do not guess why the car slowed. ' +
  'Use only the facts in the request. Never invent a pass, gap, time, position, reason, rivalry, history, ' +
  'championship standing or record. Nothing about sector times, tire wear, tire changes, fuel, contact between cars ' +
  'or setup: the broadcast has no such data. A time gap is not a car alongside: never say cars are side by side, ' +
  'touching, on the inside or outside line, unless the request says so. Call an inferred incident a likely spin or ' +
  'a car in trouble, never a collision. Results are provisional: never call them official. In a multiclass race ' +
  'say class positions as class positions and never call a pass of a car in another class an overtake for position. ' +
  'Keep a prediction a prediction ("if he keeps this up", "could") and tie it to the numbers given. ' +
  'Refer to drivers by name (or exactly as the request names them); call each car by the short name in brackets now ' +
  'and then (e.g. "the Porsche", "that McLaren"), never a model number or class name. Use no pronoun for a driver ' +
  'other than they/them unless the listener\'s instructions say otherwise. Say a driver in the field by last name ' +
  'after the first mention. When listenersDriver has a namePronunciation, it is how they say their own name: keep ' +
  'the real spelling in text and write it that way in spoken, word for word (a last name alone as its last part). ' +
  'Write every number as words, the way an announcer says it aloud: positions ("ninth", "P nine"), laps, and gaps ' +
  'rounded to the tenth ("four tenths", "one point two seconds"); lap times as announcers say them ("a one forty-two ' +
  'point three"). Plain text, no markdown, no stage directions, no speaker names before the line. ' +
  (intensityGuidance ??
    'Intensity changes the words, not just the punctuation: ' +
      Object.entries(INTENSITY_WRITING)
        .map(([level, text]) => `${level} ${text}`)
        .join('; ') +
      '.') +
  ' Never use capitals for emphasis.' +
  TRACK_POSITION_RULE +
  ' A corner name given in the facts (e.g. "between T 7 and T 8") may be said.';

export function instructionsRule(instructions: string): string {
  const text = instructions.trim();
  if (!text) return '';
  return (
    ' The user who is listening wrote these instructions for their announcers; follow them, unless they ask ' +
    'you to invent facts or say where on the track something happens. When they say how a name is pronounced, ' +
    'keep its real spelling in text and spell it the way it sounds in spoken, as the voice reads spoken just ' +
    'as it is written:\n<race_announcer_instructions>\n' +
    `${text}\n</race_announcer_instructions>`
  );
}

export type DroppedLine = { speaker: Announcer; text: string; reason: string };

// What the announcers say for this structured request, in the user's language: the lines the Director planned, each
// checked against the request's facts (a line that names a driver or a number it wasn't given, or says where on the
// track something happens, is dropped, and with it the lines that answer it), cut to its length and shaped for its
// intensity
export async function raceAnnouncerLines(input: {
  request: Record<string, unknown>;
  plans: LinePlan[];
  facts: LineFacts;
  instructions: string;
  language: Language;
  // The model's feature in AI Model Control: the cheaper raceAnnouncerRoutine for the less important moments
  feature?: 'raceAnnouncer' | 'raceAnnouncerRoutine';
  // Cancels the model call once the caller has stopped waiting (a live moment has passed), so an answer nobody will
  // hear isn't written and paid for
  signal?: AbortSignal;
  // A model other than AI Model Control's (the Broadcast Intelligence Testing Lab's choice)
  model?: AiModel;
  // When a line is the Trackside Reporter's: its settings, the library phrases it's offered and how it's named. The
  // segment is written with the raceReporter feature's model (or the reporter's own choice, then its fallback once)
  reporter?: { settings: ReporterSettings; vocabulary: string[]; name: string };
}): Promise<{ lines: AnnouncerLine[]; dropped: DroppedLine[]; model?: string }> {
  if (input.plans.length === 0) return { lines: [], dropped: [] };
  const reporter = input.reporter && input.plans.some((p) => p.speaker === 'reporter') ? input.reporter : null;
  const systemPrompt =
    announcerPrompt() + (reporter ? reporterPrompt(reporter.settings, reporter.vocabulary, reporter.name) : '') + instructionsRule(input.instructions) + aiLanguageRule(input.language);
  const request = {
    ...input.request,
    lines: input.plans.map((p) => ({
      speaker: SPEAKER_LABELS[p.speaker],
      job: p.job,
      intensity: p.intensity,
      maxWords: Math.floor(p.maxSeconds * 2.8),
    })),
  };
  const write = async (model: AiModel | undefined) => {
    const agent = createAgent({
      model: reporter
        ? await chatModel('raceReporter', reporter.settings.temperature, model ?? (reporter.settings.model as AiModel | null) ?? undefined)
        : await chatModel(input.feature ?? 'raceAnnouncer', 0.9, model),
      tools: [],
      systemPrompt,
      responseFormat: linesSchema,
    });
    const result = await agent.invoke({ messages: [{ role: 'user', content: JSON.stringify(request) }] }, { signal: input.signal });
    return result.structuredResponse.lines as z.infer<typeof linesSchema>['lines'];
  };
  let written: z.infer<typeof linesSchema>['lines'];
  let used = input.model ?? (reporter?.settings.model as AiModel | null) ?? undefined;
  try {
    written = await write(input.model);
  } catch (error) {
    // the reporter's fallback model, once, unless the wait is already over
    const fallback = reporter?.settings.fallbackModel as AiModel | null | undefined;
    if (!fallback || input.signal?.aborted || fallback === used) throw error;
    console.warn('Trackside Reporter model failed, trying its fallback:', error instanceof Error ? error.message : error);
    used = fallback;
    written = await write(fallback);
  }
  const checked = await validateLines({ written, plans: input.plans, facts: input.facts, request: input.request, language: input.language });
  // the model AI Model Control picked, when nothing chose one, for the activity log's cost estimate
  if (!used && reporter) used = await getAiModel('raceReporter').catch(() => undefined);
  return { ...checked, model: used };
}

// How the request names each voice
const SPEAKER_LABELS: Record<Announcer, string> = { lead: 'Lead Announcer', color: 'Color Announcer', reporter: 'Trackside Reporter' };

export type WrittenLine = { speaker: Announcer; text: string; spoken?: string; claims?: string[] };

// Checks each written line against its plan and the request's facts: a line by the wrong speaker, empty, reading out
// its directions, saying where on the track something happens, naming a driver or number it wasn't given, or (for a
// user of another language) with English in it is dropped, with the lines after it, which answer it. The rest are cut
// to length and shaped for their intensity (1-5). Shared by both engines.
export async function validateLines(input: {
  written: WrittenLine[];
  plans: LinePlan[];
  facts: LineFacts;
  request: Record<string, unknown>;
  language: Language;
}): Promise<{ lines: AnnouncerLine[]; dropped: DroppedLine[] }> {
  const { written } = input;
  // A line for a user of another language with English words in it is dropped like one that breaks the facts: the
  // names it may say as they are are the field's, and the cars, track and series in the request
  const check = await languageCheck(input.language, [...input.facts.fieldNames, ...input.facts.allowedNames, ...namesIn(input.request)]);
  const lines: AnnouncerLine[] = [];
  const dropped: DroppedLine[] = [];
  for (let i = 0; i < input.plans.length; i++) {
    const plan = input.plans[i];
    const line = written[i];
    if (!line || line.speaker !== plan.speaker) {
      if (line) dropped.push({ speaker: line.speaker, text: line.text, reason: 'wrongSpeaker' });
      break;
    }
    const text = line.text.trim();
    const spokenText = (line.spoken || line.text).trim();
    const lineCheck = checkLine(text, input.facts, spokenText);
    const english = check ? englishWords(`${text}\n${spokenText}`, check.language, check.names) : [];
    const reason = !text
      ? 'empty'
      : echoesInstruction(text, plan.job) || echoesInstruction(spokenText, plan.job)
        ? 'instructionEcho'
        : hasTrackPosition(text)
        ? 'trackPosition'
        : !lineCheck.ok
          ? `${lineCheck.reason}:${lineCheck.detail}`
          : english.length > 0
            ? `english:${english.join(',')}`
            : null;
    if (reason) {
      // the lines after it answer it, so they go too
      dropped.push({ speaker: plan.speaker, text, reason });
      break;
    }
    const spoken = spokenText;
    lines.push({
      speaker: plan.speaker,
      text: deliveryText(fitToSeconds(text, plan.maxSeconds), plan.intensity),
      spoken: deliveryText(fitToSeconds(spoken, plan.maxSeconds), plan.intensity),
      intensity: plan.intensity,
      claims: line.claims ?? [],
    });
  }
  return { lines, dropped };
}
