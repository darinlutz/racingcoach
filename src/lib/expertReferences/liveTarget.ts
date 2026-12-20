import { query } from '../db';
import type { EngineerSnapshot } from '../liveRacing';
import { readEngineerSnapshot } from '../liveRacing';
import { isAdmin } from '../roles';
import { getTargetLapInfo, readTargetLap } from '../targetLap';
import { weatherFromReferenceConditions, type TargetLapWeather } from '../targetLapWeather';
import type { TargetLap } from '../targetLapTargets';
import { liveConditions, pickLiveReference } from './engineerReference';
import { referenceLapFileName } from './lapCsv';
import { liveCarFromParams, liveTargetRefusal, type LiveTargetRefusal } from './liveTargetRules';
import { ensureExpertReferenceSchema, readReferenceFile, type Viewer } from './store';

// The collector's live target (docs/expert-references.md): the lap the overlay's targets, the brake beeps and the
// Target Telemetry window are measured from. Normally the user's Target Lap. An Admin who turns on Live target on
// the Expert References page gets the expert reference of exactly the car, track layout and simulator being driven
// instead, the same one the engineers pick (pickLiveReference: the preferred reference, then the live conditions and
// quality, never the lap time), once liveTargetRules.ts finds it lines up with the track; otherwise their Target Lap,
// as before. Read through the library's visibility check every time, so a reference no longer shared is never used.
// Its file name follows the RacingCoach naming, so the routes' "is this lap of this track" checks work as for any
// Target Lap, and the collector's window shows the expert's lap by name.

type BriefingTarget = { fileName: string; simulator: string; weather: TargetLapWeather | null };
export type LiveTarget<T = TargetLap & { simulator: string }> = {
  lap: T | null;
  source: 'targetLap' | 'expertReference';
  // Why the expert reference wasn't used while Live target is on; null otherwise
  fallback: LiveTargetRefusal | 'noLiveCar' | 'noMatch' | 'failed' | null;
};

export async function readLiveTargetSetting(userId: number): Promise<boolean> {
  await ensureExpertReferenceSchema();
  const [row] = await query<{ live_target: boolean }>('SELECT live_target FROM racingcoach."ExpertReferenceSettings" WHERE user_id = $1', [userId]);
  return row?.live_target ?? false;
}

export async function saveLiveTargetSetting(viewer: Viewer, on: boolean): Promise<boolean> {
  if (!isAdmin(viewer.role)) throw new Error('Admins only');
  await ensureExpertReferenceSchema();
  await query(
    `INSERT INTO racingcoach."ExpertReferenceSettings" (user_id, live_target, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (user_id) DO UPDATE SET live_target = EXCLUDED.live_target, updated_at = now()`,
    [viewer.id, on]
  );
  return on;
}

// The reference's lap CSV, kept so the brake beeps' reloads every 2 minutes don't each fetch it from storage. By
// reference and content, for half an hour; the visibility check still runs on every use (listReferences)
const CACHE_MS = 30 * 60_000;
const CACHE_MAX = 4;
const csvCache = new Map<string, { at: number; csv: string }>();

async function referenceCsv(viewer: Viewer, id: string, contentHash: string): Promise<string> {
  const key = `${id}:${contentHash}`;
  const cached = csvCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.csv;
  const { content } = await readReferenceFile(viewer, id, 'csv');
  if (csvCache.size >= CACHE_MAX) csvCache.delete(csvCache.keys().next().value!);
  csvCache.set(key, { at: Date.now(), csv: content });
  return content;
}

// The car being driven: from the request (collectors from 1.122.0), else the live update when it's of this track
function liveCar(params: URLSearchParams, trackKey: string, snapshot: EngineerSnapshot | null) {
  const fromRequest = liveCarFromParams(params);
  if (fromRequest.car) return { ...fromRequest, simulator: fromRequest.simulator ?? 'iracing' };
  const update = snapshot?.update;
  if (!update?.car || update.trackKey?.toLowerCase() !== trackKey.toLowerCase()) return null;
  const myCarIdx = snapshot!.field?.myCarIdx ?? null;
  const carPath = myCarIdx === null ? null : (snapshot!.field?.cars.find((c) => c.idx === myCarIdx)?.details?.carPath ?? null);
  return { car: update.car, carPath, simulator: update.simulator ?? 'iracing' };
}

// The live target for a collector request about a track: params are the request's (key=, and car=, carPath=, sim=
// from newer collectors), trackLengthFeet Track Data's length of the layout. Never throws for the reference: any
// failure is logged and the Target Lap used
export function collectorLiveTarget(user: Viewer, params: URLSearchParams, trackLengthFeet: number | null): Promise<LiveTarget> {
  return resolveLiveTarget(user, params, trackLengthFeet, readTargetLap);
}

// Use exactly the overlay's reference selection. For a saved target the briefing needs only metadata.
export async function collectorBriefingTarget(user: Viewer, params: URLSearchParams, trackLengthFeet: number | null) {
  return (await resolveLiveTarget<BriefingTarget>(user, params, trackLengthFeet, getTargetLapInfo)).lap;
}

async function resolveLiveTarget<T>(
  user: { id: number; role: string },
  params: URLSearchParams,
  trackLengthFeet: number | null,
  saved: (userId: number) => Promise<T | null>,
): Promise<LiveTarget<T | (TargetLap & BriefingTarget)>> {
  const targetLap = async (fallback: LiveTarget['fallback']): Promise<LiveTarget<T>> => ({ lap: await saved(user.id), source: 'targetLap', fallback });
  if (!isAdmin(user.role)) return targetLap(null);
  const trackKey = params.get('key')?.trim();
  try {
    if (!trackKey || !(await readLiveTargetSetting(user.id))) return targetLap(null);
    const snapshot = readEngineerSnapshot(user.id);
    const car = liveCar(params, trackKey, snapshot);
    if (!car) return targetLap('noLiveCar');
    const viewer = { id: user.id, role: user.role };
    const picked = await pickLiveReference(viewer, { ...car, trackKey, conditions: liveConditions(snapshot) });
    if (!picked) return targetLap('noMatch');
    const { ref } = picked;
    const refusal = liveTargetRefusal(ref, trackLengthFeet);
    if (refusal) {
      console.warn(`Expert reference live target: reference ${ref.id} not used for user ${user.id} (${refusal})`);
      return targetLap(refusal);
    }
    const csv = await referenceCsv(viewer, ref.id, ref.contentHash);
    const fileName =
      ref.lapFileName ??
      referenceLapFileName({
        driver: ref.expertDriverName,
        car: ref.carName,
        track: ref.trackName,
        lapSeconds: ref.lapTimeMs ? ref.lapTimeMs / 1000 : (csv.split('\n').length - 2) / 60,
        id: ref.id,
      });
    return { lap: { fileName, csv, simulator: ref.simulator, weather: weatherFromReferenceConditions(ref.conditions) }, source: 'expertReference', fallback: null };
  } catch (error) {
    console.error('Expert reference live target failed, using the Target Lap:', error instanceof Error ? error.message : error);
    return targetLap('failed');
  }
}
