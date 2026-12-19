import { query } from './db';
import { closedTrackOutline } from './fixTrackLine.ts';
import { lapSamplesFromText } from './lapData';
import { altitudesPlausible, outlineLengthFeet } from './trackDataTrust';

export { closedTrackOutline, fixTrackLineAtStartFinish, fix_track_line_at_start_finish } from './fixTrackLine.ts';

// Each track's outline, for Live Racing's maps (the Live Racing page and the collector's Live Racing tab): where the
// car is at every step around the lap, on its racingcoach."Tracks" row (track_outline, JSONB). Live telemetry has
// no track positions (iRacing only writes Lat/Lon to its .ibt files), so a car on the map is placed by its live
// LapDistPct on this outline. It's made once per track from the first clean lap (no pit road, no off-track)
// uploaded with track positions (collectorLaps.ts), or from laps already stored (backfillTrackBounds).
//
// Until a track has one, the collector draws an approximate outline from the car's own speed and yaw rate over a
// clean lap (LiveRacing.cs) and sends it with its live position; that one is only kept with the driver's live
// state (liveRacing.ts), in meters east and north of an arbitrary start and turned an arbitrary way.

// Points around the lap: point i is at LapDistPct i / OUTLINE_POINTS
export const OUTLINE_POINTS = 500;

// "latlon": [latitude, longitude] in degrees, north up, and (alts) each point's altitude in meters above sea level,
// from iRacing's Alt, for the Live Racing 3D map's hills; outlines saved before altitudes were kept have none until a
// lap gives them (saveOutlineAltitudes). "meters": [east, north] in meters, the collector's approximate outline
export type TrackOutline = { kind: 'latlon' | 'meters'; points: [number, number][]; alts?: number[] };

// The share of the lap's steps that must have samples for an outline (the rest are filled in between them)
const MIN_COVERAGE = 0.9;

// Each step's average of the channels over the samples where valid says so, gaps filled in a straight line between
// the steps either side, round the start/finish line too; null when too few steps have samples
function stepAverages(pcts: number[], channels: number[][], valid: (i: number) => boolean): number[][] | null {
  const sums = Array.from({ length: OUTLINE_POINTS }, () => new Array<number>(channels.length + 1).fill(0));
  for (let i = 0; i < pcts.length; i++) {
    if (!Number.isFinite(pcts[i]) || !valid(i)) continue;
    const step = Math.floor((((pcts[i] % 1) + 1) % 1) * OUTLINE_POINTS) % OUTLINE_POINTS;
    channels.forEach((channel, c) => (sums[step][c] += channel[i]));
    sums[step][channels.length]++;
  }
  const count = channels.length;
  const filled = sums.map((s, i) => (s[count] > 0 ? i : -1)).filter((i) => i >= 0);
  if (filled.length < OUTLINE_POINTS * MIN_COVERAGE) return null;
  const values = sums.map((s) => (s[count] > 0 ? s.slice(0, count).map((v) => v / s[count]) : new Array<number>(count).fill(NaN)));
  for (let k = 0; k < filled.length; k++) {
    const from = filled[k];
    const to = filled[(k + 1) % filled.length];
    const gap = (to - from + OUTLINE_POINTS) % OUTLINE_POINTS;
    for (let g = 1; g < gap; g++) {
      const t = g / gap;
      const [a, b] = [values[from], values[to]];
      values[(from + g) % OUTLINE_POINTS] = a.map((v, c) => v + (b[c] - v) * t);
    }
  }
  return values;
}

// An outline from samples of one lap: each step's average position, gaps filled in a straight line between the
// steps either side. pcts may be unwrapped (past 1 at the end of the lap). null when the lap doesn't cover enough
// of the track.
export function outlineFromSamples(pcts: number[], xs: number[], ys: number[]): [number, number][] | null {
  const valid = (i: number) => Number.isFinite(xs[i]) && Number.isFinite(ys[i]) && !(xs[i] === 0 && ys[i] === 0);
  return stepAverages(pcts, [xs, ys], valid)?.map(([x, y]): [number, number] => [x, y]) ?? null;
}

// Each outline step's altitude (m) from samples of one lap with track positions, the same steps as outlineFromSamples;
// null when the lap has too few altitudes (Garage 61 exports and live laps have none)
export function altitudesFromSamples(pcts: number[], lats: number[], lons: number[], alts: number[]): number[] | null {
  const valid = (i: number) =>
    Number.isFinite(lats[i]) && Number.isFinite(lons[i]) && !(lats[i] === 0 && lons[i] === 0) && Number.isFinite(alts[i]);
  return stepAverages(pcts, [alts], valid)?.map(([alt]) => Math.round(alt * 100) / 100) ?? null;
}

// The outline of a lap CSV with Lat/Lon columns, rounded to about 1 cm, with its altitudes when the lap has them and
// they're plausible (altitudesPlausible); null without enough positions
export function lapCsvOutline(csv: string): TrackOutline | null {
  const { pcts, lats, lons, alts } = lapSamplesFromText(csv);
  const points = outlineFromSamples(pcts, lats, lons);
  if (!points) return null;
  const rounded = points.map(([lat, lon]): [number, number] => [Math.round(lat * 1e7) / 1e7, Math.round(lon * 1e7) / 1e7]);
  const altitudes = altitudesFromSamples(pcts, lats, lons, alts);
  return closedTrackOutline({
    kind: 'latlon',
    points: rounded,
    ...(altitudes && altitudesPlausible(altitudes, outlineLengthFeet(rounded)) ? { alts: altitudes } : {}),
  });
}

