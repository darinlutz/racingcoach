import { MAX_SPEECH_CHARS } from '@/lib/coachVoice';
import { authenticateCollector } from '@/lib/collectorKeys';
import { readLatestPractice } from '@/lib/debriefHistory';
import { canUseInCarCoach } from '@/lib/roles';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { findTrackByKey, readTracks } from '@/lib/tracks';
import { getUserById } from '@/lib/users';

// One radio caption per practice card. Keep long drills within the speech endpoint's limit.
function radioLines({ area, text }: { area: string; text: string }) {
  let remaining = `${area}: ${text}`;
  const lines = [];
  while (remaining.length > MAX_SPEECH_CHARS) {
    const space = remaining.lastIndexOf(' ', MAX_SPEECH_CHARS);
    const end = space > 0 ? space : MAX_SPEECH_CHARS;
    lines.push(remaining.slice(0, end));
    remaining = remaining.slice(end).trimStart();
  }
  return [...lines, remaining];
}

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
  const practice = await readLatestPractice(userId, track, car);
  return Response.json(practice.flatMap(radioLines), { headers: { 'Cache-Control': 'private, no-store' } });
}
