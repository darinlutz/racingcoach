import { NextResponse } from 'next/server';
import { command, studioState } from '@/lib/carEnhancement/store';
import { commandSchema, StudioError } from '@/lib/carEnhancement/rules';
import { apiText } from '@/lib/i18n/server';
import { readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

const notFound = async (user: Awaited<ReturnType<typeof getCurrentUser>>) =>
  NextResponse.json({ error: (await apiText(user)).adminOnly }, { status: 404 });

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return notFound(user);
  const id = Number(new URL(request.url).searchParams.get('modelId'));
  try {
    return NextResponse.json(await studioState(Number.isSafeInteger(id) && id > 0 ? id : 0), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    console.error('Car enhancement studio read error:', error);
    return NextResponse.json({ error: 'Failed to load studio' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return notFound(user);
  try {
    const parsed = commandSchema.safeParse(await readJsonLimited(request, 200_000));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
    const revisionId = await command(parsed.data, user.id);
    return NextResponse.json({ ok: true, revisionId });
  } catch (error) {
    if (error instanceof StudioError) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('Car enhancement studio command error:', error);
    return NextResponse.json({ error: 'Failed to update studio' }, { status: 500 });
  }
}
