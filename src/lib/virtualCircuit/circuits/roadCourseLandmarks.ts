// Approximate anchors from the registered aerials along the measured lap, in driving direction.
// Offsets are from pavement edge to structure edge. Open stands include temporary race seating.
// No spectator facility or bridge is inferred from an arbitrary corner or a road passing underneath.
import type { EnvironmentObject } from '../types.ts';

type Side = 'left' | 'right';
type Structure = 'grandstand' | 'bleachers' | 'pitBuilding' | 'garageRow' | 'controlTower';

function structure(
  asset: Structure, id: string, pct: number, side: Side, offset: number,
  scale: [number, number, number], rotation = 0,
): EnvironmentObject {
  return { id, asset, at: { pct, side, offset }, scale, rotation, provenance: 'provisional' };
}

function bridge(id: string, pct: number, label: string, width = 1): EnvironmentObject {
  return { id, asset: 'bridge', at: { pct, side: 'right', offset: 0 }, scale: [width, 1, 1], label, provenance: 'provisional' };
}

export const roadCourseLandmarks = {
  'road-america-full': [
    structure('controlTower', 'start-tower', 0.001, 'left', 17, [1.5, 1.2, 0.8]),
    structure('bleachers', 'front-straight-north', 0.022, 'left', 17, [1.9, 1, 0.8]),
    structure('bleachers', 'front-straight-south', 0.046, 'left', 18, [2.4, 1, 0.8]),
    structure('garageRow', 'paddock-garages', 0.035, 'right', 62, [0.8, 1, 1]),
    bridge('moraine-sweep-bridge', 0.2454, 'ROAD AMERICA', 1.5),
    bridge('turn-six-bridge', 0.3927, 'ROAD AMERICA', 1.5),
    bridge('carousel-bridge', 0.5286, 'ROAD AMERICA', 1.4),
    bridge('kink-footbridge', 0.619, 'ROAD AMERICA', 0.55),
    structure('garageRow', 'paddock-north', 0.915, 'right', 26, [0.65, 1.1, 1]),
    bridge('front-straight-bridge', 0.9537, 'ROAD AMERICA', 1.25),
  ],
  'paul-ricard-gp': [
    structure('pitBuilding', 'pit-complex', 0.001, 'right', 25, [2.15, 1.5, 1.55]),
    structure('controlTower', 'pit-exit-tower', 0.025, 'right', 43, [1.75, 1.75, 0.95]),
    structure('bleachers', 'pit-straight', 0.008, 'left', 23, [2.1, 1, 0.8]),
    bridge('pit-exit-crossing', 0.051, 'PAUL RICARD', 0.45),
    bridge('straight-crossing', 0.076, 'PAUL RICARD', 0.55),
    structure('bleachers', 'saint-baume', 0.315, 'left', 35, [1.8, 1.1, 0.9], -5),
    bridge('mistral-crossing', 0.479, 'MISTRAL', 0.45),
    structure('bleachers', 'mistral-chicane', 0.522, 'left', 42, [2.2, 1.2, 0.95]),
    structure('bleachers', 'last-corner', 0.942, 'left', 34, [1.1, 1, 0.8]),
  ],
  'nurburgring-gp': [
    structure('pitBuilding', 'gp-pits-north', 0.997, 'right', 28, [2.55, 1.45, 1.8]),
    structure('pitBuilding', 'gp-pits-south', 0.044, 'right', 28, [1.55, 1.45, 1.6]),
    structure('grandstand', 'main-tribune-north', 0.001, 'left', 14, [2.7, 2, 1.8]),
    structure('grandstand', 'main-tribune-centre', 0.036, 'left', 15, [2.7, 2, 1.8]),
    structure('grandstand', 'main-tribune-south', 0.068, 'left', 15, [2.1, 1.6, 1.7]),
    structure('grandstand', 'turn-one-tribune', 0.107, 'left', 32, [2.1, 1.6, 1.5]),
    structure('bleachers', 'arena', 0.194, 'right', 28, [0.95, 1, 1.1]),
    structure('bleachers', 'ford-curve', 0.421, 'left', 48, [1.8, 1.2, 1]),
    structure('grandstand', 'final-corner', 0.968, 'left', 27, [1.95, 1.6, 1.55]),
  ],
  'daytona-road': [
    // Daytona Rising follows the tri-oval in separate banks. The pit garages sit across the apron.
    ...[0.922, 0.949, 0.976, 0.003, 0.03, 0.057].map((pct, i) =>
      structure('bleachers', `tri-oval-${i + 1}`, pct, 'right', 13, [2.28, 2.95, 2.95])),
    ...[0.925, 0.952, 0.979, 0.006, 0.033, 0.06].map((pct, i): EnvironmentObject => ({
      id: `tri-oval-light-${i + 1}`, asset: 'floodlight', at: { pct, side: 'right', offset: 8 },
      provenance: 'provisional',
    })),
    structure('controlTower', 'start-finish-tower', 0.999, 'right', 67, [2, 1.2, 2.1]),
    structure('garageRow', 'west-garages', 0.921, 'left', 68, [1.2, 1.4, 1.2]),
    structure('pitBuilding', 'pit-suites', 0.021, 'left', 63, [1.45, 1.2, 1.25]),
    structure('bleachers', 'infield-horseshoe', 0.229, 'left', 29, [1.45, 0.85, 0.65]),
  ],
  'silverstone-gp': [
    structure('pitBuilding', 'wing-south', 0.016, 'right', 29, [1.45, 2.1, 1.95]),
    structure('pitBuilding', 'wing-north', 0.046, 'right', 29, [1.45, 2.1, 1.8]),
    structure('grandstand', 'hamilton-straight', 0.018, 'left', 23, [2.85, 1.45, 1.3]),
    structure('grandstand', 'abbey', 0.059, 'left', 22, [1.85, 1.35, 1.2]),
    structure('grandstand', 'farm', 0.097, 'right', 37, [1.25, 1.15, 1.1]),
    bridge('wellington-bridge', 0.276, 'SILVERSTONE', 1.5),
    structure('grandstand', 'brooklands', 0.394, 'left', 33, [1.7, 1.25, 1.25]),
    structure('grandstand', 'luffield', 0.421, 'left', 39, [1.8, 1.25, 1.25]),
    structure('grandstand', 'woodcote', 0.457, 'left', 40, [1.45, 1.3, 1.2]),
    structure('garageRow', 'national-pits', 0.477, 'right', 25, [2.15, 1.5, 1.4]),
    structure('grandstand', 'copse', 0.531, 'left', 43, [1.55, 1.2, 1.15]),
    structure('grandstand', 'becketts', 0.582, 'right', 51, [2.6, 1.4, 1.4]),
    structure('grandstand', 'chapel', 0.661, 'left', 65, [2, 1.4, 1.3]),
    bridge('hangar-bridge', 0.766, 'SILVERSTONE', 0.65),
    structure('grandstand', 'stowe', 0.928, 'right', 38, [1.6, 1, 1]),
    structure('grandstand', 'club', 0.97, 'left', 34, [1.65, 1.4, 1.3]),
  ],
  'spa-gp-pits': [
    structure('pitBuilding', 'f1-pits-south', 0.006, 'right', 26, [1.5, 1.3, 1.55]),
    structure('pitBuilding', 'f1-pits-north', 0.029, 'right', 26, [1.16, 1.3, 1.5]),
    structure('grandstand', 'start-finish-gold', 0.007, 'left', 14, [1.6, 1.3, 1.45]),
    structure('garageRow', 'endurance-pits', 0.091, 'right', 41, [0.95, 1.1, 1.45]),
    structure('bleachers', 'eau-rouge-approach', 0.109, 'left', 23, [0.92, 1, 1.1]),
    structure('bleachers', 'eau-rouge', 0.136, 'left', 25, [1.45, 1, 0.95]),
    structure('grandstand', 'raidillon', 0.181, 'left', 40, [2.25, 1.6, 1.65]),
    structure('bleachers', 'bruxelles', 0.477, 'left', 29, [1.55, 1.2, 1]),
    structure('bleachers', 'bus-stop', 0.958, 'left', 19, [0.8, 0.8, 1]),
  ],
  // Temporary stands are estimates for race weekend. Keep the marina and runway clear.
  'st-petersburg-gp': [
    structure('garageRow', 'runway-pits', 0.003, 'right', 29, [1.65, 0.75, 0.8]),
    structure('bleachers', 'runway-stand', 0.015, 'left', 36, [2.3, 0.85, 0.85]),
    structure('bleachers', 'turn-one', 0.095, 'left', 27, [1.45, 0.85, 0.8]),
    structure('bleachers', 'pioneer-park', 0.382, 'right', 17, [1.15, 0.7, 0.65]),
    structure('garageRow', 'marina-paddock', 0.697, 'right', 16, [1.35, 1, 1]),
    structure('bleachers', 'runway-entry', 0.887, 'right', 24, [1.2, 0.85, 0.8]),
  ],
  'red-bull-ring-gp': [
    structure('pitBuilding', 'spielberg-pits', 0.006, 'right', 24, [1.75, 1.25, 1.5]),
    structure('garageRow', 'pit-exit-garages', 0.047, 'right', 24, [1.55, 1.1, 1.15]),
    structure('grandstand', 'start-finish-west', 0.0, 'left', 13, [2.65, 1.55, 1.55]),
    structure('grandstand', 'start-finish-east', 0.043, 'left', 13, [2.65, 1.55, 1.55]),
    structure('bleachers', 'turn-one-rise', 0.15, 'left', 34, [2.8, 1.25, 1.15]),
    structure('bleachers', 'red-bull-tribune', 0.2, 'left', 36, [2.85, 1.35, 1.25]),
    structure('grandstand', 'remus', 0.327, 'left', 16, [1.25, 1.1, 1.1]),
    structure('bleachers', 'west-stand', 0.695, 'left', 74, [2.3, 1.15, 1]),
    structure('bleachers', 'final-corner', 0.909, 'left', 41, [2, 1, 0.95]),
  ],
  'mount-panorama': [
    structure('pitBuilding', 'bathurst-pits-east', 0.01, 'left', 24, [1.8, 1.4, 1.4]),
    structure('pitBuilding', 'bathurst-pits-west', 0.038, 'left', 24, [1.25, 1.4, 1.4]),
    structure('grandstand', 'pit-straight-stand', 0.017, 'right', 19, [0.7, 0.9, 0.9]),
    structure('bleachers', 'hell-corner', 0.049, 'right', 23, [1.35, 0.9, 0.85]),
    bridge('conrod-straight-bridge', 0.702, 'MOUNT PANORAMA', 0.6),
    bridge('chase-footbridge', 0.934, 'BATHURST', 0.55),
    structure('bleachers', 'the-chase', 0.955, 'right', 42, [1.45, 0.9, 0.9]),
  ],
} satisfies Record<string, EnvironmentObject[]>;
