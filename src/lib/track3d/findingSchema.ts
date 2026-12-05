import { z } from 'zod';
import { namesArea } from './findings.ts';

// The findings Lap Compare sends with its summary request for the AI's references (findings.ts' findingFacts).
// Server side only: no client component may import zod (docs: Security Headers)
export const findingFactsSchema = z
  .array(
    z.object({
      id: z.string().regex(/^F\d{1,2}$/),
      area: z.string().min(1).max(100),
      text: z.string().min(1).max(400),
    })
  )
  .max(40);
export type FindingFact = z.infer<typeof findingFactsSchema>[number];

// One paragraph's references, as the summary's AI answers them
export type SummaryReference = { area: string; findings: string[] };

// The AI's references, kept only where every ID was sent and belongs to the paragraph's area, and (given the
// paragraphs' texts) the paragraph names that area: it can never point at a place of its own. At most 3 per paragraph
export function checkedReferences(raw: unknown, facts: FindingFact[], texts?: string[]): SummaryReference[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map(facts.map((f) => [f.id, f]));
  const out: SummaryReference[] = [];
  for (const [i, r] of raw.slice(0, 8).entries()) {
    if (!r || typeof r !== 'object') continue;
    const area = typeof (r as { area?: unknown }).area === 'string' ? (r as { area: string }).area.trim() : '';
    const named = !texts || (texts[i] !== undefined && namesArea(texts[i], area));
    const ids = named && Array.isArray((r as { findings?: unknown }).findings) ? (r as { findings: unknown[] }).findings : [];
    const findings = [...new Set(ids.filter((id): id is string => typeof id === 'string' && byId.get(id)?.area === area))].slice(0, 3);
    out.push({ area, findings });
  }
  return out;
}

// IDs the model wrote into the summary text anyway, as "(F3)" or "[F3, F4]", taken out; never a paragraph break
export function withoutFindingIds(text: string): string {
  return text.replace(/[ \t]*[([]F\d{1,2}(?:[ \t]*,[ \t]*F\d{1,2})*[)\]]/g, '');
}
