import { NextResponse } from 'next/server';
import { labAdmin, labBody, unavailable } from '@/lib/aiLab/routeHelpers';
import { parsePlatformSettings } from '@/lib/agentPlatform/rules';
import { getSettings, saveSettings } from '@/lib/agentPlatform/store';

export async function GET() {
  const { denied } = await labAdmin();
  if (denied) return denied;
  try {
    return NextResponse.json({ settings: await getSettings() });
  } catch (error) {
    return unavailable(error);
  }
}

export async function PUT(request: Request) {
  const { user, denied } = await labAdmin();
  if (denied) return denied;
  const body = await labBody(request);
  if (body instanceof NextResponse) return body;
  try {
    const settings = await saveSettings(parsePlatformSettings(body.settings ?? body), user.id);
    return NextResponse.json({ settings });
  } catch (error) {
    return unavailable(error);
  }
}
