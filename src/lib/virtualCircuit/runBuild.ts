import path from 'node:path';
import { query } from '../db.ts';
import { closedTrackOutline, type TrackOutline } from '../trackOutlines.ts';
import { bakeLandscape } from './bakeLandscape.ts';
import { draftBuiltCircuit } from './buildTrack.ts';
import { catalogByCircuit, catalogByTrackKey, listUnbuiltTracks, saveCatalog, sharedLandscapeFor } from './catalog.ts';
import { circuitIdFromKey } from './circuitId.ts';
import { readMeasuredPit } from './measuredPitStore.ts';
import { landscapeBoxFromPoints } from './landscapeBox.ts';
import type { LandscapeSource } from './landscape.ts';
import { circuitForTrackKey } from './registry.ts';
import { appendVersion } from './studioStore.ts';
import type { VirtualCircuitConfig } from './types.ts';

export type BuildTrackResult = {
  config: VirtualCircuitConfig;
  landscape: LandscapeSource;
  sharedFrom: string | null;
  downloaded: boolean;
};

const USGS = 'Esri, Vantor, Earthstar Geographics, GIS User Community · USGS 3DEP';
const COPERNICUS = 'Esri, Vantor, Earthstar Geographics, GIS User Community · Contains modified Copernicus DEM data (2021)';

export async function runBuildTrack(trackKey: string, userId: number): Promise<BuildTrackResult> {
  const key = trackKey.trim();
  if (!key) throw new Error('Missing track');
  if (circuitForTrackKey(key) || await catalogByTrackKey(key)) {
    throw new Error('This layout already has a Virtual Circuit');
  }
  const unbuilt = (await listUnbuiltTracks()).find(track => track.key.toLowerCase() === key.toLowerCase());
  if (!unbuilt) throw new Error('Build Track needs an approved line (Track Map Manager) and an exact outline');
  const [track] = await query<{ track_name: string; track_category: string | null; track_outline: TrackOutline }>(
    `SELECT track_name, track_category, track_outline FROM racingcoach."Tracks" WHERE lower(track_key) = lower($1)`,
    [key],
  );
  const outline = track?.track_outline ? closedTrackOutline(track.track_outline) : track?.track_outline;
  if (!outline || outline.kind !== 'latlon' || !outline.points?.length || !outline.alts?.length) {
    throw new Error('An exact outline with altitudes is required');
  }
  const id = circuitIdFromKey(key);
  if (await catalogByCircuit(id)) throw new Error('This layout already has a Virtual Circuit');
  const shared = sharedLandscapeFor(outline.points);
  let landscape: LandscapeSource;
  let sharedFrom: string | null = null;
  let downloaded = false;
  if (shared) {
    landscape = { ...shared.source };
    sharedFrom = shared.id;
  } else {
    const box = landscapeBoxFromPoints(outline.points);
    if (!box) throw new Error('Could not fit a landscape box around this outline');
    landscape = {
      base: `/assets/circuits/${id}/v1`,
      ...box,
      credit: box.elevation === 'usgs-3dep' ? USGS : COPERNICUS,
      retrieved: new Date().toISOString().slice(0, 10),
    };
    // On Render this write is on the instance disk; commit the baked folder if the venue must survive a deploy.
    const dest = path.join(process.cwd(), 'public', 'assets', 'circuits', id, 'v1');
    await bakeLandscape(id, landscape, dest);
    downloaded = true;
  }
  const config = draftBuiltCircuit({
    id,
    name: track.track_name,
    key,
    category: track.track_category,
    points: outline.points,
    alts: outline.alts,
    landscape,
    sharedFrom,
    measuredPit: await readMeasuredPit(key),
  });
  await saveCatalog({
    circuit: id, trackKey: key, name: config.name, config, landscape, landscapeSharedFrom: sharedFrom,
  }, userId);
  const saved = await appendVersion(config, 0, userId);
  return { config: saved ?? config, landscape, sharedFrom, downloaded };
}
