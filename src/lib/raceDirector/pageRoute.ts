import { NextResponse } from 'next/server';
import { ABUSE_LIMITS, limitReached, recordAttempt } from '../abuseGuards';
import { BodyTooLargeError } from '../requestBody';
import type { User } from '../users';
import { raceDirectorUser } from './access';
import { isUuid, RaceRefusedError } from './store';

// What every /api/race-director/* route starts and ends with: 404 to anyone who can't use AI Race Director, for an ID
// that isn't one, and for a race that isn't theirs (work answers null). Errors are codes the page has words for
export async function pageRoute(
  options: { ids?: string[]; changes?: boolean; analyzes?: boolean }, work: (user: User, ids: string[]) => Promise<NextResponse | null>
): Promise<NextResponse> {
  const notFound = () => NextResponse.json({ error: 'notFound' }, { status: 404 });
  try {
    const user = await raceDirectorUser();
    if (!user || options.ids?.some((id) => !isUuid(id))) return notFound();
    const limit = options.analyzes ? ABUSE_LIMITS.raceDirectorAnalysesPerHour : options.changes ? ABUSE_LIMITS.raceDirectorChangesPerHour : null;
    if (limit) {
      const key = `race-director-${options.analyzes ? 'analyses' : 'changes'}:${user.id}`;
      if (limitReached(key, limit)) return NextResponse.json({ error: 'tooMany' }, { status: 429 });
      recordAttempt(key);
    }
    const response = (await work(user, options.ids ?? [])) ?? notFound();
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: 'invalid' }, { status: 413 });
    if (error instanceof RaceRefusedError) return error.reason === 'notFound' ? notFound() : NextResponse.json({ error: error.reason }, { status: 422 });
    console.error('AI Race Director error:', error);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}

// What the store answered, as the page gets it
export function answer(result: object | null | 'stale', name: string): NextResponse | null {
  if (result === null) return null;
  if (result === 'stale') return NextResponse.json({ error: 'stale' }, { status: 409 });
  if ('invalid' in result && result.invalid === 'tooLong') return NextResponse.json({ error: 'tooLong' }, { status: 400 });
  if ('invalid' in result) return NextResponse.json({ error: 'invalid', field: result.invalid }, { status: 400 });
  return NextResponse.json({ [name]: result });
}
