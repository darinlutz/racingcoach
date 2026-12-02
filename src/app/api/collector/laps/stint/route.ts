import { NextResponse } from 'next/server';
import { readCollectorLapsById } from '@/lib/collectorLaps';
import { getCurrentUser } from '@/lib/session';
import { apiText } from '@/lib/i18n/server';
import { lapFuelTires } from '@/lib/stintFuelTires';

// The most laps one request reads, and how many CSVs are held in memory at once
const MAX_LAPS = 100;
const BATCH = 5;

// GET ?ids=1,2,3: Session Debrief's Fuel & Tires for one stint: each lap's fuel and its tires at the end of the lap,
// worked out from its CSV (lapFuelTires). Only laps the user can see (LapViewer) are answered, like the lap CSVs
// themselves; the rest are left out.
export async function GET(request: Request) {
  const t = await apiText();
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: t.logInRecordedLaps }, { status: 401 });
    }
    const raw = new URL(request.url).searchParams.get('ids') ?? '';
    const ids = [...new Set(raw.split(',').filter((id) => /^\d{1,9}$/.test(id)).map(Number))];
    if (ids.length === 0 || ids.length > MAX_LAPS) {
      return NextResponse.json({ error: t.lapNotFound }, { status: 400 });
    }

    const laps = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      const read = await readCollectorLapsById(user, ids.slice(i, i + BATCH));
      laps.push(...read.map((lap) => ({ id: lap.id, lapNumber: lap.lapNumber, ...lapFuelTires(lap.csv) })));
    }
    return NextResponse.json({ laps }, { headers: { 'Cache-Control': 'private, max-age=300' } });
  } catch (error) {
    console.error('Collector stint fuel and tires error:', error);
    return NextResponse.json({ error: t.failedLoadLap }, { status: 500 });
  }
}
