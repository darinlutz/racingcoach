// Track Studio starting layouts. Pit markers are estimates from rulesPitRoad on each measured outline.
// Store them as data so an updated lap never moves the markers an editor has reviewed.
import { roadCourseLandmarks } from './roadCourseLandmarks.ts';
import { ROAD_COURSE_SPECS, type RoadCourseSpec } from './roadCourseSpecs.ts';
import { elevationName, landscapes } from '../landscape.ts';
import { VIRTUAL_CIRCUIT_FORMAT, type VirtualCircuitConfig } from '../types.ts';

function roadCourse(
  id: keyof typeof roadCourseLandmarks, name: string, key: string, seed: number, width: number, density: number,
  side: 'left' | 'right', [from, laneStart, laneEnd, to, blend]: number[],
): VirtualCircuitConfig {
  const landscape = landscapes.get(id)!;
  return {
    format: VIRTUAL_CIRCUIT_FORMAT, id, version: 1, name, trackKeys: [key], status: 'draft',
    width, smoothing: 1, edgeLines: true, startFinish: { pct: 0 }, gridSlots: 20,
    curbs: 'auto', runoff: 'auto', barriers: 'auto', autoMarshalPosts: true,
    pitRoad: {
      from, to, side, offset: 9, width: 12, blend, lane: { from: laneStart, to: laneEnd }, provenance: 'provisional',
    },
    terrain: { margin: 600, mode: 'decorated', undulation: 6, provenance: 'decorative' },
    vegetation: { density, clearance: 30, cover: 0.45, seed, provenance: 'decorative' },
    objects: [
      ...roadCourseLandmarks[id],
      { id: 'start-gantry', asset: 'gantry', at: { pct: 0.002, side, offset: 0 }, provenance: 'provisional' },
    ],
    cameras: [],
    lighting: { sunAzimuth: 230, sunElevation: 42, turbidity: 5, fogDensity: 0.0002 },
    sources: [
      { what: 'Road and altitudes', source: `iRacing Track Data (${key})`, provenance: 'measured' },
      { what: 'Terrain', source: elevationName(landscape), provenance: 'measured' },
      { what: 'Aerial imagery and woodland estimates', source: landscape.credit, provenance: 'decorative' },
      { what: 'Trackside structures', source: 'Generic models positioned from the aerial and lap outline', provenance: 'provisional',
        notes: id === 'st-petersburg-gp' ? 'Temporary race-weekend seating is estimated.' : 'Approximate dimensions and orientation.' },
      { what: 'Road width, curbs, runoff, barriers and pit road', source: 'Estimated from circuit geometry and imagery for Track Studio review', provenance: 'provisional' },
    ],
  };
}

// The other road courses, read from their aerials (roadCourseSpecs.ts)
export function roadCourseFromSpec(spec: RoadCourseSpec): VirtualCircuitConfig {
  const landscape = landscapes.get(spec.id);
  if (!landscape) throw new Error(`No landscape for ${spec.id}`);
  const gantry = spec.objects.some((object) => object.asset === 'gantry');
  return {
    format: VIRTUAL_CIRCUIT_FORMAT, id: spec.id, version: 1, name: spec.name, trackKeys: [spec.key], status: 'draft',
    width: spec.width, smoothing: 1, edgeLines: true, startFinish: { pct: 0 }, gridSlots: 20,
    curbs: 'auto', runoff: 'auto', barriers: 'auto', autoMarshalPosts: true,
    ...(spec.pit ? {
      pitRoad: {
        from: spec.pit.from, to: spec.pit.to, side: spec.pit.side, offset: spec.pit.offset, width: spec.pit.width,
        blend: spec.pit.blend, lane: { from: spec.pit.lane[0], to: spec.pit.lane[1] }, provenance: 'provisional',
      },
    } : {}),
    terrain: { margin: 600, mode: 'decorated', undulation: 6, provenance: 'decorative' },
    vegetation: { density: spec.trees ?? 90, clearance: 30, cover: 0.45, seed: spec.seed, provenance: 'decorative' },
    objects: [
      ...spec.objects.map((object) => ({ provenance: 'provisional' as const, ...object })),
      ...(gantry ? [] : [{ id: 'start-gantry', asset: 'gantry' as const, at: { pct: 0.002, side: 'right' as const, offset: 0 }, provenance: 'provisional' as const }]),
    ],
    cameras: [],
    lighting: { sunAzimuth: 230, sunElevation: 42, turbidity: 5, fogDensity: 0.0002 },
    sources: [
      { what: 'Road and altitudes', source: `iRacing Track Data (${spec.key})`, provenance: 'measured' },
      { what: 'Terrain', source: elevationName(landscape), provenance: 'measured' },
      { what: 'Aerial imagery and woodland estimates', source: landscape.credit, provenance: 'decorative' },
      { what: 'Trackside structures, bridges and signs', source: 'Generic models positioned from the aerial and lap outline', provenance: 'provisional',
        notes: spec.notes ?? 'Approximate dimensions and orientation.' },
      { what: 'Road width, curbs, runoff, barriers and pit road', source: 'Estimated from the aerial for Track Studio review', provenance: 'provisional' },
    ],
  };
}

export const ROAD_COURSES = [
  roadCourse('road-america-full', 'Road America (Full Course)', 'roadamerica 2026 full', 1955, 12, 110,
    'right', [0.92, 0.944, 0.056, 0.08, 140]),
  roadCourse('paul-ricard-gp', 'Circuit Paul Ricard (Grand Prix)', 'paulricard gp', 1970, 12, 80,
    'right', [0.9546, 0.9734, 0.0612, 0.08, 140]),
  roadCourse('nurburgring-gp', 'Nürburgring Grand-Prix-Strecke (Grand Prix)', 'nurburgring gp', 1984, 13, 105,
    'right', [0.963, 0.9806, 0.0625, 0.08, 140]),
  roadCourse('daytona-road', 'Daytona International Speedway (Road Course)', 'daytona 2011 road', 1959, 14, 55,
    'left', [0.92, 0.9413, 0.0407, 0.062, 140]),
  roadCourse('silverstone-gp', 'Silverstone Circuit (Grand Prix)', 'silverstone 2019 gp', 1948, 14, 75,
    'right', [0.985, 0.9964, 0.0496, 0.061, 132]),
  roadCourse('spa-gp-pits', 'Circuit de Spa-Francorchamps (Grand Prix Pits)', 'spa 2024 up', 1921, 12, 130,
    'right', [0.984, 0.993, 0.0349, 0.0439, 124]),
  roadCourse('st-petersburg-gp', 'St Petersburg (Grand Prix)', 'stpete', 2003, 11, 25,
    'right', [0.92, 0.944, 0.056, 0.08, 137]),
  roadCourse('red-bull-ring-gp', 'Red Bull Ring (Grand Prix)', 'spielberg gp', 2011, 13, 100,
    'right', [0.9425, 0.9631, 0.0594, 0.08, 140]),
  roadCourse('mount-panorama', 'Mount Panorama Circuit', 'bathurst', 1938, 10, 80,
    'left', [0.985, 0.9947, 0.0402, 0.0499, 119]),
  ...ROAD_COURSE_SPECS.map(roadCourseFromSpec),
];
