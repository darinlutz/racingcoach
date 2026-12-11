import { NextResponse } from 'next/server';
import { listProviders, updateProvider } from '@/lib/expertReferences/store';
import { NO_STORE, optionalString, referenceAdmin, referenceErrorResponse } from '@/lib/expertReferences/routes';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';

// Provider Settings (docs/expert-references.md): the telemetry providers and their channel registry. Admin role only;
// anyone else 404.
//   GET   the providers, each with its channels
//   PUT   { providerId, enabled? } turns a provider's imports on or off
//         { providerId, channel: { providerChannel, validation?: 'validated' | 'observed' | 'unverified', notes? } }
//         changes a channel's validation status (what validation and the coaching features trust) and notes
export async function GET() {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    return NextResponse.json({ providers: await listProviders(viewer) }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference providers');
  }
}

export async function PUT(request: Request) {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
    const providerId = optionalString(body?.providerId);
    if (!providerId) return NextResponse.json({ code: 'invalidInput' }, { status: 400 });
    const channel = body.channel && typeof body.channel === 'object' && typeof body.channel.providerChannel === 'string'
      ? {
          providerChannel: body.channel.providerChannel as string,
          validation: optionalString(body.channel.validation) ?? undefined,
          notes: 'notes' in body.channel ? optionalString(body.channel.notes) : undefined,
        }
      : undefined;
    const provider = await updateProvider(viewer, providerId, { enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined, channel });
    return NextResponse.json({ provider }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference provider update');
  }
}
