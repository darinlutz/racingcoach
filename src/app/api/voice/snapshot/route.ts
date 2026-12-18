import { NextResponse } from 'next/server';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { factsContext } from '@/lib/liveRadio/context';
import { factsDigest } from '@/lib/liveRadio/rules';
import { readRadioSnapshot } from '@/lib/liveRadio/snapshot';
import { getCurrentUser } from '@/lib/session';
import { getUnits } from '@/lib/unitsServer';

// GET /api/voice/snapshot: the Live Radio tab's Session Intelligence panel (docs/live-radio.md): the signed-in driver's
// own live session from server memory, the same snapshot the engineering tools answer from, plus the facts the tab
// sends the agent as a contextual update when their digest changes. No user ID is taken: it's always the session's own.

export async function GET() {
  const user = await getCurrentUser();
  const text = getDictionary(await getLanguage(user)).liveRadio;
  if (!user) return NextResponse.json({ error: text.api.logIn }, { status: 401 });
  try {
    const units = await getUnits(user);
    const { snapshot, engineer } = await readRadioSnapshot(user.id, units);
    return NextResponse.json(
      {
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
