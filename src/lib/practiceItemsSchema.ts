import { z } from 'zod';

// Server-only structured response shape; keep validation dependencies out of the browser's ranking helper.
export const practiceSchema = z.array(z.object({
  area: z.string().describe('The exact focus area name from the requested practice areas'),
  text: z.string().describe('Exactly two sentences: a measured driving correction, followed by a concrete practice drill'),
})).max(2);
