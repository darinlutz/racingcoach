import type { DebriefSession } from './debriefCoach';

// How the practice items of the driver's last debrief of a track and car have gone, for the next one: each item with
// its focus area's times then and now, worked out here so the coach never judges progress from memory. Pure.

export type PastDebrief = {
  createdAt: Date;
  practice: { area: string; text: string }[];
  // What the saved run measured (DebriefSessions.session); older rows may hold less
  session: { laps?: { lapTime: number }[]; areas?: { name: string; runs: { seconds: number }[] }[] } | null;
};

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// Whether a saved debrief already had one of these laps: running the debrief again on the same laps shows no progress
export function sharesLaps(past: PastDebrief, laps: { lapTime: number }[]): boolean {
  const times = new Set(laps.map((lap) => lap.lapTime.toFixed(3)));
  return (past.session?.laps ?? []).some((lap) => times.has(lap.lapTime.toFixed(3)));
}

function areaTimes(areas: { name: string; runs: { seconds: number }[] }[] | undefined, name: string) {
  const runs = areas?.find((area) => area.name.trim().toLowerCase() === name.trim().toLowerCase())?.runs.map((r) => r.seconds) ?? [];
  return runs.length > 0 ? { best: Math.min(...runs), typical: median(runs) } : null;
}

// The newest debrief with practice items that isn't of these same laps, as lines of facts; none without one
export function practiceFollowUp(past: PastDebrief[], session: Pick<DebriefSession, 'laps' | 'areas'>): string[] {
  const last = past.find((p) => p.practice.length > 0 && !sharesLaps(p, session.laps));
  if (!last) return [];
  return [
    `What your last debrief of this track and car (${last.createdAt.toISOString().slice(0, 10)}) gave the driver to practise, and the area's time then and now:`,
    ...last.practice.map((item) => {
      const then = areaTimes(last.session?.areas, item.area);
      const now = areaTimes(session.areas, item.area);
      const times =
        then && now
          ? `best ${then.best.toFixed(3)} s then, ${now.best.toFixed(3)} s now; typical ${then.typical.toFixed(3)} s then, ${now.typical.toFixed(3)} s now`
          : 'not measured both times';
      return `- ${item.area}: ${JSON.stringify(item.text)} (${times})`;
    }),
  ];
}

export const PRACTICE_FOLLOW_UP_RULE =
  ' The message gives the practice items from the driver\'s last debrief here with the area\'s times then and now. Follow ' +
  'them up: where the times and the technique they asked for improved, credit it in keepDoing with the numbers; where ' +
  'the area still loses the most, say so in that fix\'s problem and give the next step rather than the same words. The ' +
  'track, weather, tires or fuel may differ between the two, so give the change in time without claiming the practice ' +
  'caused it.';
