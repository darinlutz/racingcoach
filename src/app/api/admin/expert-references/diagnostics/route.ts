import { NextResponse } from 'next/server';
import { readDiagnostics } from '@/lib/expertReferences/store';
import { NO_STORE, referenceAdmin, referenceErrorResponse } from '@/lib/expertReferences/routes';

// The Diagnostics tab (docs/expert-references.md): decoder versions, storage and database status, counts and the
// latest imports with what the decoder found. Admin role only; anyone else 404.
export async function GET() {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    return NextResponse.json(await readDiagnostics(viewer), { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference diagnostics');
  }
}
