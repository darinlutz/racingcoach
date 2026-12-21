// One-off: re-measure Track Data's pit road ends (`"Tracks".pit_road` from/to/side) from the site owner's stored pit
// laps, with pitRoadFromPositions' in-lap/out-lap rule (docs/virtual-circuit.md's Pit road and pit lane). Pit road
// ends saved before that rule could be a lap's start or end rather than where the car left or rejoined the racing
// line, so a track this measures gets its ends from these laps only; the pit lane cones (lane, from the collector's
// OnPitRoad edges, not in lap files) are kept. Runs once per PIT_RULES_VERSION on the live server (startPitRemeasure,
// claimed in "SiteSettings" key pit_remeasure_v<version>) and leaves its report in pit_remeasure_report. Version 1
// re-measured every track; later versions (a change to pitRoadFromPositions) only tracks whose measurement is still
// incomplete but has a pit lane cone, and keep an end these laps don't find.

import { query } from '../db.ts';
import { forEachPitLapCsv } from '../collectorLaps.ts';
import { lapSamplesFromText } from '../lapData.ts';
import { closedTrackOutline, type TrackOutline } from '../trackOutlines.ts';
import { IRACEPLAN_SHARED_ACCOUNTS } from '../users.ts';
import { ensurePitRoadColumn } from './measuredPitStore.ts';
import { circularMedian, measuredPitComplete, mergeMeasuredPit, pitRoadFromPositions, type MeasuredPit } from './measuredPit.ts';

// Raise when pitRoadFromPositions' rules change, so incomplete measurements are taken again from the stored laps
const PIT_RULES_VERSION = 2;
const CLAIM_KEY = `pit_remeasure_v${PIT_RULES_VERSION}`;
const REPORT_KEY = 'pit_remeasure_report';

export type PitRemeasureTrack = {
  trackKey: string;
  trackName: string | null;
  pitLaps: number;
  entry: number | null;
  exit: number | null;
  side: 'left' | 'right' | null;
  before: MeasuredPit | null;
  after: MeasuredPit | null;
};

export type PitRemeasureReport = {
  ranAt: string;
  lapsRead: number;
  measured: PitRemeasureTrack[];
  notMeasured: { trackKey: string; pitLaps: number; reason: string }[];
};

type TrackRow = { track_key: string; track_name: string | null; track_outline: TrackOutline | null; pit_road: MeasuredPit | null };

// A later re-measure takes a track whose measurement isn't complete but has a pit lane cone: without a cone a
// mid-lap run can't be told from pit road, and the measurement can't complete anyway
const needsRemeasure = (pit: MeasuredPit | null | undefined) =>
  !measuredPitComplete(pit) && (pit?.lane?.from != null || pit?.lane?.to != null);

