import { publishedEnhancement } from '@/lib/carEnhancement/store';
import { NextResponse } from 'next/server';
import { CAR_KEY, normalizeCarKey } from '@/lib/carViews/assetRules';
import { carPathForName } from '@/lib/carModels/carPathByName';
import { FALLBACK_CAR_KEY, readActiveCarModel } from '@/lib/carModels/carModelStore';
import { apiText, getDictionary } from '@/lib/i18n/server';
import { getCurrentUser } from '@/lib/session';
import { getTvSession } from '@/lib/tvAuth';

// The 3D model a page shows for a car (docs/car-models.md): ?carKey=<iRacing car path> answers { model, resolvedBy },
// the car's active, approved version (how to load and place it, and its author's credit), or { model: null }, when
// the page shows the generic car. A lap with no car path (a dropped Garage 61 file, the Target Lap) may send
// ?carName= instead, which is looked up only by an exact name in IRACING_CARS (carPathByName.ts), never a similar one.
// A car with no active model, or a lap with no car path or known name (no parameters at all), gets the fallback car's
// model (FALLBACK_CAR_KEY, the McLaren 720S GT3 EVO) with resolvedBy 'fallback', and the generic car only while that
// has no active model either. Signed-in users and paired TVs (TV Broadcast Mode's 3D Virtual Circuit) only; visitors
// get the generic car. The browser keeps the answer five minutes.
const CACHE = { 'Cache-Control': 'private, max-age=300' };

export async function GET(request: Request) {
  const user = (await getCurrentUser()) ?? (await getTvSession())?.user ?? null;
  if (!user) return NextResponse.json({ error: (await apiText(null)).logInAi, code: 'logIn' }, { status: 401 });
  const t = getDictionary(user.preferredLanguage).setups.carModels.errors;
  const params = new URL(request.url).searchParams;
  const byKey = normalizeCarKey(params.get('carKey') ?? '');
  const byName = byKey ? null : carPathForName((params.get('carName') ?? '').slice(0, 200));
  const key = byKey || byName || '';
  try {
    const exact = CAR_KEY.test(key) ? await readActiveCarModel(key) : null;
    const model = exact ?? await readActiveCarModel(FALLBACK_CAR_KEY);
    const resolvedBy = exact ? (byKey ? 'carKey' : 'carName') : model ? 'fallback' : null;
    if (model && params.get('enhanced') === '1') {
      const enhanced = await publishedEnhancement(model.id).catch(error => {
        console.warn('Enhanced model unavailable', error);
        return null;
      });
      return NextResponse.json({ model: enhanced ? { ...model, enhanced } : model, resolvedBy }, {
        headers: { 'Cache-Control': 'private, no-store' },
      });
    }
    return NextResponse.json({ model, resolvedBy }, { headers: CACHE });
  } catch (error) {
    console.error('Car model read error:', error);
    return NextResponse.json({ error: t.failed }, { status: 500 });
  }
}
