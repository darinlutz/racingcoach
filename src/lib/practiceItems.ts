export type PracticeItem = { area: string; text: string; radio?: string };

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

// The pit briefing says "<area>: <action>", so take the area name off the front of an action that starts with it
// anyway (the model doesn't always leave it out), else the driver hears "Turn 3-6: Turn 3-6, ...".
export function withoutLeadingArea(area: string, action: string): string {
  const name = area.trim().toLowerCase();
  let rest = action.trim();
  while (name && rest.toLowerCase().startsWith(name) && !/[\p{L}\p{N}]/u.test(rest.charAt(name.length))) {
    rest = rest.slice(name.length).replace(/^[\s:;,.\-–—]+/u, '');
  }
  return rest ? rest.charAt(0).toLocaleUpperCase() + rest.slice(1) : '';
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

export function checkedPractice<T extends PracticeItem>(items: T[] | undefined, areas: string[], language = 'en') {
  if (practiceProblem(items, areas, language)) throw new Error('The coach could not produce two-sentence practice items for the requested areas');
  return items!.map((item, i) => ({ ...item, area: areas[i], text: item.text.trim().replace(/\s+/g, ' ') }));
}
