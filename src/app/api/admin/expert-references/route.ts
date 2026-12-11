import { NextResponse } from 'next/server';
import { importReference, listReferences } from '@/lib/expertReferences/store';
import { iracingId } from '@/lib/expertReferences/iracingIdRules';
import { importMethodOf, NO_STORE, optionalInt, optionalString, readUpload, referenceAdmin, referenceErrorResponse } from '@/lib/expertReferences/routes';

// The Expert Reference Library (docs/expert-references.md). Admin role only; anyone else 404.
//   GET    the references the Admin may see: their own, and those other Admins shared with every Admin
//   POST   multipart: file (a VRS GWT RPC response, decoded JSON or CSV, up to 32 MB) and meta, JSON:
//          { importId?, datasetKey?, trackId, carId, simulator?, expertDriverName, lapTimeMs?, sourceUrl?, conditions?,
//            visibility?, permissionNotes?, redistribution?, notes?, requestedSamples?, iracingCarId?, iracingTrackId?,
//            setup?: { name, sha1, values } (the lap's setup from VRS, iRacing's CarSetup YAML) }
//          imports it: 201 { id, importId, validation, csvError }, 409 { code: 'duplicate', details: { existingId } },
//          422 when the file or the fields can't be used, 503 when no storage is configured
export async function GET() {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    return NextResponse.json({ references: await listReferences(viewer) }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference list');
  }
}

export async function POST(request: Request) {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    const { fileName, text, fileBytes, meta } = await readUpload(request);
    const result = await importReference(viewer, {
      fileName,
      text,
      fileBytes,
      method: importMethodOf(meta.method),
      importId: optionalInt(meta.importId),
      datasetKey: optionalString(meta.datasetKey),
      trackId: optionalInt(meta.trackId) ?? 0,
      carId: optionalInt(meta.carId) ?? 0,
      simulator: optionalString(meta.simulator) ?? undefined,
      expertDriverName: optionalString(meta.expertDriverName) ?? '',
      lapTimeMs: typeof meta.lapTimeMs === 'number' ? meta.lapTimeMs : null,
      sourceUrl: optionalString(meta.sourceUrl),
      conditions: meta.conditions,
      visibility: meta.visibility === 'admins' ? 'admins' : 'private',
      permissionNotes: optionalString(meta.permissionNotes),
      redistribution: meta.redistribution === 'authorized' || meta.redistribution === 'unknown' ? meta.redistribution : 'notAuthorized',
      notes: optionalString(meta.notes),
      requestedSamples: optionalInt(meta.requestedSamples),
      iracingCarId: iracingId(meta.iracingCarId),
      iracingTrackId: iracingId(meta.iracingTrackId),
      setup: meta.setup,
    });
    return NextResponse.json(result, { status: 201, headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference import');
  }
}
