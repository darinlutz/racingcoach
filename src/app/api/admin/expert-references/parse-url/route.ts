import { NextResponse } from 'next/server';
import { NO_STORE, optionalString, referenceAdmin } from '@/lib/expertReferences/routes';
import { parseVrsUrl } from '@/lib/expertReferences/vrsProvider';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';

// Reads a VRS Driving Analyzer URL's parts (docs/expert-references.md, import method B). Never fetches it: a URL is
// not authorization to the telemetry behind it, which needs the owner's own signed-in VRS session (method A, the
// browser extension, or a file saved from it, method C). Admin role only; anyone else 404.
//   POST { url }  answers { ok, normalized, host, route, tokens, params } or { ok: false, reason }
export async function POST(request: Request) {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
  const url = optionalString(body?.url);
  if (!url) return NextResponse.json({ code: 'invalidInput' }, { status: 400 });
  return NextResponse.json(parseVrsUrl(url), { headers: NO_STORE });
}
