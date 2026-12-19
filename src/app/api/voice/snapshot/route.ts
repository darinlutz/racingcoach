import { NextResponse } from 'next/server';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { getProfileChoice } from '@/lib/liveRadio/commsStore';
import { factsContext } from '@/lib/liveRadio/context';
import { factsDigest } from '@/lib/liveRadio/rules';
import { readRadioSnapshot } from '@/lib/liveRadio/snapshot';
import { getCurrentUser } from '@/lib/session';
import { getUnits } from '@/lib/unitsServer';

// GET /api/voice/snapshot: the Live Radio tab's Session Intelligence panel (docs/live-radio.md): the signed-in driver's
// own live session from server memory, the same snapshot the engineering tools answer from, plus the facts the tab
// sends the agent as a contextual update when their digest changes. No user ID is taken: it's always the session's own.
// While the radio is connected the tab polls POST /api/voice/desk instead, which answers the same and the radio desk.

export async function GET(request: Request) {
  const user = await getCurrentUser();
  const text = getDictionary(await getLanguage(user)).liveRadio;
  if (!user) return NextResponse.json({ error: text.api.logIn }, { status: 401 });
  try {
    const units = await getUnits(user);
    const { snapshot, engineer } = await readRadioSnapshot(user.id, units);
    // ?profile=1: the driver's communication profile choice too (null: automatic), read once when the tab opens
    const withProfile = new URL(request.url).searchParams.get('profile') === '1';
    return NextResponse.json(
      {
        ...(withProfile ? { profileChoice: await getProfileChoice(user.id) } : {}),
        snapshot,
        driverName: user.userName,
        digest: factsDigest(
          snapshot.live
            ? {
                lap: snapshot.lap,
                position: snapshot.position,
                onTrack: snapshot.onTrack,
                onPitRoad: snapshot.onPitRoad,
                flag: snapshot.flag?.flag ?? null,
                fuelLaps: snapshot.fuel?.lapsOfFuel ?? null,
                sessionType: snapshot.sessionType,
              }
            : null
        ),
        context: factsContext(engineer, units),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('Live Radio snapshot error:', error);
    return NextResponse.json({ error: text.refusals.failed }, { status: 500 });
  }
}
