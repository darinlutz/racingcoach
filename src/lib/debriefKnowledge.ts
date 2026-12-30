import { debriefLapDetails, type LapViewer } from './collectorLaps';
import type { DebriefKnowledge, DebriefSession } from './debriefCoach';
import { readPastDebriefs, readRecentDebriefAdvice } from './debriefHistory';
import { readDriverFile } from './driverFile';
import { conditionsFromRecordedLap } from './expertReferences/conditions';
import { engineerExpertReference, withTimeout } from './expertReferences/engineerReference';
import { sameTrackName } from './lapData';
import { COACH_MEMORY_TIMEOUTS } from './memory/coachMemory';
import { practiceFollowUp } from './practiceFollowUp';
import { readLatestProgressNote } from './progressNotes/progressNote';
import { isAdmin } from './roles';
import type { Units } from './units';
import type { User } from './users';

// What the Debrief Coach knows beyond the laps: the driver file every coach shares (driverFile.ts), what its last
// debriefs here said and how their practice went, the latest progress note when it's of this track and car, and the
// Expert Reference (Admins only). The user comes from the session, never the request. lapIds are the recorded laps'
// clientLapIds, which the page sends beside the session; dropped files have none.

const REFERENCE_TIMEOUT_MS = 6000;

const orElse = <T>(what: string, promise: Promise<T>, fallback: T): Promise<T> =>
  promise.catch((error) => {
    console.warn(`Debrief coach: could not read ${what}:`, error instanceof Error ? error.message : error);
    return fallback;
  });

export async function readDebriefKnowledge(user: User, session: DebriefSession, lapIds: string[], units: Units): Promise<DebriefKnowledge> {
  const viewer: LapViewer = { id: user.id, role: user.role };
  const laps = await orElse('the recorded laps', debriefLapDetails(viewer, lapIds), []);
  // A Coach or Admin debriefing another driver's laps: what's known about the signed-in user isn't about that driver.
  // The Target Lap still is: the session's targets come from it
  const ownLaps = laps.every((lap) => lap.userId === user.id);
  const newest = laps.at(-1) ?? null;
  const { track, car } = session;

  const [file, recentAdvice, past, note, expertReference] = await Promise.all([
    readDriverFile(user, {
      question:
        `Session debrief at ${track}, focus areas ${session.areas.map((area) => area.name).join(', ')}. ` +
        'The driver’s goals, what they are working on and how they like to be coached.',
      car,
      place: { trackKey: newest?.trackKey ?? null, track },
      timeoutMs: COACH_MEMORY_TIMEOUTS.debrief,
    }),
    ownLaps ? orElse('recent debriefs', readRecentDebriefAdvice(user.id, track, car), []) : [],
    ownLaps ? orElse('past practice', readPastDebriefs(user.id, track, car), []) : [],
    ownLaps ? orElse('the progress note', readLatestProgressNote(user.id), null) : null,
    // Exactly this car, layout and simulator, ranked for the conditions the newest lap was driven in
    isAdmin(user.role) && newest?.trackKey
      ? withTimeout(
          engineerExpertReference(
            { id: user.id, role: user.role },
            {
              simulator: newest.simulator,
              car: newest.car,
              carPath: newest.carKey,
              trackKey: newest.trackKey,
              conditions: conditionsFromRecordedLap(newest.conditions),
            },
            units
          ),
          REFERENCE_TIMEOUT_MS
        )
      : null,
  ]);
  const noteIsHere =
    note !== null &&
    note.car.trim().toLowerCase() === car.trim().toLowerCase() &&
    [track, newest?.track ?? ''].some((name) => name !== '' && sameTrackName(note.track, name));
  return {
    instructions: ownLaps ? file.instructions : '',
    memory: ownLaps ? file.memory : '',
    targetLap: file.targetLap,
    recentAdvice,
    practice: practiceFollowUp(past, session),
    progressNote: noteIsHere ? { endedAt: note.endedAt, note: note.note } : null,
    expertReference,
  };
}
