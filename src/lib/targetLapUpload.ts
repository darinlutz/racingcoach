// Saves a lap CSV as the signed-in user's Target Lap (PUT /api/account/target-lap), from Debrief Coach's
// Target Lap card and Set Target buttons. Throws with the server's message when it isn't saved.

import type { TargetLapWeather } from './targetLapWeather';

export type SavedTargetLap = { fileName: string; setAt: string; weather: TargetLapWeather | null };

// weather: the conditions the lap was driven in, when it's a recorded lap or built from a session's laps
export async function uploadTargetLap(file: File, fallbackError: string, weather?: TargetLapWeather | null, simulator?: string): Promise<SavedTargetLap> {
  const form = new FormData();
  form.append('file', file);
  if (simulator) form.append('simulator', simulator);
  if (weather) form.append('weather', JSON.stringify(weather));
  const res = await fetch('/api/account/target-lap', { method: 'PUT', body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || fallbackError);
  return data.targetLap;
}

// "Garage 61 - Driver - Car - Track - 01.18.683 - ID.csv" or "RacingCoach - ..." -> its parts; null for any
// other name, which is then shown as it is
const LAP_FILE_NAME = /^(.+?) - (.+?) - (.+?) - (.+) - (\d+\.\d{2}\.\d{3}) - ([A-Za-z0-9]+)\.csv$/i;

export function targetLapParts(fileName: string) {
  const match = fileName.match(LAP_FILE_NAME);
  if (!match) return null;
  const [, , driver, car, track, lapTime] = match;
  return { driver, car, track, lapTime };
}
