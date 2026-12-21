// Track Data's measured pit road and pit lane (`"Tracks".pit_road`), filled from a driven pit lap. Never rewrites an
// exact outline. A complete measurement is kept; Reset Learned Map clears it with the outline so the next map can
// learn pit again. Track Studio published layouts are not rewritten.

import { query } from '../db.ts';
import { lapSamplesFromText } from '../lapData.ts';
import { closedTrackOutline, type TrackOutline } from '../trackOutlines.ts';
import { mergeMeasuredPit, measuredPitComplete, pitLaneFromFlags, pitRoadFromPositions, type MeasuredPit } from './measuredPit.ts';

export { measuredPitComplete, withMeasuredPit, pitDefFromMeasured } from './measuredPit.ts';
export type { MeasuredPit };

export async function ensurePitRoadColumn() {
  await query('ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS pit_road JSONB');
}

export async function readMeasuredPit(trackKey: string): Promise<MeasuredPit | null> {
  await ensurePitRoadColumn();
  const [row] = await query<{ pit_road: MeasuredPit | null }>(
    `SELECT pit_road FROM racingcoach."Tracks" WHERE lower(track_key) = lower($1) LIMIT 1`,
    [trackKey],
  );
  return row?.pit_road ?? null;
}

export async function clearMeasuredPit(trackId: number) {
  await ensurePitRoadColumn();
  await query(`UPDATE racingcoach."Tracks" SET pit_road = NULL, updated_at = now() WHERE id = $1`, [trackId]);
}

export async function learnMeasuredPit(input: {
  trackKey: string | null;
  csv: string;
  pitRoad: boolean;
  offTrack: boolean;
  pitLaneEntryPct?: number | null;
  pitLaneExitPct?: number | null;
}): Promise<void> {
  const key = input.trackKey?.trim();
  if (!key || (!input.pitRoad && input.pitLaneEntryPct == null && input.pitLaneExitPct == null)) return;
  try {
    await ensurePitRoadColumn();
    const [track] = await query<{ pit_road: MeasuredPit | null; track_outline: TrackOutline | null }>(
      `SELECT pit_road, track_outline FROM racingcoach."Tracks" WHERE lower(track_key) = lower($1) LIMIT 1`,
      [key],
    );
    if (!track) return;
    if (measuredPitComplete(track.pit_road)) return;
    let incoming: MeasuredPit = pitLaneFromFlags({
      entryPct: input.pitLaneEntryPct,
      exitPct: input.pitLaneExitPct,
    });
    const outline = track.track_outline ? closedTrackOutline(track.track_outline) : null;
    if (outline?.kind === 'latlon' && outline.points.length >= 10 && input.pitRoad && !input.offTrack) {
      const { pcts, lats, lons } = lapSamplesFromText(input.csv);
      const samples = pcts.map((pct, i) => ({ pct, lat: lats[i], lon: lons[i] }));
      const lane = {
        from: incoming.lane?.from ?? track.pit_road?.lane?.from,
        to: incoming.lane?.to ?? track.pit_road?.lane?.to,
      };
      incoming = mergeMeasuredPit(incoming, pitRoadFromPositions(outline.points, samples, lane));
    }
    if (!incoming.from && !incoming.to && !incoming.lane) return;
    const merged = mergeMeasuredPit(track.pit_road, incoming);
    if (measuredPitComplete(track.pit_road)) return;
    await query(
      `UPDATE racingcoach."Tracks" SET pit_road = $2::jsonb, updated_at = now()
       WHERE lower(track_key) = lower($1) AND (pit_road IS NULL OR pit_road IS DISTINCT FROM $2::jsonb)`,
      [key, JSON.stringify(merged)],
    );
  } catch (error) {
    console.error('Learn measured pit error:', error);
  }
}

