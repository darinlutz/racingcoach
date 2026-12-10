import { NextResponse } from 'next/server';
import { revalidateReference } from '@/lib/expertReferences/store';
import { NO_STORE, referenceAdmin, referenceErrorResponse, referenceIdOf } from '@/lib/expertReferences/routes';

// Reads a reference's stored raw file again with today's decoder, channel statuses and validator, and rewrites its
// derived files (docs/expert-references.md). Its owner only (403 for another Admin's shared one); anyone else 404.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { viewer, notFound } = await referenceAdmin();
  const id = referenceIdOf((await params).id);
  if (!viewer || !id) return notFound();
  try {
    return NextResponse.json({ reference: await revalidateReference(viewer, id) }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference revalidation');
  }
}
