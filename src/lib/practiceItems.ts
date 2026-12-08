import { z } from 'zod';

export const practiceSchema = z.array(z.object({
  area: z.string().describe('The exact focus area name from the requested practice areas'),
  text: z.string().describe('Exactly two sentences: a measured driving correction, followed by a concrete practice drill'),
})).max(2);
export type PracticeItem = z.infer<typeof practiceSchema>[number];

// Time lost to the reference, not corner duration. With no losses, choose the smallest advantages.
export function practiceAreasFor(areas: { name: string; secondsDiff: number }[]): string[] {
  const seen = new Set<string>();
  return [...areas].filter(a => a.name.trim() && Number.isFinite(a.secondsDiff))
    .sort((a, b) => b.secondsDiff - a.secondsDiff)
    .filter(a => {
      const key = a.name.trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 2).map(a => a.name.trim());
}

export function practiceRule(areas: string[]): string {
  return ' Fill practice with exactly ' + areas.length + ' items, one per focus area in this exact order: ' +
    JSON.stringify(areas) + '. These areas were ranked deterministically by time lost to the reference. ' +
    'Each item must contain exactly two complete sentences: first explain what to change using evidence from that area, ' +
    'then give a specific drill for the next practice session. Use the same language and units as the analysis, obey its ' +
    'braking and driving-line verdicts, and never invent a target or a loss when the measurements do not support one. ' +
    'When no correction is supported, practice repeating the best measured technique consistently. ' +
    'Do not discuss other focus areas in that item. Leave practice empty when no areas were requested.';
}

export function practiceSentences(text: string, language = 'en'): string[] {
  return [...new Intl.Segmenter(language, { granularity: 'sentence' }).segment(text.trim().replace(/\s+/g, ' '))]
    .map(s => s.segment.trim()).filter(Boolean);
}

// Reject omissions, extra/duplicate areas and sentence-count violations so a rewrite can correct them.
// Never zip paragraphs back to area names: that can silently attach advice to the wrong corner.
export function practiceProblem(items: PracticeItem[] | undefined, areas: string[], language = 'en'): string {
  if (!items || items.length !== areas.length) return practiceRule(areas);
  for (let i = 0; i < areas.length; i++) {
    if (items[i].area.trim().toLowerCase() !== areas[i].toLowerCase() ||
        practiceSentences(items[i].text, language).length !== 2 ||
        !/[.!?]["')\]]?$/.test(items[i].text.trim())) return practiceRule(areas);
  }
  return '';
}

export function checkedPractice(items: PracticeItem[] | undefined, areas: string[], language = 'en'): PracticeItem[] {
  if (practiceProblem(items, areas, language)) throw new Error('The coach could not produce two-sentence practice items for the requested areas');
  return items!.map((item, i) => ({ area: areas[i], text: item.text.trim().replace(/\s+/g, ' ') }));
}
