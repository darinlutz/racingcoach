import { NextResponse } from 'next/server';
import { z } from 'zod';
import { commentate } from '@/lib/announcerCommentary';
import { apiText } from '@/lib/i18n/server';
import { canUseVoiceAi } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { readJsonLimited } from '@/lib/requestBody';
import { getEnableAiFeatures } from '@/lib/siteSettings';

const bodySchema = z.object({
  driverId: z.number().int().positive(),
  // The number of the newest race event already announced (or skipped)
  after: z.number().int().min(0),
  lead: z.boolean(),
  color: z.boolean(),
  // The Trackside & Pit Lane Reporter (src/lib/reporter/), heard only when the Admin's rollout gives it to the listener
  reporter: z.boolean().optional(),
});

// Live Racing's Race Announcers (src/lib/raceAnnouncer.ts): the race events of a driver the signed-in user may watch
// that are newer than after (src/lib/liveRacing.ts), commentated as the Commentary Director decides
// (src/lib/broadcastDirector.ts) by the RaceAnnouncer agent in the user's Preferred Language, following their Race
// Announcer Instructions and Race Broadcast preferences, and each line spoken by the Lead or Color Announcer (only
// those turned on, lead and color) in the voices picked on the Account page (commentate in
// src/lib/announcerCommentary.ts, shared with TV Broadcast Mode). Answers
// { seq, lines: [{ speaker, text, audio, intensity, priority, ttlMs, durationMs, volume, elevenLabs, cue }], replaceQueued, engineBed },
// audio a base64 WAV; cue the camera cue of the moment the line is about, or null (CameraCue in src/lib/broadcastCues.ts: { kind, user, carIdx, rivalIdx, holdMs }), the same on every line of a commentary; seq is the newest event's number, to send as after next time. No AI call when the Director picks
// nothing. 404 when the driver isn't live or can't be watched; 403 { code: 'membershipRequired' } for anyone but Silver
// and Gold members and Admins (canUseVoiceAi).
export async function POST(request: Request) {
  const user = await getCurrentUser();
  const t = await apiText(user);
  try {
    if (!user) {
      return NextResponse.json({ error: t.logInLiveRacing }, { status: 401 });
    }
    if (!(await getEnableAiFeatures())) {
      return NextResponse.json({ error: t.raceAnnouncersDisabled, code: 'aiFeaturesDisabled' }, { status: 403 });
    }
    if (!canUseVoiceAi(user)) {
      return NextResponse.json({ error: t.raceAnnouncersMembersOnly, code: 'membershipRequired' }, { status: 403 });
    }
    const parsed = bodySchema.safeParse(await readJsonLimited(request, 256 * 1024).catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Expected { driverId, after, lead, color }' }, { status: 400 });
    }
    const result = await commentate({ request, user, ...parsed.data, format: 'wav' });
    if (result.kind === 'notLive') {
      return NextResponse.json({ error: t.driverNotLive }, { status: 404 });
    }
    if (result.kind === 'refused') return result.response;
    // Only TV Broadcast Mode's commentary is ever held
    if (result.kind === 'held') return NextResponse.json({ seq: result.seq, lines: [], replaceQueued: false });
    return NextResponse.json({ seq: result.seq, lines: result.lines, replaceQueued: result.replaceQueued, engineBed: result.engineBed });
  } catch (error) {
    console.error('Race Announcer error:', error);
    return NextResponse.json({ error: t.failedRaceAnnouncer }, { status: 502 });
  }
}
