import { NextResponse } from 'next/server';
import { deleteReference, getReference, updateReference, type ReferencePatch } from '@/lib/expertReferences/store';
import { NO_STORE, referenceAdmin, referenceErrorResponse, referenceIdOf } from '@/lib/expertReferences/routes';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';

// One Expert Reference (docs/expert-references.md). Admin role only; anyone else 404. A reference another Admin
// hasn't shared is 404 too; one they shared can be read but only its owner changes or deletes it (403).
//   GET     the reference
//   PATCH   { expertDriverName?, carId?, simulator?, lapTimeMs? (null: back to the telemetry's), sourceUrl?, conditions?,
//             visibility?, permissionNotes?, redistribution?, notes?, isArchived?, isPreferred? }
//   DELETE  deletes it and its stored files
type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { viewer, notFound } = await referenceAdmin();
  const id = referenceIdOf((await params).id);
  if (!viewer || !id) return notFound();
  try {
    return NextResponse.json({ reference: await getReference(viewer, id) }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference read');
  }
}

const PATCH_FIELDS = [
  'expertDriverName', 'carId', 'simulator', 'lapTimeMs', 'sourceUrl', 'conditions', 'visibility', 'permissionNotes', 'redistribution', 'notes', 'isArchived', 'isPreferred', 'isPublic',
] as const;

export async function PATCH(request: Request, { params }: Params) {
  const { viewer, notFound } = await referenceAdmin();
  const id = referenceIdOf((await params).id);
  if (!viewer || !id) return notFound();
  try {
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ code: 'invalidInput' }, { status: 400 });
    const patch: Record<string, unknown> = {};
    for (const field of PATCH_FIELDS) if (field in body) patch[field] = body[field];
    return NextResponse.json({ reference: await updateReference(viewer, id, patch as ReferencePatch) }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference update');
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  const { viewer, notFound } = await referenceAdmin();
  const id = referenceIdOf((await params).id);
  if (!viewer || !id) return notFound();
  try {
    await deleteReference(viewer, id);
    return NextResponse.json({ deleted: true }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference delete');
  }
}
