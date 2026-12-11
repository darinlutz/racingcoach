import { NextResponse } from 'next/server';
import { referenceAnalysis } from '@/lib/expertReferences/store';
import { NO_STORE, referenceAdmin, referenceErrorResponse, referenceIdOf } from '@/lib/expertReferences/routes';

// A reference's telemetry for the Reference Analysis tab (docs/expert-references.md): its summary, braking zones and
// chart series by distance, drawn from the stored normalized file. Admin role only, and only a reference the Admin may
// see; anyone else 404.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { viewer, notFound } = await referenceAdmin();
  const id = referenceIdOf((await params).id);
  if (!viewer || !id) return notFound();
  try {
    return NextResponse.json(await referenceAnalysis(viewer, id), { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference analysis');
  }
}
