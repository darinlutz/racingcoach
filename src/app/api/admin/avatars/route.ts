import { NextResponse } from 'next/server';
import { avatarConfiguration, characterId, providerStatus } from '@/lib/avatars/provider';
import { avatarSettingsProblems } from '@/lib/avatars/rules';
import { getAvatarSettings, readAvatarOverview, setAvatarSettings } from '@/lib/avatars/store';
import { readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// The AI Avatars admin area (docs/ai-avatars.md). Admins only, 404 otherwise. GET: the settings, Runway's status, what's
// configured (never a key) and this month's usage. PUT { settings }: saves them whole, 400 with the fields that are wrong.
async function admin() {
  const user = await getCurrentUser();
  return user && isAdmin(user.role) ? user : null;
}
const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404 });

export async function GET() {
  if (!(await admin())) return notFound();
  try {
    const [settings, status, overview] = await Promise.all([getAvatarSettings(), providerStatus('raceCoach'), readAvatarOverview()]);
    return NextResponse.json(
      { settings, status, overview, configured: avatarConfiguration('raceCoach'), characterId: characterId('raceCoach') },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    console.error('AI Avatars admin error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to read AI avatars' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const user = await admin();
  if (!user) return notFound();
  const body = await readJsonLimited(request, 4096).catch(() => null);
  const problems = avatarSettingsProblems(body?.settings);
  if (problems.length) return NextResponse.json({ problems }, { status: 400 });
  try {
    return NextResponse.json({ settings: await setAvatarSettings(body.settings, user.id) });
  } catch (error) {
    console.error('AI Avatars settings error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to save the settings' }, { status: 500 });
  }
}
