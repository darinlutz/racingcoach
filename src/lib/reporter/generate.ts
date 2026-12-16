import { createAgent } from 'langchain';
import { z } from 'zod';
import { chatModel } from '../aiModels';
import type { AiModel } from '../aiModelList';
import { siteAiCall } from '../rateLimits';
import { MAX_PHRASE } from './store';
import type { ReporterVocabCategory } from './vocabulary';

// The vocabulary manager's Generate with AI: new phrases for one category of the Trackside Reporter's library, in
// English like the seed (the reporter adapts them to the broadcast's language), proposed to the Admin, who picks which
// to add. A site AI call (reporterLab) on the raceReporter feature's model; nothing is saved here.

const schema = z.object({
  phrases: z.array(z.string()).describe('The new phrases, each a short fragment a pit lane reporter could work into a sentence'),
});

const CATEGORY_HINTS: Record<ReporterVocabCategory, string> = {
  pitStrategy: 'pit strategy: stops, undercuts, overcuts, pit windows, running off sequence',
  tirePerformance: 'tire performance: degradation, grip, fresh tires, a stint wearing on',
  trackside: 'trackside observation from timing: pace against the leaders, a car moving forward',
  weather: 'weather and track conditions: temperature, rain, wind, grip changing',
  mechanical: 'possible mechanical trouble or damage, always hedged as an estimate',
  incidents: 'incidents, cautions and restarts',
  driverPerformance: 'driver performance: consistency, recovery drives, a driver outperforming the car',
  battles: 'battles: a gap closing, a train of cars, pressure building',
  fuel: 'fuel: saving, marginal fuel, a car short of fuel, always hedged as an estimate',
  preRace: 'before the race: the grid, the conditions, what to watch',
  finalLaps: 'the final laps: the run to the flag, what is still to be decided',
  transition: 'transitions that move a story on or tie it back to earlier',
  handover: 'the reporter coming in when the Lead Announcer hands over',
  reply: 'the reporter answering the commentators',
};

export async function generatePhrases(input: { category: ReporterVocabCategory; count: number; guidance: string; existing: string[]; model?: AiModel }): Promise<string[]> {
  const count = Math.min(Math.max(Math.round(input.count), 1), 30);
  const systemPrompt =
    'You write vocabulary for a motorsport broadcast’s trackside and pit lane reporter: an experienced journalist who ' +
    'interprets timing and telemetry rather than reciting it, hedges estimates, and never invents team radio, interviews, ' +
    'damage, tire wear, other cars’ fuel or race control decisions. Write short English phrases (3 to 12 words) the ' +
    `reporter could work into a sentence, about ${CATEGORY_HINTS[input.category]}. No driver names, numbers, team names ` +
    'or claims of things seen or heard. Each phrase different from the others and from the existing ones in meaning and wording.' +
    (input.guidance.trim() ? ` The producer asks: <guidance>${input.guidance.trim().slice(0, 500)}</guidance>` : '');
  const content = JSON.stringify({ count, existing: input.existing.slice(0, 80) });
  const result = await siteAiCall('reporterLab', async () => {
    const agent = createAgent({ model: await chatModel('raceReporter', 0.9, input.model), tools: [], systemPrompt, responseFormat: schema });
    const answer = await agent.invoke({ messages: [{ role: 'user', content }] });
    return answer.structuredResponse.phrases as string[];
  });
  const seen = new Set(input.existing.map((p) => p.toLowerCase()));
  const out: string[] = [];
  for (const raw of result) {
    const phrase = raw.trim().replace(/\s+/g, ' ').replace(/^["'“]|["'”]$/g, '');
    if (!phrase || phrase.length > MAX_PHRASE || /\d/.test(phrase) || seen.has(phrase.toLowerCase())) continue;
    seen.add(phrase.toLowerCase());
    out.push(phrase);
  }
  return out.slice(0, count);
}
