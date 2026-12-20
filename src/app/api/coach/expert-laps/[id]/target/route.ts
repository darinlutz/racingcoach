import { NextResponse } from 'next/server';
import { readExpertLap } from '@/lib/expertLaps';
import { referenceIdOf } from '@/lib/expertReferences/routes';
import { setPublishedLapAsTarget } from '@/lib/expertReferences/store';
import { apiText } from '@/lib/i18n/server';
import { canCoach, canUseExpertLaps } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { setTargetLap } from '@/lib/targetLap';

// The Expert Laps Set Target button (the Coach page and the nav bar's Expert Laps page): copies the Expert Lap
// into the signed-in user's Target Lap (src/lib/targetLap.ts). Answers { targetLap: { fileName, setAt } }.
// Silver and Gold members, plus staff using the Coach page.

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params) {
  const user = await getCurrentUser();
  const t = await apiText(user);
  try {
    if (!user || (!canUseExpertLaps(user) && !canCoach(user.role))) {
      return NextResponse.json({ error: t.adminOnly }, { status: 404 });
    }
    const { id } = await params;
    const lap = /^\d{1,9}$/.test(id) ? await readExpertLap(Number(id)) : null;
    const targetLap = lap ? await setTargetLap(user.id, lap.fileName, lap.csv, null, lap.simulator)
      : referenceIdOf(id) ? await setPublishedLapAsTarget(user.id, id) : null;
    if (!targetLap) {
      return NextResponse.json({ error: t.expertLapNotFound }, { status: 404 });
    }
    console.log(`Expert Lap ${id} set as the Target Lap of user ${user.id}`);
    return NextResponse.json({ targetLap });
  } catch (error) {
    console.error('Expert Lap set target error:', error);
    return NextResponse.json({ error: t.failedSaveTargetLap }, { status: 500 });
  }
}
