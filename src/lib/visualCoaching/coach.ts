// The Visual Coaching Coach (docs/visual-coaching.md, Phase 5): the AI feature visualCoachingCoach (AI Model Control,
// rate limited) that answers the driver's question about a lesson and picks what the page should do from the closed
// command list (commands.ts). Server only. It is given the facts coachRules.ts builds from the lesson the server rebuilt;
// it answers in a fixed response format, never code, markup or lesson actions; its reply is checked (numbers, places on
// the track, language) with one rewrite, and its commands are validated against the lesson and the lessons offered.

import { createAgent } from 'langchain';
import { z } from 'zod';
import { chatModel, structured } from '../aiModels';
import { answerFeedback, languageCheck } from '../answerChecks';
import { englishWords } from '../i18n/englishWords';
import { aiLanguageRule, type Language } from '../i18n/languages';
import { TRACK_POSITION_RULE } from '../trackPositions';
import { coachFacts, replyProblems, type CoachFactsInput } from './coachRules';
import { COMMAND_TYPES, LAYER_KEYS, validateCommands, type CoachCommand, type CommandContext, type Rejection } from './commands';
import { CHART_CHANNELS, TEMPLATE_IDS } from './lessonSchema';

const commandSchema = z.object({
  type: z.enum(COMMAND_TYPES as [string, ...string[]]),
  chapter: z.string().nullable().describe('seekChapter: a chapter id from the lesson, or "next" or "previous"'),
  rate: z.number().nullable().describe('setSpeed: one of the playback speeds listed'),
  on: z.boolean().nullable().describe('loopChapter, zoomCorner, captions, narration'),
  target: z.enum(['driver', 'reference', 'both']).nullable().describe('showOnly'),
  layer: z.enum(LAYER_KEYS).nullable().describe('setLayer'),
  visible: z.boolean().nullable().describe('setLayer'),
  channel: z.enum(CHART_CHANNELS).nullable().describe('emphasizeChannel: one of the charts the lesson shows, or null for the lesson’s own'),
  lesson: z.string().nullable().describe('openLesson: a lesson key exactly as listed'),
  areaIndex: z.number().int().nullable().describe('generateLesson and showLibrary: a corner’s areaIndex'),
  template: z.enum(TEMPLATE_IDS as [string, ...string[]]).nullable().describe('generateLesson and showLibrary: a lesson type, or null'),
});

const responseSchema = z.object({
  reply: z.string().describe('What you say to the driver: one to three short spoken sentences'),
  commands: z.array(commandSchema).describe('0-4 commands for the page, in the order to run them'),
});

const SYSTEM_PROMPT =
  'You are RacingCoach’s Coach, the same coach and race engineer the driver talks to on the team radio, now reviewing ' +
  'an animated Visual Coaching lesson with them after a session. The lesson compares the driver’s lap with a reference ' +
  'lap through one corner. You can answer and control the page only through the commands listed in your response ' +
  'format: play, pause, restart, replayChapter (the chapter playing, from its start), seekChapter (a chapter id, or ' +
  '"next" or "previous"), setSpeed, loopChapter, showOnly (driver, reference or both laps), setLayer (one thing under ' +
  'Show), zoomCorner, emphasizeChannel (bring one of the lesson’s charts forward), captions, narration, closeLesson, ' +
  'openLesson (a lesson key exactly as listed), generateLesson (have a new lesson written for a corner) and ' +
  'showLibrary (the Lesson Library, filtered by corner and type). Use a command only when the driver asks for it or ' +
  'it plainly answers them ("show me how I should release the brake" opens that corner’s trail braking or brake and ' +
  'throttle lesson; "where am I losing the most time" names the corner with the most time lost and opens its ' +
  'recommended lesson). A lesson that is not listed does not exist: never promise one. "Explain this" or "why" ' +
  'questions are about what is on screen now: answer from the caption, measurements and markers shown. Speak to the ' +
  'driver as "you", in natural motorsport language, one to three short sentences, then stop; no greetings or filler. ' +
  'State a number only exactly as the facts give it, and never one they don’t; describe differences in words that ' +
  'agree with the facts exactly. Compare only with "the reference lap": never name its driver. Never claim what the ' +
  'facts do not show: no track edges, curbs, grip, tyre wear, setup or car damage, no progress over past sessions ' +
  '(not measured yet). Teach driving technique only, never setup changes. If you can’t do or answer what was asked, ' +
  'say so plainly in one sentence. If the driver is out on track, say the lessons are for when they are back in the ' +
  'pits and open or play nothing.' +
  TRACK_POSITION_RULE;

export type CoachInput = CoachFactsInput & { message: string; language: Language; context: CommandContext };
export type CoachResult = { reply: string | null; commands: CoachCommand[]; rejected: Rejection[]; rewrites: number };

type Answer = { reply: string; commands: Record<string, unknown>[] };

// The nulls the response format needs for fields a command doesn't have, taken off before the command is checked
const withoutNulls = (c: Record<string, unknown>) => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null));

// The Coach's answer: one rewrite for what's wrong with the reply; a reply still wrong is dropped (the page says a
// fixed line), and the commands that pass validation run either way
export async function coachAnswer(input: CoachInput): Promise<CoachResult> {
  const { content, allowed } = coachFacts(input);
  const agent = createAgent({
    model: await chatModel('visualCoachingCoach', 0.4),
    tools: [],
    systemPrompt: SYSTEM_PROMPT + aiLanguageRule(input.language),
    responseFormat: responseSchema,
  });
  const user = `${content}\n\nThe driver says: "${input.message.replace(/"/g, '“')}"`;
  let result = await agent.invoke({ messages: [{ role: 'user', content: user }] }, { recursionLimit: 6 });
  let answer = structured(result) as Answer;
  const names = [input.track, input.car, ...input.areas.map((a) => a.name)];
  const check = await languageCheck(input.language, names);
  const problemsOf = (a: Answer) => {
    const p = replyProblems(a?.reply, allowed);
    const v = validateCommands((a?.commands ?? []).map(withoutNulls), input.context);
    const bad = v.rejected.filter((r) => r.reason === 'unknown' || r.reason === 'invalid' || r.reason === 'notOffered');
    if (bad.length) p.push(`These commands aren't possible here: ${JSON.stringify(bad.map((r) => r.command)).slice(0, 400)}. Use only the lesson keys, chapter ids, corners and charts listed.`);
    return p;
  };
  let problems = problemsOf(answer);
  const language = typeof answer?.reply === 'string' ? answerFeedback(answer.reply, check) : '';
  let rewrites = 0;
  if (problems.length > 0 || language) {
    rewrites = 1;
    const feedback = [problems.length ? `Fix these problems: ${problems.join(' ')}` : '', language, 'Answer again in full.'].filter(Boolean).join(' ');
    result = await agent.invoke({ messages: [...result.messages, { role: 'user', content: feedback }] }, { recursionLimit: 6 });
    answer = structured(result) as Answer;
    problems = problemsOf(answer);
  }
  const { commands, rejected } = validateCommands((answer?.commands ?? []).map(withoutNulls), input.context);
  const inLanguage = (text: string) => !check || englishWords(text, check.language, check.names ?? []).length === 0;
  const replyOk = replyProblems(answer?.reply, allowed).length === 0 && inLanguage(answer.reply);
  if (!replyOk) console.error('Visual Coaching Coach: the reply was dropped after its rewrite:', problems.slice(0, 3));
  return { reply: replyOk ? answer.reply.trim() : null, commands, rejected, rewrites };
}
