import { z } from 'zod';
import { aiLanguageRule, type Language } from '@/lib/i18n/languages';
import { announcerPrompt, ANNOUNCERS, instructionsRule } from '@/lib/raceAnnouncer';
import { BAND_WRITING } from './intensity';
import type { Personality } from './settings';
import { CERTAINTIES } from './types';

// The Broadcast Intelligence Engine's prompt and structured output (docs/broadcast-intelligence.md). It builds on the
// RaceAnnouncer's prompt (every factual rule stays), replaces the 1-5 intensity guidance with the 1-10 bands, and adds
// the two personas, how to use the vocabulary and the race intelligence, storylines and memory, and the structured
// fields each line must carry. Server only (zod).

export const intelLinesSchema = z.object({
  lines: z
    .array(
      z.object({
        speaker: z.enum(ANNOUNCERS).describe('Who says the line, as the request asked'),
        text: z.string().describe('What they say, plain text, as asked for its length and intensity'),
        spoken: z.string().describe('The same line as the voice should say it: identical to text, except names spelled the way the listener said they sound'),
        intensity: z.number().int().min(1).max(10).describe('The 1-10 intensity it was written for, as asked'),
        category: z.string().describe('What kind of commentary it is, e.g. play-by-play, analysis, strategy, storyline, handoff'),
        eventIds: z.array(z.number()).describe('The ids of the events in the request it is about (engine.momentIds)'),
        storylineIds: z.array(z.string()).describe('The ids of the storylines it talks about, from engine.storylines'),
        drivers: z.array(z.string()).describe('The drivers it names, exactly as the request names them'),
        confidence: z.enum(CERTAINTIES).describe('fact, calculated (worked out from the numbers given), interpretation (hedged) or prediction'),
        supportingFacts: z.array(z.string()).describe('The insight ids or request fields its facts come from, e.g. "closing:3>5", "event", "listenersDriver.carAhead"'),
        vocabularyUsed: z.array(z.string()).describe('The ids of the engine.vocabulary and engine.transitions entries it used, if any'),
        newFacts: z.array(z.string()).describe('Each fact the line gives that the broadcast has not said before, briefly'),
        followUp: z.boolean().describe('Whether the other announcer could naturally respond to it'),
        estimatedSeconds: z.number().describe('About how long it takes to say, seconds'),
        claims: z.array(z.string()).describe('Each race fact the line states, briefly'),
      })
    )
    .describe('The lines, in the order asked'),
});

export type IntelWrittenLine = z.infer<typeof intelLinesSchema>['lines'][number];

const scale = (n: number, words: string[]) => words[Math.max(0, Math.min(words.length - 1, n - 1))];

function persona(who: 'lead' | 'color', p: Personality): string {
  const depth = scale(p.technicalDepth, ['little technical detail', 'light technical detail', 'some technical detail', 'technical detail where it helps', 'deep technical detail']);
  const excitement = scale(p.excitement, ['very restrained', 'restrained', 'measured', 'lively', 'highly animated']);
  const humor = ['no humour', 'a rare dry remark', 'occasional light humour', 'regular light humour'][p.humor] ?? 'a rare dry remark';
  const words = scale(p.sophistication, ['plain words', 'everyday words', 'broadcast-standard words', 'rich, precise words', 'sophisticated, varied words']);
  const base =
    who === 'lead'
      ? 'The Lead Announcer is an experienced professional play-by-play commentator: authoritative, articulate, observant and engaging; energetic when the racing is, calm in quieter spells. They describe the action as it happens, set the race narrative, call position changes, build anticipation, react naturally to big moments, keep the urgency right, and open topics for the analyst. They never shout or exaggerate ordinary moments.'
      : 'The Color Announcer is a former racing driver turned technical analyst: knowledgeable, analytical, confident and conversational, occasionally animated. They explain why things happen: racecraft, braking, cornering, traction and momentum, strategy, comparisons between drivers, and what a developing situation means. They may disagree politely when the data supports it. They never repeat or paraphrase what the Lead just said: every line adds something.'
  return `${base} Style: ${p.style}, ${excitement}, ${depth}, ${humor}, ${words}, about ${p.averageWords} words a line when there is time.${p.extraPrompt.trim() ? ` The producer adds: ${p.extraPrompt.trim()}` : ''}`;
}

