import { NextResponse } from 'next/server';
import { ABUSE_LIMITS, limitReached, recordAttempt } from '../abuseGuards';
import { DEFAULT_LANGUAGE, type Language } from '../i18n/languages';
import type { Units } from '../units';
import { BodyTooLargeError } from '../requestBody';
import { count } from './metrics';
import { raceDirectorCollector } from './access';
import { RaceRefusedError, type RefusalReason } from './store';

// What every /api/collector/race-director/* route starts and ends with (upload key auth). The collector gives up on a race
// answered 400, 404, 410, 413 or 422 until its next start, stops all of them on 401 and 403, and tries anything else
// again later. Its log is in English, so these are too
const STATUS: Record<RefusalReason, number> = { deleted: 410, notFound: 404, full: 422, tooLarge: 413, invalid: 422, chunksMissing: 409, videoTooLarge: 422, libraryFull: 422, unavailable: 422, recordingOff: 422, productionLimit: 422, videoTooLong: 422, videoTooSharp: 422 };

export async function collectorRoute(request: Request, work: (userId: number, language: Language, units: Units) => Promise<NextResponse>): Promise<NextResponse> {
  try {
    const who = await raceDirectorCollector(request);
    if ('status' in who) return NextResponse.json({ error: who.status === 401 ? 'Missing or unknown upload key' : 'AI Race Director is not available on this account' }, { status: who.status });
    const key = `race-director-uploads:${who.user.id}`;
    if (limitReached(key, ABUSE_LIMITS.raceDirectorUploadsPerHour)) {
      count('refused:tooMany');
      return NextResponse.json({ error: 'Too many uploads; try again later' }, { status: 429, headers: { 'Retry-After': '600' } });
    }
    recordAttempt(key);
    return await work(who.user.id, who.user.preferredLanguage ?? DEFAULT_LANGUAGE, who.user.units);
  } catch (error) {
    count(`refused:${error instanceof BodyTooLargeError ? 'tooLarge' : error instanceof RaceRefusedError ? error.reason : 'error'}`);
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: 'The upload is too large' }, { status: 413 });
    if (error instanceof RaceRefusedError) return NextResponse.json({ error: error.message, code: error.reason }, { status: STATUS[error.reason] });
    console.error('AI Race Director upload error:', error);
    return NextResponse.json({ error: 'Failed to save the race' }, { status: 500 });
  }
}
