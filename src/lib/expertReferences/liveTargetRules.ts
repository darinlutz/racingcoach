// Whether an expert reference may be the collector's live target (docs/expert-references.md): the overlay's
// brakepoint, brake pressure, throttle and steering targets, the brake beeps and the Target Telemetry window all
// place the reference's samples on the live lap by LapDistPct alone, so a reference whose lap doesn't line up with
// the track being driven would put every target in the wrong place. Pure.

// How far the reference's lap may be from Track Data's length of the layout now, as a share of it. The reference's
// LapDistPct is its distance over the length it was imported with, so a layout relearned since, or a lap that ran
// long or short (a cut, an off, a different start/finish line), moves every target along the lap
export const LIVE_TARGET_LENGTH_TOLERANCE = 0.01;

export type LiveTargetRefusal =
  | 'archived'
  | 'invalidReference'
  | 'notFullLap'
  | 'noTrackLength'
  | 'importLengthMismatch'
  | 'lapLengthMismatch';

export type LiveTargetCandidate = {
  isArchived: boolean;
  validationStatus: string;
  fullLap: boolean | null;
  // The track length it was imported with, and the distance its lap covered, in meters
  trackLengthM: number | null;
  lapDistanceM: number | null;
};

// null when it may be used; otherwise why not
export function liveTargetRefusal(ref: LiveTargetCandidate, trackLengthFeet: number | null): LiveTargetRefusal | null {
  if (ref.isArchived) return 'archived';
  if (ref.validationStatus === 'invalid') return 'invalidReference';
  if (ref.fullLap !== true) return 'notFullLap';
  const nowM = trackLengthFeet && trackLengthFeet > 0 ? trackLengthFeet * 0.3048 : null;
  if (nowM === null || !ref.trackLengthM) return 'noTrackLength';
  const off = (m: number) => Math.abs(m - nowM) / nowM > LIVE_TARGET_LENGTH_TOLERANCE;
  if (off(ref.trackLengthM)) return 'importLengthMismatch';
  if (ref.lapDistanceM !== null && off(ref.lapDistanceM)) return 'lapLengthMismatch';
  return null;
}

// What the collector's requests say about the car being driven: car= (the car's name as the collector has it),
// carPath= (iRacing's car folder) and sim= (the simulator), sent by collectors from 1.122.0; null for each one
// missing. The live update (liveRacing.ts) is the fallback for older collectors
export function liveCarFromParams(params: URLSearchParams): { car: string | null; carPath: string | null; simulator: string | null } {
  const clean = (name: string, max: number) => {
    const value = params.get(name)?.trim();
    return value && value.length <= max ? value : null;
  };
  const simulator = clean('sim', 20);
  return {
    car: clean('car', 200),
    carPath: clean('carPath', 120),
    simulator: simulator && /^[a-z0-9-]+$/.test(simulator) ? simulator : null,
  };
}
