// Track Studio starting layouts for iRacing's Dirt tracks (dirt ovals and rallycross), from Track Data's measured
// outlines and the baked aerial photographs (landscape.ts). Pit road, stands, buildings, lights and signs are read
// from the aerials in dirtTrackSpecs.ts (approximate positions and sizes, provisional until reviewed in Track Studio).
import { DIRT_TRACK_SPECS, type DirtTrackSpec } from './dirtTrackSpecs.ts';
import { elevationName, landscapes } from '../landscape.ts';
import { VIRTUAL_CIRCUIT_FORMAT, type BarrierDef, type PitRoadDef, type VirtualCircuitConfig } from '../types.ts';

const wholeLap = (def: Omit<BarrierDef, 'from' | 'to'>): BarrierDef[] => [
  { ...def, from: 0, to: 0.5 },
  { ...def, from: 0.5, to: 0.9999 },
];

const pitRoad = (pit: NonNullable<DirtTrackSpec['pit']>): PitRoadDef => ({
  from: pit.from, to: pit.to, side: pit.side, offset: pit.offset, width: pit.width,
  blend: pit.blend, lane: { from: pit.lane[0], to: pit.lane[1] }, provenance: 'provisional',
});

export function dirtTrack(spec: DirtTrackSpec): VirtualCircuitConfig {
  const landscape = landscapes.get(spec.id);
  if (!landscape) throw new Error(`No landscape for ${spec.id}`);
  const oval = spec.kind === 'oval';
  const wall = spec.wall;
  const barriers: BarrierDef[] = [
    ...(wall ? [
      ...wholeLap({ side: 'outside', kind: 'concrete', offset: wall.offset, height: 1.1, provenance: 'provisional' }),
      ...(wall.fence ? wholeLap({ side: 'outside', kind: 'fence', offset: wall.offset + 0.4, height: 4.5, provenance: 'provisional' }) : []),
    ] : []),
    ...(spec.innerTires ? wholeLap({ side: 'inside', kind: 'tires', offset: spec.innerTires, height: 0.8, provenance: 'provisional' }) : []),
  ];
  return {
    format: VIRTUAL_CIRCUIT_FORMAT, id: spec.id, version: 1, name: spec.name, trackKeys: [spec.key], status: 'draft',
    surface: spec.surface, width: spec.width, smoothing: 1, edgeLines: spec.surface === 'asphalt', startFinish: { pct: 0 },
    ...(spec.banking?.length ? { banking: spec.banking } : {}),
    curbs: oval ? [] : 'auto',
    runoff: oval ? [] : 'auto',
    barriers: oval ? barriers : 'auto',
    ...(!oval && barriers.length ? { extraBarriers: barriers } : {}),
    autoMarshalPosts: !oval,
    ...(spec.pit ? { pitRoad: pitRoad(spec.pit) } : {}),
    ...(spec.secondaryPit ? { secondaryPitRoad: pitRoad(spec.secondaryPit) } : {}),
    terrain: { margin: 450, mode: 'decorated', undulation: 3, provenance: 'decorative' },
    vegetation: { density: spec.trees ?? 90, clearance: 25, cover: 0.45, seed: spec.seed, provenance: 'decorative' },
    objects: spec.objects.map((object) => ({ provenance: 'provisional' as const, ...object })),
    cameras: [],
    lighting: { sunAzimuth: 230, sunElevation: 42, turbidity: 5, fogDensity: 0.0002 },
    sources: [
      { what: 'Road and altitudes', source: `iRacing Track Data (${spec.key})`, provenance: 'measured' },
      { what: 'Terrain', source: elevationName(landscape), provenance: 'measured' },
      { what: 'Aerial imagery and woodland estimates', source: landscape.credit, provenance: 'decorative' },
      { what: 'Trackside structures, lights and signs', source: 'Generic models positioned from the aerial and lap outline', provenance: 'provisional',
        notes: spec.notes ?? 'Approximate dimensions and orientation.' },
      { what: 'Racing surface width, walls and pit road', source: 'Estimated from the aerial for Track Studio review', provenance: 'provisional' },
      ...(spec.banking?.length ? [{ what: 'Banking', source: 'Published banking figures, eased between the points given', provenance: 'provisional' as const }] : []),
    ],
  };
}

export const DIRT_TRACKS: VirtualCircuitConfig[] = DIRT_TRACK_SPECS.map(dirtTrack);
