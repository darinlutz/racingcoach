import { NextResponse } from 'next/server';
import { readRaceDirectorSettings, saveRaceDirectorSettings } from '@/lib/raceDirector/access';
import { settingsProblem } from '@/lib/raceDirector/settings';
import { readUsage } from '@/lib/raceDirector/store';
import { readVideoUsage } from '@/lib/raceDirector/videoStore';
import { readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404 });

// AI Race Director's settings (who has it, how long races are kept) and what it stores. Admins only, 404 otherwise
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return notFound();
  try {
    const [settings, usage, videos] = await Promise.all([readRaceDirectorSettings(), readUsage(), readVideoUsage()]);
    return NextResponse.json({ settings, usage, videos });
  } catch (error) {
    console.error('AI Race Director admin error:', error);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return notFound();
  const body = await readJsonLimited(request, 4096).catch(() => null);
  const problem = settingsProblem(body);
  if (problem) return NextResponse.json({ error: 'invalid', field: problem }, { status: 400 });
  try {
    return NextResponse.json({ settings: await saveRaceDirectorSettings(body, user.id) });
  } catch (error) {
    console.error('AI Race Director settings error:', error);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
