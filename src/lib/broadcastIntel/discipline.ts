import { readCars } from '@/lib/carData';

// The listener's car's discipline from Car Data (NASCAR, Sports Car, Formula Car...), for vocabulary that fits only
// some kinds of racing; matched by the exact name, ignoring case, never a similar one. Cached 10 minutes; null when
// unknown or unreadable, which offers only vocabulary for every discipline.

const g = globalThis as unknown as { broadcastIntelDisciplines?: { at: number; byName: Map<string, string> } };
const TTL_MS = 10 * 60_000;

export async function disciplineOf(carName: string | null | undefined): Promise<string | null> {
  if (!carName) return null;
  const now = Date.now();
  if (!g.broadcastIntelDisciplines || now - g.broadcastIntelDisciplines.at > TTL_MS) {
    try {
      const cars = await readCars();
      g.broadcastIntelDisciplines = { at: now, byName: new Map(cars.filter((c) => c.racingDiscipline).map((c) => [c.name.toLowerCase(), c.racingDiscipline as string])) };
    } catch {
      g.broadcastIntelDisciplines = { at: now - TTL_MS + 60_000, byName: g.broadcastIntelDisciplines?.byName ?? new Map() };
    }
  }
  return g.broadcastIntelDisciplines.byName.get(carName.toLowerCase()) ?? null;
}
