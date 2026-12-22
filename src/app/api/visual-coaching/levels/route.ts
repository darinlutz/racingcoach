import { NextResponse } from 'next/server';
import { readJsonLimited } from '@/lib/requestBody';
import { DEFAULT_LEVEL_BANDS } from '@/lib/visualCoaching/progressRules';
import { readLevelBands, saveLevelBands } from '@/lib/visualCoaching/progressStore';
import { visualCoachingViewer } from '../guard';

// The Driver Rating where each Visual Coaching teaching level starts (docs/visual-coaching.md, Phase 6; "SiteSettings"
// key visual_coaching_levels). GET the levels and the defaults (anyone who may use Visual Coaching); PUT { levels },
// Admins only (403 for a Gold member).
export async function GET() {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ levels: await readLevelBands(), defaults: DEFAULT_LEVEL_BANDS });
}

export async function PUT(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!ctx.admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const body = await readJsonLimited(request, 1024).catch(() => null);
  const { problems, value } = await saveLevelBands(body?.levels, ctx.user.id);
  if (problems.length) return NextResponse.json({ error: problems.join('; '), problems }, { status: 400 });
  return NextResponse.json({ levels: value });
}
