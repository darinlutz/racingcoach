import { NextResponse } from 'next/server';
import { readCatalog } from '@/lib/expertReferences/store';
import { NO_STORE, referenceAdmin, referenceErrorResponse } from '@/lib/expertReferences/routes';

// Car Data's cars, Track Data's tracks and the simulators, for the import's mapping pickers and the library's filters
// (docs/expert-references.md). Admin role only; anyone else 404.
export async function GET() {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    return NextResponse.json(await readCatalog(viewer), { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference catalog');
  }
}
