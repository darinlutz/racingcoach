import { NextResponse } from 'next/server';
import { AvatarProviderError } from '@/lib/avatars/provider';
import { isAvatarCharacter } from '@/lib/avatars/rules';
import { accessTo, startAvatar } from '@/lib/avatars/store';
import { MeteredServicesStoppedError } from '@/lib/meteredServices';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { readJsonLimited } from '@/lib/requestBody';
import { getCurrentUser } from '@/lib/session';
import { getEnableAiFeatures } from '@/lib/siteSettings';

// POST /api/avatars/session { character }: starts a Runway character for the signed-in driver (docs/ai-avatars.md) and
// answers what the browser needs to join its private room: a five-minute token for that room only. The character's
// Runway ID comes from the server, never the request. A refusal answers { reason }, and the page carries on voice only.
export const maxDuration = 30;

const STATUS = { off: 404, notConfigured: 503, notIncluded: 403, busy: 429, budget: 429 } as const;
const refuse = (reason: string, status: number) => NextResponse.json({ reason }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse(null, { status: 401 });
  const body = await readJsonLimited(request, 512).catch(() => null);
  if (!isAvatarCharacter(body?.character)) return new NextResponse(null, { status: 400 });
  let limit: AiRateLimit | null = null;
  try {
    if (!(await getEnableAiFeatures())) return refuse('off', 404);
    const refusal = await accessTo(user, body.character);
    if (refusal) return refuse(refusal, STATUS[refusal]);
    limit = await aiRateLimit(request, 'aiAvatar', user);
    if (limit.response) return limit.response;
    const started = await startAvatar(user, body.character);
    if ('refusal' in started) {
      await limit.refund();
      return refuse(started.refusal, STATUS[started.refusal]);
    }
    return NextResponse.json(started, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    await limit?.refund();
    if (error instanceof MeteredServicesStoppedError) return refuse('off', 503);
    console.error('AI avatar start error:', error instanceof AvatarProviderError ? `${error.code} ${error.message}` : error instanceof Error ? error.message : error);
    return refuse('provider', 502);
  }
}
