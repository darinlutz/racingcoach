import { z } from 'zod';
import type { ExpertReferenceContext } from '@/lib/lapSummary';
import { compareConditions, conditionDifferenceFacts, conditionsFromRecordedLap } from './conditions';
import { getReference, ReferenceError, type Viewer } from './store';

// Lap Compare's AI summary when the Target lap is an Expert Reference (docs/expert-references.md, phase 4). Server
// only (zod, the database). The browser sends only the reference's id and the Compare lap's recorded conditions; the
// reference's own conditions are read here, through getReference's owner and sharing checks, never taken from the
// request. A reference the Admin may not see, or one that's gone, gives no context rather than an error, so the
// summary is written as for any other Target lap.

const finite = z.number().finite().nullable().optional();
export const expertReferenceRequestSchema = z
  .object({
    id: z.string().uuid(),
    // The Compare lap's conditions as the collector recorded them (collectorLaps.ts' LapConditions); null for a
    // dropped file, which has none
    lap: z
      .object({
        trackTempC: finite,
        airTempC: finite,
        relativeHumidity: finite,
        windVelocity: finite,
        windDirection: finite,
        trackUsage: z.string().max(60).nullable().optional(),
        precipitation: finite,
        trackWetness: finite,
        declaredWet: z.boolean().nullable().optional(),
        tireCompoundType: z.string().max(60).nullable().optional(),
      })
      .strip()
      .nullable(),
  })
  .nullable();

export type ExpertReferenceRequest = NonNullable<z.infer<typeof expertReferenceRequestSchema>>;

export async function expertReferenceContext(
  viewer: Viewer,
  request: ExpertReferenceRequest,
  units: 'standard' | 'metric'
): Promise<ExpertReferenceContext | null> {
  try {
    const reference = await getReference(viewer, request.id);
    const { comparability, differences } = compareConditions(reference.conditions, conditionsFromRecordedLap(request.lap));
    return { comparability, facts: conditionDifferenceFacts(differences, units) };
  } catch (error) {
    // Not found or not theirs (ReferenceError) is expected after a delete; anything else is logged
    if (!(error instanceof ReferenceError)) console.error('Expert reference summary context error:', error);
    return null;
  }
}
