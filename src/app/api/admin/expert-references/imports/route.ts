import { NextResponse } from 'next/server';
import { cancelImport, listImports } from '@/lib/expertReferences/store';
import { NO_STORE, optionalInt, referenceAdmin, referenceErrorResponse } from '@/lib/expertReferences/routes';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';

// The Admin's own Import History (docs/expert-references.md). Admin role only; anyone else 404.
//   GET   the latest 200 import attempts
//   POST  { cancel: importId }  marks a preview that wasn't imported as cancelled
export async function GET() {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    return NextResponse.json({ imports: await listImports(viewer) }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference imports');
  }
}

export async function POST(request: Request) {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
    const importId = optionalInt(body?.cancel);
    if (!importId) return NextResponse.json({ code: 'invalidInput' }, { status: 400 });
    return NextResponse.json({ cancelled: await cancelImport(viewer, importId) }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference import cancel');
  }
}
