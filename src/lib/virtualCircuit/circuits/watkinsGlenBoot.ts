// Watkins Glen International, Boot (iRacing's `watkinsglen 2021 fullcourse`) on the 3D Virtual Circuit
// (docs/virtual-circuit.md), added for Track Studio to customize. Data only; the generic engine (generate.ts) draws it.
// The road's line and altitudes are measured (Track Data's outline, from uploaded laps with track positions); the land
// and its woods come from the baked landscape (landscape.ts: Esri imagery and USGS 3DEP); the width is the FIA minimum (iRacing gives no edges); curbs, runoff and barriers are proposed from the line's corners; pit road
// (inside the front straight, by the geometry rules of pitRoad.ts' rulesPitRoad) and the buildings are placed
// approximately and are provisional until refined in Track Studio. Nothing here claims to be surveyed.

import { VIRTUAL_CIRCUIT_FORMAT, type VirtualCircuitConfig } from '../types.ts';

export const WATKINS_GLEN_BOOT: VirtualCircuitConfig = {
  format: VIRTUAL_CIRCUIT_FORMAT,
  id: 'watkins-glen-boot',
  version: 1,
  name: 'Watkins Glen International (Boot)',
  trackKeys: ['watkinsglen 2021 fullcourse'],
  status: 'draft',
  width: 12,
  smoothing: 1,
  edgeLines: true,
  startFinish: { pct: 0 },
  gridSlots: 16,
  curbs: 'auto',
  runoff: 'auto',
  barriers: 'auto',
  extraBarriers: [
    { from: 0.95, to: 0.045, side: 'outside', kind: 'armco', offset: 8, provenance: 'provisional' },
    { from: 0.95, to: 0.045, side: 'outside', kind: 'fence', offset: 8.4, height: 4.5, provenance: 'provisional' },
  ],
  // Pit road from where it leaves the track to where it rejoins it; the pit lane (speed limit) inside it
  pitRoad: { from: 0.9412, to: 0.0519, side: 'inside', offset: 9, width: 12, blend: 140, lane: { from: 0.9578, to: 0.0353 }, provenance: 'provisional' },
  terrain: { margin: 600, mode: 'decorated', undulation: 6, provenance: 'decorative' },
  // The Finger Lakes hills: hardwood woods round much of the circuit (where they are comes from the baked photograph)
  vegetation: { density: 120, clearance: 30, cover: 0.55, seed: 1948, provenance: 'decorative' },
  autoMarshalPosts: true,
  objects: [
    { id: 'pit-building', asset: 'pitBuilding', at: { pct: 0.99, side: 'inside', offset: 30 }, provenance: 'provisional', label: 'Pit building' },
    { id: 'garages', asset: 'garageRow', at: { pct: 0.02, side: 'inside', offset: 30 }, provenance: 'provisional' },
    { id: 'race-control', asset: 'controlTower', at: { pct: 0.004, side: 'inside', offset: 34 }, provenance: 'provisional', label: 'Race control' },
    { id: 'start-gantry', asset: 'gantry', at: { pct: 0.003, side: 'inside', offset: 0 }, provenance: 'provisional' },
    { id: 'main-grandstand', asset: 'grandstand', at: { pct: 0.99, side: 'outside', offset: 14 }, provenance: 'provisional', label: 'Main grandstand' },
    { id: 'main-grandstand-2', asset: 'grandstand', at: { pct: 0.012, side: 'outside', offset: 14 }, provenance: 'provisional' },
    { id: 'board-1', asset: 'billboard', at: { pct: 0.97, side: 'outside', offset: 10 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-2', asset: 'billboard', at: { pct: 0.3, side: 'outside', offset: 18 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-3', asset: 'billboard', at: { pct: 0.68, side: 'outside', offset: 18 }, provenance: 'decorative', minQuality: 'medium' },
  ],
  cameras: [],
  lighting: { sunAzimuth: 210, sunElevation: 40, turbidity: 5, fogDensity: 0.0002 },
  sources: [
    {
      what: 'Track line and altitudes',
      source: "Track Data outline of iRacing's `watkinsglen 2021 fullcourse` (racingcoach.\"Tracks\".track_outline, from laps with track positions)",
      provenance: 'measured',
      notes: 'A driven line averaged per step, not a surveyed centerline; altitudes are iRacing’s Alt.',
    },
    { what: 'Track width', source: 'FIA minimum (12 m); iRacing gives no track edges', provenance: 'provisional' },
    { what: 'Curbs, runoff and barriers', source: 'Proposed from the line’s corners (autoLayout.ts)', provenance: 'provisional' },
    { what: 'Pit road and pit lane', source: 'Geometry rules round the start/finish straight (pitRoad.ts)', provenance: 'provisional' },
    { what: 'Buildings and grandstands', source: 'Approximate placement round the start/finish line', provenance: 'provisional' },
    { what: 'Land away from the road', source: 'USGS 3DEP elevation, baked 2026-12-14, levelled to the road', provenance: 'measured' },
    { what: 'Aerial photograph', source: 'Esri World Imagery (Esri, Vantor, Earthstar Geographics, GIS User Community), under the site owner’s imagery licence; leaf-off imagery graded to summer foliage', provenance: 'decorative' },
    { what: 'Trees', source: 'Where the photograph shows woods, evergreens and hardwoods told apart by colour; not a tree survey', provenance: 'decorative' },
    { what: 'Surface textures', source: 'Generated in the browser from seeded noise (proceduralTextures.ts); original, no licence', provenance: 'decorative' },
  ],
};
