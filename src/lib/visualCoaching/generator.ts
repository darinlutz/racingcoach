// The Visual Lesson Generator (docs/visual-coaching.md, Phase 3): the AI feature visualLessonGenerator (AI Model
// Control, rate limited) that picks which of a corner's candidate lessons to teach and writes its words. Server only.
// The candidates are built and validated by the templates from the measured evidence before the AI sees anything; the
// AI answers in a fixed response format, never code or markup, and generatorRules.ts checks and applies its answer.

import { createAgent } from 'langchain';
import { z } from 'zod';
import { chatModel, getAiModel, structured } from '../aiModels';
import { answerFeedback, languageCheck } from '../answerChecks';
import { englishWords } from '../i18n/englishWords';
import { AI_LANGUAGE_NAMES, aiLanguageRule } from '../i18n/languages';
import { TRACK_POSITION_RULE } from '../trackPositions';
import {
  answerProblems, answerTexts, applyGenerated, generatorPrompt, type AppliedLesson, type GeneratedLesson, type GeneratorInput,
} from './generatorRules';
import { DIFFICULTIES, PRIORITIES } from './lessonSchema';

const responseSchema = z.object({
  template: z.string().describe('The template of the candidate lesson to teach, exactly as listed'),
  title: z.string().describe('The lesson title, at most 90 characters'),
  difficulty: z.enum(DIFFICULTIES).describe('How demanding the technique is'),
  priority: z.enum(PRIORITIES).describe('How much the driver stands to gain here'),
  rationale: z.string().describe('One or two sentences to the driver: why this technique, at this corner'),
  captions: z
    .array(z.object({ chapterId: z.string(), lines: z.array(z.string()).describe('1-3 captions, said in order through the chapter') }))
    .describe('New captions for the chapters you rewrite; chapters left out keep their captions'),
  annotations: z
    .array(
      z.object({
        chapterId: z.string(),
        anchor: z.enum(['map', 'wheels']),
        evidenceId: z.string().nullable().describe('The evidence the note is about, or null'),
        text: z.string().describe('A short coaching note shown on the map or the steering wheels, at most 110 characters'),
      })
    )
    .describe('0-3 coaching notes, at most one per chapter and anchor'),
  practice: z.object({
    title: z.string(),
    instructions: z.string().describe('What to practise on the next laps, two sentences at most'),
    successMetric: z.string().describe('The evidence metric that shows it worked, one of the listed ones'),
  }),
});

const SYSTEM_PROMPT =
  'You are RacingCoach’s coach, planning a short animated lesson that compares the driver’s lap with a reference ' +
  'lap through one corner. Candidate lessons have already been built from measured telemetry; each lists its ' +
  'chapters (with what plays in them, how long they last and their current captions) and its practice exercise. ' +
  'Pick the one candidate that teaches the most useful technique for this driver here (usually the strongest ' +
  'finding, but prefer the one that explains the time lost), then write its title, a rationale, captions for the ' +
  'chapters you can say better, up to three short coaching notes and the practice exercise. Captions must describe ' +
  'what that chapter shows, in the order it shows it, in natural motorsport language spoken to the driver as "you". ' +
  'Write no numbers at all: the lesson’s own captions and on-screen measurements already state every measured ' +
  'value, and chapters marked as kept can’t be captioned. Use the facts to understand the corner and describe ' +
  'differences in words (earlier, later, more, less, smoother) that agree with them exactly. Compare ' +
  'only with "the reference lap": never name its driver. Places are only ever relative to the reference lap ' +
  '(earlier, later, inside, outside), never a distance into the lap. Never claim what the facts do not show: no ' +
  'track edges, curbs, grip, tyre wear, setup or car damage. Teach driving technique only, never setup changes.' +
  TRACK_POSITION_RULE;

export type GeneratorResult = AppliedLesson & { model: string; rewrites: number };

// One lesson: the AI's answer, one rewrite for what's wrong with it, then whatever still is put back to the
// template's own wording. Throws when the AI gives no usable answer at all.
export async function generateLessonText(input: GeneratorInput): Promise<GeneratorResult> {
  const { content, allowed } = generatorPrompt(input);
  const candidates = input.template ? input.candidates.filter((c) => c.template === input.template) : input.candidates;
  if (candidates.length === 0) throw new Error('No candidate lesson to write');
  const model = await getAiModel('visualLessonGenerator');
  const agent = createAgent({
    model: await chatModel('visualLessonGenerator', 0.6),
    tools: [],
    systemPrompt: SYSTEM_PROMPT + aiLanguageRule(input.language),
    responseFormat: responseSchema,
  });
  let result = await agent.invoke({ messages: [{ role: 'user', content }] }, { recursionLimit: 6 });
  let answer = structured(result) as GeneratedLesson;
  const names = [input.track, input.car, input.area];
  const check = await languageCheck(input.language, names);
  const problems = answerProblems(answer, candidates, input.evidence, allowed);
  const language = answerFeedback(answerTexts(answer).join('\n'), check);
  let rewrites = 0;
  if (problems.length > 0 || language) {
    rewrites = 1;
    const feedback = [problems.length ? `Fix these problems: ${problems.join(' ')}` : '', language, 'Answer again in full.'].filter(Boolean).join(' ');
    result = await agent.invoke({ messages: [...result.messages, { role: 'user', content: feedback }] }, { recursionLimit: 6 });
    answer = structured(result) as GeneratedLesson;
  }
  // English left in a piece for a user of another language puts that piece back to the template's wording, which is
  // already in their language
  const inLanguage = (text: string) => !check || englishWords(text, check.language, check.names ?? []).length === 0;
  const applied = applyGenerated(answer, candidates, input.evidence, allowed, inLanguage);
  if (!applied) throw new Error(`The AI picked no candidate lesson (${String(answer.template).slice(0, 40)}) for a ${AI_LANGUAGE_NAMES[input.language]} lesson`);
  return { ...applied, model, rewrites };
}
