// Lime Rock Park, Grand Prix (iRacing's `limerock 2019 gp`) on the 3D Virtual Circuit
// (docs/virtual-circuit.md), added for Track Studio to customize. Data only; the generic engine (generate.ts) draws it.
// The road's line and altitudes are measured (Track Data's outline, from uploaded laps with track positions); the land
// and its woods come from the baked landscape (landscape.ts: Esri imagery and USGS 3DEP); the width is the FIA minimum
// (iRacing gives no edges); curbs, runoff and barriers are proposed from the line's corners; pit road, the bridges and
// the buildings are placed by eye on the aerial photograph and stay provisional. Nothing here claims to be surveyed.

import { VIRTUAL_CIRCUIT_FORMAT, type VirtualCircuitConfig } from '../types.ts';

export const LIME_ROCK_GP: VirtualCircuitConfig = {
  format: VIRTUAL_CIRCUIT_FORMAT,
  id: 'lime-rock-gp',
  version: 2,
  name: 'Lime Rock Park (Grand Prix)',
  trackKeys: ['limerock 2019 gp'],
  status: 'draft',
  width: 12,
  smoothing: 1,
  edgeLines: true,
  startFinish: { pct: 0 },
  gridSlots: 16,
  curbs: 'auto',
  runoff: 'auto',
  barriers: 'auto',
  // The front straight runs beside the Salmon Kill river: armco and catch fence all along its outside
  extraBarriers: [
    { from: 0.86, to: 0.095, side: 'outside', kind: 'armco', offset: 7, provenance: 'provisional' },
    { from: 0.86, to: 0.095, side: 'outside', kind: 'fence', offset: 7.4, height: 4.5, provenance: 'provisional' },
  ],
  // Pit road from where it leaves the track to where it rejoins it; the pit lane (speed limit) inside it. Placed from
  // the baked aerial photograph: it leaves inside the straight after the Diving Turn and rejoins before Big Bend
  pitRoad: { from: 0.895, to: 0.075, side: 'inside', offset: 9, width: 12, blend: 110, lane: { from: 0.925, to: 0.045 }, provenance: 'provisional' },
  terrain: { margin: 600, mode: 'decorated', undulation: 4, provenance: 'decorative' },
  // The Litchfield Hills: hardwood woods round much of the circuit (where they are comes from the baked photograph)
  vegetation: { density: 120, clearance: 30, cover: 0.55, seed: 1957, provenance: 'decorative' },
  autoMarshalPosts: true,
  objects: [
    // The paddock and its buildings inside the front straight, east of the start/finish line
    { id: 'pit-building', asset: 'pitBuilding', at: { pct: 0.985, side: 'inside', offset: 32 }, provenance: 'provisional', label: 'Pit building' },
    { id: 'garages', asset: 'garageRow', at: { pct: 0.03, side: 'inside', offset: 40 }, provenance: 'provisional' },
    { id: 'race-control', asset: 'controlTower', at: { pct: 0.004, side: 'inside', offset: 34 }, provenance: 'provisional', label: 'Race control' },
    { id: 'start-gantry', asset: 'gantry', at: { pct: 0.003, side: 'inside', offset: 0 }, provenance: 'provisional' },
    // Footbridges over the track before Big Bend and between West Bend and the Diving Turn (seen in the photograph)
    { id: 'big-bend-bridge', asset: 'bridge', at: { pct: 0.097, side: 'inside', offset: 0 }, provenance: 'provisional', label: 'LIME ROCK PARK' },
    { id: 'west-bend-bridge', asset: 'bridge', at: { pct: 0.738, side: 'inside', offset: 0 }, provenance: 'provisional', label: 'LIME ROCK PARK' },
    // Lime Rock has spectator hillsides rather than big grandstands: small stands where the infield looks on
    { id: 'big-bend-stand', asset: 'grandstand', at: { pct: 0.145, side: 'outside', offset: 26 }, scale: [0.6, 1, 0.8], provenance: 'provisional' },
    { id: 'uphill-stand', asset: 'grandstand', at: { pct: 0.52, side: 'inside', offset: 28 }, scale: [0.6, 1, 0.8], provenance: 'provisional' },
    { id: 'paddock-tent-1', asset: 'tent', at: { pct: 0.045, side: 'inside', offset: 75 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'paddock-tent-2', asset: 'tent', at: { pct: 0.06, side: 'inside', offset: 75 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-1', asset: 'billboard', at: { pct: 0.97, side: 'inside', offset: 26 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-2', asset: 'billboard', at: { pct: 0.3, side: 'outside', offset: 18 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-3', asset: 'billboard', at: { pct: 0.68, side: 'outside', offset: 18 }, provenance: 'decorative', minQuality: 'medium' },
  ],
  cameras: [],
  lighting: { sunAzimuth: 210, sunElevation: 40, turbidity: 5, fogDensity: 0.0002 },
  sources: [
    {
      what: 'Track line and altitudes',
      source: "Track Data outline of iRacing's `limerock 2019 gp` (racingcoach.\"Tracks\".track_outline, from laps with track positions)",
      provenance: 'measured',
      notes: 'A driven line averaged per step, not a surveyed centerline; altitudes are iRacing’s Alt.',
    },
    { what: 'Track width', source: 'FIA minimum (12 m); iRacing gives no track edges', provenance: 'provisional' },
    { what: 'Curbs, runoff and barriers', source: 'Proposed from the line’s corners (autoLayout.ts)', provenance: 'provisional' },
    { what: 'Pit road, bridges, buildings and stands', source: 'Placed by eye on the baked Esri aerial photograph (landscape.ts)', provenance: 'provisional' },
    { what: 'Land away from the road', source: 'USGS 3DEP elevation, baked 2026-12-14, levelled to the road', provenance: 'measured' },
    { what: 'Aerial photograph', source: 'Esri World Imagery (Esri, Vantor, Earthstar Geographics, GIS User Community), under the site owner’s imagery licence; leaf-off imagery graded to summer foliage', provenance: 'decorative' },
    { what: 'Trees', source: 'Where the photograph shows woods, evergreens and hardwoods told apart by colour; not a tree survey', provenance: 'decorative' },
    { what: 'Surface textures', source: 'Generated in the browser from seeded noise (proceduralTextures.ts); original, no licence', provenance: 'decorative' },
  ],
};