const ENGINE_RULES =
  ' THE BROADCAST INTELLIGENCE LAYER. The request has an "engine" object; use it as follows. ' +
  'engine.momentIds are the ids of the events this commentary is about; put the ones each line covers in its eventIds. ' +
  'engine.insights are measured race intelligence, each with an id, a certainty and a factual sentence: a "calculated" insight may be said as a figure worked out from timing; an "interpretation" must be hedged ("looks like", "that kind of gain usually comes from"); a "prediction" must stay conditional ("if this continues", "could"). Never turn an interpretation into an observation. ' +
  'engine.storylines are the race\'s developing narratives with their state (emerging, developing, intensifying, climax, resolved), what was already said about them (previouslySaid) and whether there is something new (hasDevelopment). Revisit a storyline only with its development; when the broadcast talked about it before, connect to it naturally ("we said earlier...", "that pace we pointed to...") instead of repeating it. Put their ids in storylineIds. A storyline\'s drivers are in no particular order: who is ahead comes only from the event, runningOrder, a storyline\'s carAhead/carBehind and the insights\' sentences; never infer the order from anything else, and never call a driver the leader unless runningOrder or the event says so. ' +
  'engine.earlierObservations are the analyst\'s earlier points and predictions about these drivers: when this moment confirms or contradicts one, say so briefly. engine.openTopics are things raised and not followed up; return to one only when it fits this moment. engine.raceSoFar is a compact account of the race already covered: never retell it. ' +
  'engine.vocabulary is a short palette of authentic motorsport language that fits this moment, each with its meaning and certainty: use one or two where they fit naturally, never all of them, never forced, never one that does not match the facts; an interpretation entry must be hedged. An insight that a driver\'s pace is fading may name likely causes (tires going off, traffic, a mistake) only as possibilities, hedged: the one exception to never talking about tire wear. engine.transitions are conversational turns you may use for the handoff (a question, a follow-up, a qualified disagreement, a callback); use at most one per exchange. Put the ids you used in vocabularyUsed. Their example sentences only show usage: never copy their wording, names or pronouns. ' +
  'engine.avoid lists expressions, openings and sentence patterns used recently: do not use them. engine.noDataFor lists what the broadcast has no data for: never describe it, not even as a possibility. ' +
  'The two announcers are one team in conversation: the Lead may hand over with a question, the Color may answer, build on it, or politely disagree; brief acknowledgements are fine but never filler ("Absolutely", "Exactly", "You\'re right", "Great point", "As you mentioned", "Indeed", "Let\'s see what happens", "This is getting interesting"), and they rarely use each other\'s names. When a line is about a battle or an attack in progress keep it short and immediate; keep longer analysis for calm moments. ' +
  'Say a driver\'s full name at most once in the exchange, then the last name. ' +
  'Fill newFacts only with facts not in engine.raceSoFar or recentCommentary; a line that adds nothing new should not be written that way: find the angle that is new (why, what it changes, a comparison, a consequence).';

export function intelSystemPrompt(input: { language: Language; instructions: string; lead: Personality; color: Personality }): string {
  const intensity =
    'Intensity is on a 1-10 scale and changes the words, sentence length and rhythm, not the punctuation: ' +
    Object.values(BAND_WRITING).join('; ') +
    '. Never equate intensity with exclamation marks.';
  return (
    announcerPrompt(intensity) +
    ` ${persona('lead', input.lead)} ${persona('color', input.color)}` +
    ENGINE_RULES +
    instructionsRule(input.instructions) +
    aiLanguageRule(input.language)
  );
}
