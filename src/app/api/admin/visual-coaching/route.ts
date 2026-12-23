import { NextResponse } from 'next/server';
import { readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { readVisualCoachingOverview } from '@/lib/visualCoaching/adminReport';
import { DEFAULT_SETTINGS } from '@/lib/visualCoaching/entitlementRules';
import { readVisualCoachingSettings, saveVisualCoachingSettings } from '@/lib/visualCoaching/entitlements';

// The Visual Coaching admin area (docs/visual-coaching.md, Phase 7). Admins only, 404 otherwise.
// GET: this month's Overview, the settings (entitlements per membership level, templates, caps and cost limit) and
// their defaults. PUT { settings }: saves them whole, 400 with the fields that are wrong.
async function admin() {
  const user = await getCurrentUser();
  return user && isAdmin(user.role) ? user : null;
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const settings = await readVisualCoachingSettings();
    const overview = await readVisualCoachingOverview(settings);
    return NextResponse.json({ overview, settings, defaults: DEFAULT_SETTINGS }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Visual Coaching admin overview error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to read Visual Coaching' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const user = await admin();
  if (!user) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = (await readJsonLimited(request, 8192).catch(() => null)) as { settings?: unknown } | null;
  try {
    const { problems, value } = await saveVisualCoachingSettings(body?.settings, user.id);
    if (problems.length) return NextResponse.json({ error: problems.join(', '), problems }, { status: 400 });
    return NextResponse.json({ settings: value });
  } catch (error) {
    console.error('Visual Coaching settings save error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to save the settings' }, { status: 500 });
  }
}