// Several laps' outlines as one, for tracks without a clean lap (src/lib/trackOutlineMedian.ts)
export { medianOutline, MIN_MEDIAN_LAPS } from './trackOutlineMedian';

// Whether the track with this key has no outline yet (so a clean lap with track positions should give it)
export async function trackNeedsOutline(trackKey: string | null): Promise<boolean> {
  if (!trackKey) return false;
  const rows = await query(
    `SELECT 1 FROM racingcoach."Tracks" WHERE lower(track_key) = lower($1) AND track_outline IS NULL LIMIT 1`,
    [trackKey]
  );
  return rows.length > 0;
}

// Saves a track's outline, unless it already has one (the first clean lap's is kept)
export async function saveTrackOutline(trackKey: string, outline: TrackOutline | null): Promise<void> {
  if (!outline) return;
  const closed = closedTrackOutline(outline);
  await query(
    `UPDATE racingcoach."Tracks" SET track_outline = $2, updated_at = now()
     WHERE lower(track_key) = lower($1) AND track_outline IS NULL`,
    [trackKey, JSON.stringify(closed)]
  );
}

// Whether the track with this key has an outline without altitudes, which a lap with them should give
export async function trackNeedsAltitudes(trackKey: string | null): Promise<boolean> {
  if (!trackKey) return false;
  const rows = await query(
    `SELECT 1 FROM racingcoach."Tracks" WHERE lower(track_key) = lower($1) AND track_outline->>'kind' = 'latlon'
       AND NOT (track_outline ? 'alts') LIMIT 1`,
    [trackKey]
  );
  return rows.length > 0;
}

// Adds altitudes to a track's outline that has none (each step's, so they line up with its points whichever lap
// gave them); one already there is kept, like the outline
export async function saveOutlineAltitudes(trackKey: string, alts: number[] | null | undefined): Promise<void> {
  if (!alts || alts.length !== OUTLINE_POINTS) return;
  await query(
    `UPDATE racingcoach."Tracks" SET track_outline = jsonb_set(track_outline, '{alts}', $2::jsonb), updated_at = now()
     WHERE lower(track_key) = lower($1) AND track_outline->>'kind' = 'latlon'
       AND jsonb_array_length(track_outline->'points') = ${OUTLINE_POINTS} AND NOT (track_outline ? 'alts')`,
    [trackKey, JSON.stringify(alts)]
  );
}

export type LiveTrack = {
  name: string;
  // iRacing's length of the track, or null when no lap has sent it
  lengthFeet: number | null;
  outline: TrackOutline | null;
  // Track Data's focus areas, as shares of the lap (an area can run over the start/finish line, end < start)
  areas: { name: string; start: number; end: number }[];
};

// The track with this iRacing track key (e.g. "monza full"), for Live Racing; null when there's no such track.
// The caller has run ensureUserSchema.
export async function readLiveTrack(trackKey: string): Promise<LiveTrack | null> {
  const [track] = await query<{ id: number; track_name: string; track_length_feet: number | null; track_outline: TrackOutline | null }>(
    `SELECT id, track_name, track_length_feet, track_outline FROM racingcoach."Tracks" WHERE lower(track_key) = lower($1) LIMIT 1`,
    [trackKey]
  );
  if (!track) return null;
  const areas = await query<{ name: string; start_point: number; end_point: number }>(
    'SELECT name, start_point, end_point FROM racingcoach."TrackFocusAreas" WHERE track_id = $1 ORDER BY position',
    [track.id]
  );
  return {
    name: track.track_name,
    lengthFeet: track.track_length_feet == null ? null : Math.round(Number(track.track_length_feet)),
    outline: track.track_outline ? closedTrackOutline(track.track_outline) : track.track_outline,
    areas: areas.map((a) => ({ name: a.name, start: Number(a.start_point), end: Number(a.end_point) })),
  };
}

// Which of these track keys have a saved outline, cached a minute so the collector's live updates (twice a second)
// don't each ask the database
const outlineKnown = new Map<string, { saved: boolean; until: number }>();
export async function hasSavedOutline(trackKey: string): Promise<boolean> {
  const key = trackKey.toLowerCase();
  const cached = outlineKnown.get(key);
  if (cached && cached.until > Date.now()) return cached.saved;
  const rows = await query(
    'SELECT 1 FROM racingcoach."Tracks" WHERE lower(track_key) = $1 AND track_outline IS NOT NULL LIMIT 1',
    [key]
  );
  const saved = rows.length > 0;
  outlineKnown.set(key, { saved, until: Date.now() + 60_000 });
  return saved;
}

// Rewrites stored Track Data outlines so the start/finish seam is continuous. New outlines go through
// saveTrackOutline / lapCsvOutline already; this is the one-shot pass for layouts recorded before that.
export async function closeStoredTrackOutlines(): Promise<number> {
  const rows = await query<{ id: number; track_outline: TrackOutline }>(
    `SELECT id, track_outline FROM racingcoach."Tracks" WHERE track_outline IS NOT NULL`
  );
  let changed = 0;
  for (const row of rows) {
    const outline = row.track_outline;
    if (!outline?.points?.length) continue;
    const closed = closedTrackOutline(outline);
    if (JSON.stringify(closed) === JSON.stringify(outline)) continue;
    await query(`UPDATE racingcoach."Tracks" SET track_outline = $2, updated_at = now() WHERE id = $1`, [
      row.id,
      JSON.stringify(closed),
    ]);
    changed += 1;
  }
  return changed;
}
