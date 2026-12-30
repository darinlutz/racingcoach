import { tool } from 'langchain';
import { z } from 'zod';
import { fieldTable } from './eventFacts';
import type { EngineerSnapshot } from './liveRacing';

// The get_field tool: any car in the driver's session (src/lib/eventFacts.ts), for the Race Engineer and the AI Coach
export function fieldTool(snapshot: EngineerSnapshot) {
  return tool(async ({ who }: { who: string | null }) => fieldTable(snapshot, who), {
    name: 'get_field',
    description:
      'The cars in the driver\'s session with their driver, number, car, class, position, iRating, license, country and lap ' +
      'times. For a question about another driver, a position, or who is in the race.',
    schema: z.object({
      who: z.string().max(100).nullable().describe('A driver\'s name, a car number as "#12", a place as "P3" or a class; null for the whole field'),
    }),
  });
}
