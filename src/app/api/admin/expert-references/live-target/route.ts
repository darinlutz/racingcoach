import { NextResponse } from 'next/server';
import { readLiveTargetSetting, saveLiveTargetSetting } from '@/lib/expertReferences/liveTarget';
import { NO_STORE, referenceAdmin, referenceErrorResponse } from '@/lib/expertReferences/routes';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';

// Live target (docs/expert-references.md): whether this Admin's collector takes its live target (the overlay's
// targets, the brake beeps, the Target Telemetry window) from the matching expert reference instead of their Target
// Lap (src/lib/expertReferences/liveTarget.ts). Each Admin's own setting. Admin role only; anyone else 404.
//   GET   { liveTarget }
//   PUT   { liveTarget: boolean }
export async function GET() {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    return NextResponse.json({ liveTarget: await readLiveTargetSetting(viewer.id) }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference live target');
  }
}

export async function PUT(request: Request) {
  const { viewer, notFound } = await referenceAdmin();
  if (!viewer) return notFound();
  try {
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
    if (typeof body?.liveTarget !== 'boolean') return NextResponse.json({ code: 'invalidInput' }, { status: 400 });
    return NextResponse.json({ liveTarget: await saveLiveTargetSetting(viewer, body.liveTarget) }, { headers: NO_STORE });
  } catch (error) {
    return referenceErrorResponse(error, 'Expert reference live target update');
  }
}