export async function remeasurePitRoads(options: { onlyIncomplete?: boolean } = {}): Promise<PitRemeasureReport> {
  await ensurePitRoadColumn();
  const owners = await query<{ id: number }>(
    `SELECT id FROM racingcoach."Users" WHERE lower(email_address) = ANY($1::text[])`,
    [IRACEPLAN_SHARED_ACCOUNTS.map((email) => email.toLowerCase())],
  );
  const tracks = new Map<string, { row: TrackRow | null; laps: number; froms: number[]; tos: number[]; left: number; right: number }>();
  const trackFor = async (key: string) => {
    const lower = key.toLowerCase();
    let entry = tracks.get(lower);
    if (!entry) {
      const [row] = await query<TrackRow>(
        `SELECT track_key, track_name, track_outline, pit_road FROM racingcoach."Tracks" WHERE lower(track_key) = $1 LIMIT 1`,
        [lower],
      );
      entry = { row: row ?? null, laps: 0, froms: [], tos: [], left: 0, right: 0 };
      tracks.set(lower, entry);
    }
    return entry;
  };
  let lapsRead = 0;
  await forEachPitLapCsv(owners.map((o) => o.id), async (lap) => {
    lapsRead++;
    const track = await trackFor(lap.trackKey);
    track.laps++;
    const outline = track.row?.track_outline ? closedTrackOutline(track.row.track_outline) : null;
    if (outline?.kind !== 'latlon' || outline.points.length < 10) return;
    if (options.onlyIncomplete && !needsRemeasure(track.row?.pit_road)) return;
    const { pcts, lats, lons } = lapSamplesFromText(lap.csv);
    const road = pitRoadFromPositions(
      outline.points,
      pcts.map((pct, i) => ({ pct, lat: lats[i], lon: lons[i] })),
      track.row?.pit_road?.lane,
    );
    if (road.from != null) track.froms.push(road.from);
    if (road.to != null) track.tos.push(road.to);
    if (road.side === 'left') track.left++;
    if (road.side === 'right') track.right++;
  });

  const report: PitRemeasureReport = { ranAt: new Date().toISOString(), lapsRead, measured: [], notMeasured: [] };
  for (const [key, track] of tracks) {
    if (options.onlyIncomplete && !needsRemeasure(track.row?.pit_road)) continue;
    if (!track.row) {
      report.notMeasured.push({ trackKey: key, pitLaps: track.laps, reason: 'no Track Data track with this key' });
      continue;
    }
    const outline = track.row.track_outline ? closedTrackOutline(track.row.track_outline) : null;
    if (outline?.kind !== 'latlon') {
      report.notMeasured.push({ trackKey: track.row.track_key, pitLaps: track.laps, reason: 'no exact outline' });
      continue;
    }
    const entry = circularMedian(track.froms);
    const exit = circularMedian(track.tos);
    if (entry == null && exit == null) {
      report.notMeasured.push({ trackKey: track.row.track_key, pitLaps: track.laps, reason: 'no pit road entry or exit found in its pit laps' });
      continue;
    }
    const side = track.left || track.right ? (track.left >= track.right ? 'left' : 'right') : null;
    const before = track.row.pit_road;
    const found: MeasuredPit = {};
    if (entry != null) found.from = entry;
    if (exit != null) found.to = exit;
    if (side) found.side = side;
    let after: MeasuredPit;
    if (options.onlyIncomplete) {
      // An incomplete measurement: these laps' ends replace its ends, and an end they don't find is kept
      after = mergeMeasuredPit(before, found);
    } else {
      after = found;
      if (before?.lane && (before.lane.from != null || before.lane.to != null)) after.lane = before.lane;
    }
    await query(`UPDATE racingcoach."Tracks" SET pit_road = $2::jsonb, updated_at = now() WHERE lower(track_key) = lower($1)`,
      [track.row.track_key, JSON.stringify(after)]);
    report.measured.push({
      trackKey: track.row.track_key, trackName: track.row.track_name, pitLaps: track.laps, entry, exit, side, before, after,
    });
  }
  report.measured.sort((a, b) => a.trackKey.localeCompare(b.trackKey));
  report.notMeasured.sort((a, b) => a.trackKey.localeCompare(b.trackKey));
  return report;
}

// Once per database: the first live server to claim it runs it, two minutes after starting
export function startPitRemeasure() {
  const run = async () => {
    try {
      const [claimed] = await query<{ key: string }>(
        `INSERT INTO racingcoach."SiteSettings" (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING RETURNING key`,
        [CLAIM_KEY, new Date().toISOString()],
      );
      if (!claimed) return;
      const report = await remeasurePitRoads({ onlyIncomplete: PIT_RULES_VERSION > 1 });
      await query(
        `INSERT INTO racingcoach."SiteSettings" (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [REPORT_KEY, JSON.stringify(report)],
      );
      console.log(`Pit road re-measured: ${report.measured.length} tracks from ${report.lapsRead} pit laps (${report.measured
        .map((t) => `${t.trackKey}${t.entry != null ? ' entry' : ''}${t.exit != null ? ' exit' : ''}`).join(', ')})`);
    } catch (error) {
      // Let it run again at the next start
      await query(`DELETE FROM racingcoach."SiteSettings" WHERE key = $1`, [CLAIM_KEY]).catch(() => {});
      console.error('Pit road re-measure failed:', error);
    }
  };
  setTimeout(run, 2 * 60_000).unref?.();
}
