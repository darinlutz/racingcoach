import { NextResponse } from 'next/server';
import { askRacingCoach } from '@/lib/aiCoach';
import { aiErrorResponse } from '@/lib/aiErrors';
import { getDictionary } from '@/lib/i18n/server';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { readJsonLimited } from '@/lib/requestBody';
import { canUseExpertLaps } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { getEnableAiFeatures } from '@/lib/siteSettings';

export const maxDuration = 60;

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse(null, { status: 401 });
  const t = getDictionary(user.preferredLanguage);
  if (!canUseExpertLaps(user) || !(await getEnableAiFeatures())) return new NextResponse(null, { status: 403 });
  const body = await readJsonLimited(request, 8192).catch(() => null);
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (!question || question.length > 1000 || question.includes('\0')) return new NextResponse(null, { status: 400 });
  let limit: AiRateLimit | null = null;
  try {
    limit = await aiRateLimit(request, 'debriefCoach', user);
    if (limit.response) return limit.response;
    return NextResponse.json(await limit.track(() => askRacingCoach(user, question, body.conversation === true)));
  } catch (error) {
    await limit?.refund();
    return aiErrorResponse(error, t.coachChat.failed, t.api.aiOutOfCredits);
  }
}
