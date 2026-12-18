import { NextResponse } from 'next/server';
import { z } from 'zod';
import { authenticateCollector } from '@/lib/collectorKeys';
import { looksLikeWav, MAX_RADIO_BYTES, transcribeRadio } from '@/lib/driverRadio';
import { engineerAnswer } from '@/lib/engineeringTeam';
import { DEFAULT_LANGUAGE } from '@/lib/i18n/languages';
import { getDictionary } from '@/lib/i18n/server';
import { recordDriverRadio } from '@/lib/liveRacing';
import { forwardDriverRadio } from '@/lib/liveRadio/radioDesk';
import { radioActive } from '@/lib/liveRadio/presence';
import { suggestFromRadio } from '@/lib/memory/myMemories';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { canUseVoiceAi } from '@/lib/roles';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { BodyTooLargeError, readBodyLimited } from '@/lib/requestBody';
import { getUserById } from '@/lib/users';

// The engineer may look through the session's laps with the Debrief Coach's tools (several model calls)
export const maxDuration = 60;

const lapIdsSchema = z.array(z.uuid()).max(30);

// Driver Radio (src/lib/driverRadio.ts): the collector's recording of what the driver said while holding the radio
// button, as the request body (a WAV file, Content-Type audio/wav). Authenticated with the upload key as a bearer
// token, like /api/collector/laps. Answers { text, shared, reply, engineer }: the words, in the driver's Preferred
// Language (empty when nothing was heard), and whether they went to the Live Racing page (only while the driver is
// live). 403 { code: 'aiFeaturesDisabled' } while the Admin page's Enable AI Features is off, and 403
// { code: 'membershipRequired' } for anyone but Silver and Gold members and Admins (canUseVoiceAi).
//
// With ?engineer=1 (collectors from 1.58.0) the Race Engineer (src/lib/raceEngineer.ts) answers too: reply is what
// it says back, for the collector to say in the coach voice, or null when what was said needs no answer; laps= (the
// session's uploaded clientLapIds, comma separated, oldest first) lets it look at where time is lost. engineer is
// 'answered', 'silent', 'membershipRequired' (Silver and Gold members and Admins only, like the In-Car AI Coach),
// 'rateLimited' or 'failed'; the transcription is answered whatever happens to the reply. A question about the car's
// setup or handling the Race Engineer hands to the Setup Engineer (src/lib/setupEngineer.ts), rate limited on its own
// as setupEngineer; its answer comes back as reply the same way, with setupEngineer: true. A question about pit
// strategy or fuel it hands to the Race Strategist (src/lib/raceStrategist.ts; Gold members and Admins only, anyone else
// hears coachSpeech.strategistGoldOnly from the Race Engineer), rate limited as raceStrategist, whose
// answer comes back with raceStrategist: true. The collector says each of those two in its own voice, picked on the
// Account page (POST /api/collector/speech with { speaker }). While the driver's Live Radio is connected, engineer is
// 'liveRadio' and reply null: the words go to the unified Race Engineer on the radio instead (docs/live-radio.md).
// The team's answers are src/lib/engineeringTeam.ts's.
export async function POST(request: Request) {
  let limit: AiRateLimit | null = null;
  let failed = getDictionary(DEFAULT_LANGUAGE).api.driverRadioFailed;
  try {
    const userId = await authenticateCollector(request);
    const user = userId === null ? null : await getUserById(userId);
    if (!user) {
      return NextResponse.json({ error: 'Missing or unknown upload key' }, { status: 401 });
    }
    // The collector shows these messages in the Radio window, so they're in the driver's language
    const text = getDictionary(user.preferredLanguage ?? DEFAULT_LANGUAGE).api;
    failed = text.driverRadioFailed;
    if (!(await getEnableAiFeatures())) {
      return NextResponse.json({ error: text.driverRadioOff, code: 'aiFeaturesDisabled' }, { status: 403 });
    }
    if (!canUseVoiceAi(user)) {
      return NextResponse.json({ error: text.driverRadioMembersOnly, code: 'membershipRequired' }, { status: 403 });
    }
    // Reading stops past the cap (src/lib/requestBody.ts), so a huge body can't fill the server's memory
    const audio = await readBodyLimited(request, MAX_RADIO_BYTES).catch((error) => {
      if (error instanceof BodyTooLargeError) return null;
      throw error;
    });
    if (!audio || audio.length > MAX_RADIO_BYTES) {
      return NextResponse.json({ error: text.driverRadioTooLong }, { status: 413 });
    }
    if (!looksLikeWav(audio)) {
      return NextResponse.json({ error: text.driverRadioNotWav }, { status: 400 });
    }

    limit = await aiRateLimit(request, 'driverRadio', user);
    if (limit.response) return limit.response;
    const said = await transcribeRadio(audio, user.preferredLanguage ?? DEFAULT_LANGUAGE);
    const shared = said ? recordDriverRadio(user.id, said) !== null : false;
    limit = null;
    // Memories the driver might keep (My Memories' suggestions); queued, never waited on
    if (said) void suggestFromRadio(user.id, said);

    const params = new URL(request.url).searchParams;
    if (!said || params.get('engineer') !== '1') return NextResponse.json({ text: said, shared });
    // Live Radio connected: the unified Race Engineer (the ElevenLabs agent) is the driver's one voice, so what was
    // said goes to it through the Live Radio tab and the collector says nothing (engineer 'liveRadio')
    if (radioActive(user.id)) {
      forwardDriverRadio(user.id, said);
      return NextResponse.json({ text: said, shared, reply: null, engineer: 'liveRadio' });
    }
    const lapIds = lapIdsSchema.safeParse((params.get('laps') ?? '').split(',').filter(Boolean));
    return NextResponse.json({ text: said, shared, ...(await engineerAnswer(request, user, said, lapIds.success ? lapIds.data : [])) });
  } catch (error) {
    console.error('Driver Radio error:', error);
    await limit?.refund();
    return NextResponse.json({ error: failed }, { status: 502 });
  }
}

