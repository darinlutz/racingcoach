import { NextResponse } from 'next/server';
import { setReferenceAsTargetLap } from '@/lib/expertReferences/store';
import { NO_STORE, referenceAdmin, referenceErrorResponse, referenceIdOf } from '@/lib/expertReferences/routes';

// Makes a full-lap reference the Admin's own Target Lap (docs/expert-references.md), replacing theirs, so Lap Compare,
// Debrief Coach, the collector's overlays, brake beeps and Brake Practice use it. Only a reference the Admin may see;
// anyone else 404. 422 { code: 'notFullLap' } for a stretch of a lap.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { viewer, notFound } = await referenceAdmin();
  const id = referenceIdOf((await params).id);
  if (!viewer || !id) return notFound();
  try {
    return NextResponse.json(await setReferenceAsTargetLap(viewer, id), { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference Target Lap');
  }
}
