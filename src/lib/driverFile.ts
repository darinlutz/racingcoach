import { ratingCoachContext } from './driverRating/coachContext';
import { summarizeTargetLap, type EngineerTargetLap } from './engineerTargetLap';
import { COACH_MEMORY_TIMEOUTS, coachMemory } from './memory/coachMemory';
import { lapFileNameParts, readTargetLap } from './targetLap';
import { findTrackByKey, readTracks, toLapTrack } from './tracks';
import { DEFAULT_UNITS } from './units';
import { getInCarCoachInstructions, type User } from './users';

// The driver file: what every coach should know about the driver before it answers, read in one place so the coaches
// can't know different things about the same driver. Used by the Race Engineer (Driver Radio and Live Radio's
// consult tool, src/lib/engineeringTeam.ts), Talk to Coach (src/lib/aiCoach.ts) and the Debrief Coach
// (src/lib/debriefKnowledge.ts); the other coaches are to follow.
//   instructions  the driver's My In-Car AI Coach Instructions
//   memory        their memories and the shared ones (with AI Memory consent), then their Driver Rating: a block that
//                 starts the driver's message (memoryRule in coachingGuidance.ts)
//   targetLap     their Target Lap, measured in the focus areas of the track they're at
// The user comes from the session or upload key, never a request. Nothing here throws except reading the instructions.

export type DriverFile = { instructions: string; memory: string; targetLap: EngineerTargetLap | null };

// Where the driver is, or last was: the simulator's track key and name; null when it isn't known
export type DriverPlace = { trackKey: string | null; track: string } | null;

export async function readDriverFile(
  user: User,
  about: { question: string; car: string | null; place: DriverPlace; timeoutMs?: number }
): Promise<DriverFile> {
  const timeoutMs = about.timeoutMs ?? COACH_MEMORY_TIMEOUTS.live;
  const [instructions, memory, rating, targetLap] = await Promise.all([
    getInCarCoachInstructions(user.id),
    coachMemory(user.id, about.car ? `${about.question} (${about.car})` : about.question, timeoutMs),
    ratingCoachContext(user, timeoutMs),
    driverTargetLap(user, about.place).catch((error) => {
      console.error('Driver file: failed to read the Target Lap:', error);
      return null;
    }),
  ]);
  return { instructions, memory: [memory, rating].filter(Boolean).join('\n'), targetLap };
}

// The driver's Target Lap against the track they're at (src/lib/engineerTargetLap.ts), measured in its focus areas
async function driverTargetLap(user: User, place: DriverPlace): Promise<EngineerTargetLap> {
  const lap = await readTargetLap(user.id);
  if (!lap) return { status: 'none' };
  const trackData = place?.trackKey ? findTrackByKey(await readTracks(), place.trackKey) : undefined;
  return summarizeTargetLap(
    lap,
    lapFileNameParts(lap.fileName),
    trackData ? toLapTrack(trackData) : null,
    [place?.track ?? '', trackData?.name ?? ''],
    user.units ?? DEFAULT_UNITS
  );
}
