import { NextResponse } from 'next/server';
import { setAvatarPreference } from '@/lib/avatars/store';
import { readJsonLimited } from '@/lib/requestBody';
import { getCurrentUser } from '@/lib/session';

// PUT /api/avatars/preference { enabled }: the driver's Enable Visual AI Coach switch, saved with their account
export async function PUT(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse(null, { status: 401 });
  const body = await readJsonLimited(request, 256).catch(() => null);
  if (typeof body?.enabled !== 'boolean') return new NextResponse(null, { status: 400 });
  try {
    await setAvatarPreference(user.id, body.enabled);
    return NextResponse.json({ enabled: body.enabled });
  } catch (error) {
    console.error('Visual AI Coach preference error:', error instanceof Error ? error.message : error);
    return new NextResponse(null, { status: 500 });
  }
}
