// Autodromo Nazionale Monza, Grand Prix (iRacing's `monza full`) on the 3D Virtual Circuit (docs/virtual-circuit.md),
// added for Track Studio to customize. Data only; the generic engine (generate.ts) draws it.
// The road's line and altitudes are measured (Track Data's outline, from uploaded laps with track positions); the land
// and its woods come from the baked landscape (landscape.ts: Esri imagery and Regione Lombardia's 5 m DTM); the width
// is a typical one (iRacing gives no edges); curbs, runoff and barriers are proposed from the line's corners; pit road,
// the bridges and the buildings are placed by eye on the aerial photograph and stay provisional. Nothing here claims to
// be surveyed.

import { VIRTUAL_CIRCUIT_FORMAT, type VirtualCircuitConfig } from '../types.ts';

export const MONZA_GP: VirtualCircuitConfig = {
  format: VIRTUAL_CIRCUIT_FORMAT,
  id: 'monza-gp',
  version: 1,
  name: 'Autodromo Nazionale Monza (Grand Prix)',
  trackKeys: ['monza full'],
  status: 'draft',
  width: 13,
  smoothing: 1,
  edgeLines: true,
  startFinish: { pct: 0 },
  gridSlots: 20,
  curbs: 'auto',
  runoff: 'auto',
  barriers: 'auto',
  // The main straight: wall and catch fence in front of the main grandstand, from the Parabolica to the first chicane
  extraBarriers: [
    { from: 0.95, to: 0.15, side: 'outside', kind: 'concrete', offset: 9, height: 1.1, provenance: 'provisional' },
    { from: 0.95, to: 0.15, side: 'outside', kind: 'fence', offset: 9.4, height: 4.5, provenance: 'provisional' },
  ],
  // Pit road from where it leaves the track after the Parabolica to where it rejoins before the Variante del
  // Rettifilo; the pit lane (speed limit) inside it. Placed from the baked aerial photograph, east of the main straight
  pitRoad: { from: 0.955, to: 0.095, side: 'inside', offset: 13, width: 12, blend: 140, lane: { from: 0.978, to: 0.08 }, provenance: 'provisional' },
  terrain: { margin: 600, mode: 'decorated', undulation: 2, provenance: 'decorative' },
  // The Parco di Monza: broadleaf woods round much of the circuit (where they are comes from the baked photograph)
  vegetation: { density: 120, clearance: 30, cover: 0.55, seed: 1922, provenance: 'decorative' },
  autoMarshalPosts: true,
  objects: [
    // The pit building, garages and paddock east of the main straight; the main grandstand opposite
    { id: 'pit-building', asset: 'pitBuilding', at: { pct: 0.02, side: 'inside', offset: 34 }, provenance: 'provisional', label: 'Pit building' },
    { id: 'garages', asset: 'garageRow', at: { pct: 0.045, side: 'inside', offset: 34 }, provenance: 'provisional' },
    { id: 'race-control', asset: 'controlTower', at: { pct: 0.005, side: 'inside', offset: 38 }, provenance: 'provisional', label: 'Race control' },
    { id: 'start-gantry', asset: 'gantry', at: { pct: 0.002, side: 'inside', offset: 0 }, provenance: 'provisional' },
    { id: 'main-grandstand', asset: 'grandstand', at: { pct: 0.995, side: 'outside', offset: 18 }, provenance: 'provisional', label: 'Main grandstand' },
    { id: 'main-grandstand-2', asset: 'grandstand', at: { pct: 0.02, side: 'outside', offset: 18 }, provenance: 'provisional' },
    { id: 'main-grandstand-3', asset: 'grandstand', at: { pct: 0.045, side: 'outside', offset: 18 }, provenance: 'provisional' },
    // Stands at the first chicane, Ascari and the Parabolica
    { id: 'rettifilo-stand', asset: 'grandstand', at: { pct: 0.145, side: 'outside', offset: 30 }, scale: [0.8, 1, 0.9], provenance: 'provisional' },
    { id: 'ascari-stand', asset: 'grandstand', at: { pct: 0.71, side: 'outside', offset: 30 }, scale: [0.8, 1, 0.9], provenance: 'provisional' },
    { id: 'parabolica-stand', asset: 'grandstand', at: { pct: 0.915, side: 'outside', offset: 40 }, scale: [0.8, 1, 0.9], provenance: 'provisional' },
    // Crossings seen in the photograph: footbridges over the main and back straights, and the old high-speed oval's
    // banking passing over the run to Ascari
    { id: 'main-straight-bridge', asset: 'bridge', at: { pct: 0.075, side: 'inside', offset: 0 }, provenance: 'provisional', label: 'MONZA' },
    { id: 'oval-overpass', asset: 'bridge', at: { pct: 0.62, side: 'inside', offset: 0 }, provenance: 'provisional' },
    { id: 'back-straight-bridge', asset: 'bridge', at: { pct: 0.765, side: 'inside', offset: 0 }, provenance: 'provisional', label: 'MONZA' },
    { id: 'paddock-tent-1', asset: 'tent', at: { pct: 0.06, side: 'inside', offset: 90 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'paddock-tent-2', asset: 'tent', at: { pct: 0.075, side: 'inside', offset: 90 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-1', asset: 'billboard', at: { pct: 0.13, side: 'outside', offset: 20 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-2', asset: 'billboard', at: { pct: 0.42, side: 'outside', offset: 18 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-3', asset: 'billboard', at: { pct: 0.86, side: 'outside', offset: 18 }, provenance: 'decorative', minQuality: 'medium' },
  ],
  cameras: [],
  lighting: { sunAzimuth: 230, sunElevation: 42, turbidity: 5, fogDensity: 0.0002 },
  sources: [
    {
      what: 'Track line and altitudes',
      source: "Track Data outline of iRacing's `monza full` (racingcoach.\"Tracks\".track_outline, from laps with track positions)",
      provenance: 'measured',
      notes: 'A driven line averaged per step, not a surveyed centerline; altitudes are iRacing’s Alt.',
    },
    { what: 'Track width', source: 'A typical width (13 m); iRacing gives no track edges', provenance: 'provisional' },
    { what: 'Curbs, runoff and barriers', source: 'Proposed from the line’s corners (autoLayout.ts)', provenance: 'provisional' },
    { what: 'Pit road, bridges, buildings and stands', source: 'Placed by eye on the baked Esri aerial photograph (landscape.ts)', provenance: 'provisional' },
    { what: 'Land away from the road', source: 'Regione Lombardia DTM 5x5 (bare earth), baked 2026-12-14, levelled to the road', provenance: 'measured' },
    { what: 'Aerial photograph', source: 'Esri World Imagery (Esri, Vantor, Earthstar Geographics, GIS User Community), under the site owner’s imagery licence; summer imagery, not graded', provenance: 'decorative' },
    { what: 'Trees', source: 'Where the photograph shows textured canopy; summer imagery can’t tell evergreens from broadleaf trees, so the kinds are a mix', provenance: 'decorative' },
    { what: 'Surface textures', source: 'Generated in the browser from seeded noise (proceduralTextures.ts); original, no licence', provenance: 'decorative' },
  ],
};
