import { MAX_SPEECH_CHARS } from '@/lib/coachVoice';
import { authenticateCollector } from '@/lib/collectorKeys';
import { readLatestPractice } from '@/lib/debriefHistory';
import { canUseInCarCoach } from '@/lib/roles';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { findTrackByKey, namesSameTrack, readTracks } from '@/lib/tracks';
import { getUserById } from '@/lib/users';

import { lapFileNameParts } from '@/lib/targetLap';
import { collectorBriefingTarget } from '@/lib/expertReferences/liveTarget';
import { targetBriefing } from '@/lib/targetBriefing';
import { practiceSentences, withoutLeadingArea } from '@/lib/practiceItems';
import { takeProgressNoteForRadio } from '@/lib/progressNotes/progressNote';

export async function GET(request: Request) {
  const userId = await authenticateCollector(request);
  if (userId === null) return Response.json({ error: 'Missing or unknown upload key' }, { status: 401 });
  const user = await getUserById(userId);
  if (!user || !canUseInCarCoach(user) || !(await getEnableAiFeatures())) {
    return Response.json({ error: 'In-Car AI Coach unavailable' }, { status: 403 });
  }
  const params = new URL(request.url).searchParams;
  const car = params.get('car')?.trim();
  const mapped = findTrackByKey(await readTracks(), params.get('key'));
  const driving = params.get('track')?.trim();
  const track = mapped?.name ?? driving;
  if (!car || !track || car.length > 200 || track.length > 200) {
    return Response.json({ error: 'Expected car and track' }, { status: 400 });
  }
  const [practice, target] = await Promise.all([
    readLatestPractice(userId, track, car),
    collectorBriefingTarget(user, params, mapped?.lengthFeet ?? null),
  ]);
  const parts = target && lapFileNameParts(target.fileName);
  const lines = target ? targetBriefing(user.preferredLanguage, user.units === 'metric', params, {
    simulator: target.simulator, car: parts?.car, track: parts?.track, weather: target.weather,
    sameTrack: parts?.track ? namesSameTrack(parts.track, driving || track, mapped) : null,
  }) : [];
  // The progress note from the driver's last session, said once: it replaces the debrief's practice items when it was
  // written for this car and track, as it is the newer of the two
  const note = await takeProgressNoteForRadio(userId, user.preferredLanguage, (noteTrack, noteCar) =>
    noteCar.trim().toLowerCase() === car.toLowerCase() && namesSameTrack(noteTrack, driving || track, mapped)
  ).catch((error) => {
    console.error('Progress note for the pit briefing failed:', error);
    return null;
  });
  if (note) {
    for (const line of note.lines) lines.push(line.slice(0, MAX_SPEECH_CHARS));
    if (note.practice.length > 0) return Response.json(lines, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  for (const item of practice.slice(0, 2)) {
    // For cards saved before radio summaries, use just the drill from the second sentence.
    const action = withoutLeadingArea(item.area, item.radio?.trim() || '') ||
      withoutLeadingArea(item.area, practiceSentences(item.text, user.preferredLanguage).at(-1) ?? '');
    if (action) lines.push(`${item.area}: ${action}`.slice(0, MAX_SPEECH_CHARS));
  }
  return Response.json(lines, { headers: { 'Cache-Control': 'private, no-store' } });
}
