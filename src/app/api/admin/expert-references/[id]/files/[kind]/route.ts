import { NextResponse } from 'next/server';
import { readReferenceFile } from '@/lib/expertReferences/store';
import { NO_STORE, referenceAdmin, referenceErrorResponse, referenceIdOf } from '@/lib/expertReferences/routes';
import { OBJECT_KINDS, type ObjectKind } from '@/lib/expertReferences/schema';

// Downloads one of a reference's stored files (docs/expert-references.md): raw (the provider's response as uploaded),
// decoded, normalized, csv (the 60 Hz Target Lap file), conditions or validation. Read through the server only, never a
// storage URL. Admin role only, and only a reference the Admin may see; anyone else 404. The provider's telemetry is
// for the owner's private coaching: a download is for them, not for redistribution.
const FILE: Record<ObjectKind, { name: string; type: string }> = {
  raw: { name: 'raw.txt', type: 'text/plain; charset=utf-8' },
  decoded: { name: 'decoded.json', type: 'application/json' },
  normalized: { name: 'normalized.json', type: 'application/json' },
  csv: { name: 'lap.csv', type: 'text/csv; charset=utf-8' },
  conditions: { name: 'conditions.json', type: 'application/json' },
  validation: { name: 'validation.json', type: 'application/json' },
};

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; kind: string }> }) {
  const { viewer, notFound } = await referenceAdmin();
  const { id: rawId, kind } = await params;
  const id = referenceIdOf(rawId);
  if (!viewer || !id || !(OBJECT_KINDS as readonly string[]).includes(kind)) return notFound();
  try {
    const { content } = await readReferenceFile(viewer, id, kind as ObjectKind);
    const file = FILE[kind as ObjectKind];
    return new NextResponse(content, {
      headers: { ...NO_STORE, 'Content-Type': file.type, 'Content-Disposition': `attachment; filename="expert-reference-${id.slice(0, 8)}-${file.name}"` },
    });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference download');
  }
}
