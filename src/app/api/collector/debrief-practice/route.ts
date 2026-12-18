import { MAX_SPEECH_CHARS } from '@/lib/coachVoice';
import { authenticateCollector } from '@/lib/collectorKeys';
import { readLatestPractice } from '@/lib/debriefHistory';
import { canUseInCarCoach } from '@/lib/roles';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { findTrackByKey, readTracks } from '@/lib/tracks';
import { getUserById } from '@/lib/users';

import { getTargetLapInfo, targetLapTrackName } from '@/lib/targetLap';
import { weatherBriefing } from '@/lib/targetBriefing';
import { sameTrackName } from '@/lib/lapData';
import { practiceSentences } from '@/lib/practiceItems';

export async function GET(request: Request) {
  const userId = await authenticateCollector(request);
  if (userId === null) return Response.json({ error: 'Missing or unknown upload key' }, { status: 401 });
  const user = await getUserById(userId);
  if (!user || !canUseInCarCoach(user) || !(await getEnableAiFeatures())) {
    return Response.json({ error: 'In-Car AI Coach unavailable' }, { status: 403 });
  }
  const params = new URL(request.url).searchParams;
  const car = params.get('car')?.trim();
  const track = findTrackByKey(await readTracks(), params.get('key'))?.name ?? params.get('track')?.trim();
  if (!car || !track || car.length > 200 || track.length > 200) {
    return Response.json({ error: 'Expected car and track' }, { status: 400 });
  }
  const [practice, target] = await Promise.all([
    readLatestPractice(userId, track, car),
    getTargetLapInfo(userId),
  ]);
  const targetTrack = target && targetLapTrackName(target.fileName);
  const lines = target?.weather && targetTrack && sameTrackName(targetTrack, track)
    ? weatherBriefing(user.preferredLanguage, user.units === 'metric', target.weather, params) : [];
  for (const item of practice.slice(0, 2)) {
    // For cards saved before radio summaries, use just the drill from the second sentence.
    const action = item.radio?.trim() || practiceSentences(item.text, user.preferredLanguage).at(-1);
    if (action) lines.push(`${item.area}: ${action}`.slice(0, MAX_SPEECH_CHARS));
  }
  return Response.json(lines, { headers: { 'Cache-Control': 'private, no-store' } });
}
