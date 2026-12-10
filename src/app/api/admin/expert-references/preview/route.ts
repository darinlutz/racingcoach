import { NextResponse } from 'next/server';
import { previewImport } from '@/lib/expertReferences/store';
import { importMethodOf, NO_STORE, optionalInt, optionalString, readUpload, referenceAdmin, referenceErrorResponse } from '@/lib/expertReferences/routes';

// Decodes, normalizes and validates an uploaded file without saving it (docs/expert-references.md), for the Import
// Expert Lap tab's preview. Admin role only; anyone else 404.
//   POST multipart: file, meta: { datasetKey?, trackId?, requestedSamples? }
//        answers the preview (datasets, channels, summary, validation, braking zones, chart series, driving line,
//        track suggestions, duplicateOf) and the importId of its Import History row; 422 { code: 'fileError',
//        details: { fileError } } when the file can't be read
export async function POST(request: Request) {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    const { fileName, text, fileBytes, meta } = await readUpload(request);
    const preview = await previewImport(viewer, {
      fileName,
      text,
      fileBytes,
      datasetKey: optionalString(meta.datasetKey),
      trackId: optionalInt(meta.trackId),
      requestedSamples: optionalInt(meta.requestedSamples),
      method: importMethodOf(meta.method),
    });
    return NextResponse.json(preview, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference preview');
  }
}
