// One-time Track Studio build of an unregistered layout: pit road, automatic curbs/runoff/barriers, venue objects
// and trackside cameras from the measured outline. Landscape files are attached separately (catalog.ts).

import { findCorners } from './autoLayout.ts';
import { autoVenueObjects } from './autoVenue.ts';
import { proposeLayout } from './builder.ts';
import { buildTrackLine } from './centerline.ts';
import { buildCircuit } from './generate.ts';
import { elevationName, type LandscapeSource } from './landscape.ts';
import { pitDefFromMeasured, type MeasuredPit } from './measuredPit.ts';
import { rulesPitRoad } from './pitRoad.ts';
import { VIRTUAL_CIRCUIT_FORMAT, type VirtualCircuitConfig } from './types.ts';
import type { LatLon } from '../liveMap3d.ts';

export type BuildTrackInput = {
  id: string;
  name: string;
  key: string;
  category: string | null;
  points: LatLon[];
  alts: number[] | null;
  landscape: LandscapeSource;
  sharedFrom?: string | null;
  measuredPit?: MeasuredPit | null;
};

export function draftBuiltCircuit(input: BuildTrackInput): VirtualCircuitConfig {
  const dirt = input.category === 'Dirt' || input.category === 'Rallycross';
  const oval = input.category === 'Oval';
  const width = oval ? 18 : dirt ? 14 : 12;
  const line = buildTrackLine(input.points, input.alts, { width, smoothing: 1, spacing: 2.5 });
  if (!line) throw new Error('The outline is not a usable closed lap');
  const corners = findCorners(line);
  const pitRoad = pitDefFromMeasured(line.length, input.measuredPit ?? null, rulesPitRoad(line, corners, 0));
  const objects = autoVenueObjects(line, pitRoad, input.name);
  const config: VirtualCircuitConfig = {
    format: VIRTUAL_CIRCUIT_FORMAT,
    id: input.id,
    version: 1,
    name: input.name,
    trackKeys: [input.key],
    status: 'draft',
    surface: dirt && input.category !== 'Rallycross' && !input.name.toLowerCase().includes('rally') ? 'dirt' : 'asphalt',
    width,
    smoothing: 1,
    edgeLines: !(dirt && oval),
    startFinish: { pct: 0 },
    gridSlots: 20,
    curbs: oval ? [] : 'auto',
    runoff: oval ? [] : 'auto',
    barriers: oval ? [
      { from: 0, to: 0.5, side: 'outside', kind: 'concrete', offset: 2, height: 1.1, provenance: 'provisional' },
      { from: 0.5, to: 0.9999, side: 'outside', kind: 'concrete', offset: 2, height: 1.1, provenance: 'provisional' },
    ] : 'auto',
    autoMarshalPosts: !oval,
    pitRoad,
    terrain: { margin: 600, mode: 'decorated', undulation: dirt || oval ? 3 : 6, provenance: 'decorative' },
    vegetation: { density: dirt ? 20 : 90, clearance: 30, cover: 0.45, seed: Math.abs(hash(input.id)) % 9000, provenance: 'decorative' },
    objects,
    cameras: [],
    lighting: { sunAzimuth: 230, sunElevation: 42, turbidity: 5, fogDensity: 0.0002 },
    sources: [
      { what: 'Road and altitudes', source: `iRacing Track Data (${input.key})`, provenance: 'measured' },
      { what: 'Terrain', source: elevationName(input.landscape), provenance: 'measured' },
      {
        what: 'Aerial imagery and woodland estimates',
        source: input.sharedFrom
          ? `${input.landscape.credit} (shared with ${input.sharedFrom})`
          : input.landscape.credit,
        provenance: 'decorative',
      },
      {
        what: 'Trackside structures, bridges, pit road, curbs and barriers',
        source: pitRoad.provenance === 'measured'
          ? 'Pit road and pit lane measured from a driven pit lap (car position and OnPitRoad); other structures from Build Track'
          : 'Generated once by Track Studio Build Track from the measured line and aerial box; review in Track Studio',
        provenance: 'provisional',
      },
    ],
  };
  const built = buildCircuit(config, { points: input.points, alts: input.alts }, 'medium');
  if (!built) throw new Error('The outline is not a usable closed lap');
  const kept = new Set(built.objects.map((object) => object.id));
  config.objects = config.objects.filter((object) => kept.has(object.id) || object.asset === 'gantry' || object.asset === 'bridge');
  if (built.corners.length) {
    const proposed = proposeLayout(config, built, null, false);
    config.cameras = proposed.config.cameras;
    config.builderSource = 'rules';
  }
  return config;
}

function hash(value: string) {
  let n = 0;
  for (let i = 0; i < value.length; i++) n = (n * 31 + value.charCodeAt(i)) | 0;
  return n;
}
