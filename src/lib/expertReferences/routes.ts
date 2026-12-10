import { NextResponse } from 'next/server';
import { apiText } from '../i18n/server';
import { BodyTooLargeError, readFormDataLimited } from '../requestBody';
import { isAdmin } from '../roles';
import { getCurrentUser } from '../session';
import { ReferenceError, type Viewer } from './store';
import { VRS_LIMITS } from './vrsProvider';

// What every Expert Reference route shares (docs/expert-references.md): Admins only, anyone else 404 as the other
// Admin routes do; the store's errors as status codes; the uploaded file read with a hard cap.

export const NO_STORE = { 'Cache-Control': 'private, no-store' };
// A file's cap plus the multipart envelope and the form's other fields
export const UPLOAD_BODY_LIMIT = VRS_LIMITS.maxFileBytes + 256 * 1024;

export async function referenceAdmin(): Promise<{ viewer: Viewer | null; notFound: () => NextResponse }> {
  const user = await getCurrentUser();
  const t = await apiText(user);
  return {
    viewer: user && isAdmin(user.role) ? { id: user.id, role: user.role } : null,
    notFound: () => NextResponse.json({ error: t.adminOnly }, { status: 404 }),
  };
}

const STATUS: Record<ReferenceError['code'], number> = {
  forbidden: 403,
  notFound: 404,
  duplicate: 409,
  providerDisabled: 409,
  invalidInput: 422,
  invalidReference: 422,
  unknownProvider: 422,
  noDataset: 422,
  trackRequired: 422,
  carRequired: 422,
  notFullLap: 422,
  fileError: 422,
  storageNotConfigured: 503,
  storageFailed: 502,
  databaseFailed: 500,
};

// The store's error as an answer the page can show: a code and its details, never a stack or SQL
export function referenceErrorResponse(error: unknown, context: string): NextResponse {
  if (error instanceof BodyTooLargeError) return NextResponse.json({ code: 'tooLarge', maxBytes: VRS_LIMITS.maxFileBytes }, { status: 413 });
  if (error instanceof ReferenceError) {
    const status = STATUS[error.code] ?? 500;
    if (status >= 500) console.error(`${context} error (${error.code}):`, error.message);
    return NextResponse.json({ code: error.code, details: error.details }, { status });
  }
  console.error(`${context} error:`, error);
  return NextResponse.json({ code: 'failed' }, { status: 500 });
}

export const referenceIdOf = (raw: string) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(raw) ? raw : null);

// The uploaded file and the form's JSON fields ('meta')
export async function readUpload(request: Request): Promise<{ fileName: string; text: string; fileBytes: number; meta: Record<string, unknown> }> {
  const form = await readFormDataLimited(request, UPLOAD_BODY_LIMIT);
  const file = form.get('file');
  if (!(file instanceof File)) throw new ReferenceError('invalidInput', 'No file', { field: 'file' });
  if (file.size > VRS_LIMITS.maxFileBytes) throw new BodyTooLargeError(VRS_LIMITS.maxFileBytes);
  const bytes = Buffer.from(await file.arrayBuffer());
  let meta: Record<string, unknown> = {};
  const rawMeta = form.get('meta');
  if (typeof rawMeta === 'string' && rawMeta) {
    try {
      const parsed = JSON.parse(rawMeta);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) meta = parsed;
    } catch {
      throw new ReferenceError('invalidInput', 'The form’s fields are not JSON', { field: 'meta' });
    }
  }
  return { fileName: (file.name || 'upload').slice(0, 300), text: bytes.toString('utf8'), fileBytes: bytes.length, meta };
}

export const optionalInt = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) ? value : typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : null);
// How the file reached the page: dropped or chosen, or handed over by the VRS browser extension (browser-extension/vrs-importer)
export const importMethodOf = (value: unknown): 'file' | 'browserExtension' => (value === 'browserExtension' ? 'browserExtension' : 'file');
export const optionalString = (value: unknown): string | null => (typeof value === 'string' ? value : null);
