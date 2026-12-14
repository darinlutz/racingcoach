// Michelin Raceway Road Atlanta, Full Course: the 3D Virtual Circuit's first layout (docs/virtual-circuit.md). Data
// only; the generic engine (generate.ts) draws it. The road's line and altitudes are measured (Track Data's outline
// of iRacing's `roadatlanta full`, from uploaded laps with track positions); the width is the FIA minimum (iRacing
// gives no edges); curbs, runoff and barriers are proposed from the line's corners; the buildings, grandstands, bridge
// and pit lane are placed approximately from public knowledge of the venue (pit lane and paddock inside the front
// straight, the bridge over the run down to Turn 12) and are provisional until refined in Track Studio. Nothing here
// claims to be surveyed.

import { VIRTUAL_CIRCUIT_FORMAT, type VirtualCircuitConfig } from '../types.ts';

export const ROAD_ATLANTA: VirtualCircuitConfig = {
  format: VIRTUAL_CIRCUIT_FORMAT,
  id: 'road-atlanta-full',
  version: 1,
  name: 'Michelin Raceway Road Atlanta',
  trackKeys: ['roadatlanta full'],
  status: 'draft',
  width: 12,
  smoothing: 1,
  edgeLines: true,
  startFinish: { pct: 0 },
  gridSlots: 16,
  curbs: 'auto',
  runoff: 'auto',
  barriers: 'auto',
  // Armco both sides of the front straight, the pit side kept clear for the pit lane
  extraBarriers: [
    { from: 0.955, to: 0.05, side: 'outside', kind: 'concrete', offset: 7, height: 1.1, provenance: 'provisional' },
    { from: 0.955, to: 0.05, side: 'outside', kind: 'fence', offset: 7.4, height: 4.5, provenance: 'provisional' },
  ],
  // Pit road from where it leaves the track to where it rejoins it; the pit lane (speed limit) inside it
  pitRoad: { from: 0.94, to: 0.06, side: 'inside', offset: 9, width: 12, blend: 140, lane: { from: 0.955, to: 0.045 }, provenance: 'provisional' },
  terrain: { margin: 600, mode: 'decorated', undulation: 5, provenance: 'decorative' },
  // North Georgia: mixed pine and hardwood woods round much of the circuit
  vegetation: { density: 120, clearance: 30, cover: 0.55, seed: 1996, provenance: 'decorative' },
  autoMarshalPosts: true,
  objects: [
    { id: 'pit-building', asset: 'pitBuilding', at: { pct: 0.985, side: 'inside', offset: 30 }, provenance: 'provisional', label: 'Pit building' },
    { id: 'garages', asset: 'garageRow', at: { pct: 0.025, side: 'inside', offset: 30 }, provenance: 'provisional' },
    { id: 'race-control', asset: 'controlTower', at: { pct: 0.004, side: 'inside', offset: 34 }, provenance: 'provisional', label: 'Race control' },
    { id: 'start-gantry', asset: 'gantry', at: { pct: 0.003, side: 'inside', offset: 0 }, provenance: 'provisional' },
    { id: 'main-grandstand', asset: 'grandstand', at: { pct: 0.99, side: 'outside', offset: 12 }, provenance: 'provisional', label: 'Main grandstand' },
    { id: 'main-grandstand-2', asset: 'grandstand', at: { pct: 0.012, side: 'outside', offset: 12 }, provenance: 'provisional' },
    { id: 't1-grandstand', asset: 'grandstand', at: { pct: 0.1, side: 'outside', offset: 34 }, scale: [0.7, 1, 0.9], provenance: 'provisional' },
    { id: 't10-grandstand', asset: 'grandstand', at: { pct: 0.84, side: 'outside', offset: 34 }, scale: [0.8, 1, 1], provenance: 'provisional' },
    { id: 'bridge', asset: 'bridge', at: { pct: 0.915, side: 'inside', offset: 0 }, provenance: 'provisional', label: 'ROAD ATLANTA' },
    ...[150, 100, 50].map(meters => ({
      id: `t10-${meters}`, asset: 'billboard' as const, label: `${meters} m`, rotation: 80,
      at: { pct: 0.854 - meters / 4050, side: 'right' as const, offset: 6 },
      scale: [0.2, 0.6, 0.52] as [number, number, number], provenance: 'provisional' as const,
    })),
    { id: 'board-1', asset: 'billboard', at: { pct: 0.97, side: 'outside', offset: 9 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-2', asset: 'billboard', at: { pct: 0.4, side: 'outside', offset: 16 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-3', asset: 'billboard', at: { pct: 0.68, side: 'outside', offset: 16 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'board-4', asset: 'billboard', at: { pct: 0.75, side: 'inside', offset: 16 }, provenance: 'decorative', minQuality: 'medium' },
    ...[0.064, 0.069, 0.074, 0.685, 0.69, 0.695, 0.815, 0.82, 0.825].map((pct, index) => ({
      id: `advert-${index}`, asset: 'billboard' as const, scale: [1.14, 1, 0.85] as [number, number, number],
      at: { pct, side: 'outside' as const, offset: 13 }, provenance: 'decorative' as const, minQuality: 'high' as const,
    })),
    { id: 'paddock-tent-1', asset: 'tent', at: { pct: 0.03, side: 'inside', offset: 70 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'paddock-tent-2', asset: 'tent', at: { pct: 0.045, side: 'inside', offset: 70 }, provenance: 'decorative', minQuality: 'medium' },
    { id: 'paddock-tent-3', asset: 'tent', at: { pct: 0.975, side: 'inside', offset: 70 }, provenance: 'decorative', minQuality: 'high' },
  ],
  cameras: [],
  lighting: { sunAzimuth: 225, sunElevation: 38, turbidity: 6, fogDensity: 0.00022 },
  sources: [
    {
      what: 'Track line and altitudes',
      source: "Track Data outline of iRacing's `roadatlanta full` (racingcoach.\"Tracks\".track_outline, from laps with track positions)",
      provenance: 'measured',
      notes: 'A driven line averaged per step, not a surveyed centerline; altitudes are iRacing’s Alt.',
    },
    { what: 'Track width', source: 'FIA minimum (12 m); iRacing gives no track edges', provenance: 'provisional' },
    { what: 'Curbs, runoff and barriers', source: 'Proposed from the line’s corners (autoLayout.ts)', provenance: 'provisional' },
    { what: 'Pit road, pit lane, buildings, grandstands, bridge', source: 'Approximate placement from public knowledge of the venue', provenance: 'provisional' },
    { what: 'Land away from the road', source: 'Carried out from the road’s altitudes, with decorative undulation', provenance: 'decorative' },
    { what: 'Trees', source: 'Seeded scatter', provenance: 'decorative' },
    { what: 'Surface textures', source: 'Generated in the browser from seeded noise (proceduralTextures.ts); original, no licence', provenance: 'decorative' },
  ],
};
