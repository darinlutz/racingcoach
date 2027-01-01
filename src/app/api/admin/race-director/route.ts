import { NextResponse } from 'next/server';
import { AI_MODEL_CATEGORIES, type AiFeature } from '@/lib/aiModelList';
import { getAiModels } from '@/lib/aiModels';
import { readRaceDirectorSettings, saveRaceDirectorSettings } from '@/lib/raceDirector/access';
import { readMetrics } from '@/lib/raceDirector/metrics';
import { settingsProblem } from '@/lib/raceDirector/settings';
import { readUsage } from '@/lib/raceDirector/store';
import { readVideoUsage } from '@/lib/raceDirector/videoStore';
import { readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404 });

// AI Race Director's settings (settings.ts), what it stores and what it did lately. Admins only, 404 otherwise
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return notFound();
  try {
    const [settings, usage, videos, metrics, models] = await Promise.all([readRaceDirectorSettings(), readUsage(), readVideoUsage(), readMetrics(), getAiModels()]);
    // Each level's model for it, each named once; AI Model Control changes them
    const named = (feature: AiFeature) => [...new Set(AI_MODEL_CATEGORIES.map((category) => models[category][feature]))];
    return NextResponse.json({ settings, usage, videos, metrics, models: { commentary: named('raceDirectorCommentary'), review: named('raceDirectorReview') } });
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
