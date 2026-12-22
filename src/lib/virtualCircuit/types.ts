// The 3D Virtual Circuit's configuration format (docs/virtual-circuit.md): one versioned, serializable description
// per circuit layout that the generic engine (centerline.ts, meshes.ts, scenery.ts) turns into a scene. No React or
// three.js, so the future Track Studio and AI Track Builder can read, write and validate it (validate.ts).
//
// Source data (the outline and altitudes, from Track Data's racingcoach."Tracks".track_outline) is kept apart from
// the configuration, which only refers to it by iRacing's track key, and from the generated geometry, which is made
// in the browser and never stored. Every placement is relative to the track (a share of the lap, a side and an
// offset in meters from the road's edge), so a configuration survives a refined outline.
//
// Anything not measured carries its provenance: 'measured' (from the simulator's own data), 'provisional' (a
// person's or the engine's estimate, to be refined in Track Studio) or 'decorative' (there to look right, never a
// claim about the real venue).
import type { DirtSection, JumpDef } from './rallycross.ts';

export const VIRTUAL_CIRCUIT_FORMAT = 1;

export type Provenance = 'measured' | 'provisional' | 'decorative';

// Which side of the road: left or right in the direction of travel, or the inside/outside of the whole loop
// (worked out from the outline's orientation), or of the local corner (curbs and runoff)
export type Side = 'left' | 'right' | 'inside' | 'outside';
export type CornerSide = Side | 'cornerInside' | 'cornerOutside';

// A stretch of the lap: shares of the lap (LapDistPct, 0-1), round the start/finish line when to < from
export type LapRange = { from: number; to: number };

export type SurfaceKind = 'asphalt' | 'pitAsphalt' | 'grass' | 'gravel' | 'concrete' | 'dirt';

export type WidthPoint = { pct: number; width: number };
export type BankPoint = { pct: number; degrees: number };

export type CurbDef = LapRange & {
  side: CornerSide;
  width?: number; // m, default 1.2
  height?: number; // m at its outer edge, default 0.05
  segment?: number; // m per painted block, default 2.5
  colors?: [string, string];
  provenance: Provenance;
};

export type RunoffDef = LapRange & {
  side: CornerSide;
  surface: SurfaceKind;
  // From the road's edge (or the curb's outer edge when there is one), in meters
  inner?: number;
  outer: number;
  provenance: Provenance;
};

export type BarrierKind = 'armco' | 'concrete' | 'tires' | 'fence';
export type BarrierDef = LapRange & { side: CornerSide; kind: BarrierKind; offset: number; height?: number; provenance: Provenance };

// Where an object stands: a share of the lap, a side and meters from the road's edge (0 the edge itself), facing the
// road unless rotated. Or, for objects nowhere near the road, meters east/north of the circuit's origin
export type TrackAnchor = { pct: number; side: Side; offset: number };
export type WorldAnchor = { east: number; north: number };

export type EnvironmentAssetId =
  | 'grandstand'
  | 'bleachers'
  | 'pitBuilding'
  | 'garageRow'
  | 'controlTower'
  | 'marshalPost'
  | 'bridge'
  | 'gantry'
  | 'billboard'
  | 'floodlight'
  | 'tent';

export type EnvironmentObject = {
  id: string;
  asset: EnvironmentAssetId;
  at: TrackAnchor | WorldAnchor;
  rotation?: number; // degrees, added to facing the road
  scale?: number | [number, number, number]; // [length along the road, depth, height]
  elevationOffset?: number;
  visible?: boolean;
  castShadow?: boolean;
  // A future GLB from the asset library (R2) replaces the built-in model
  assetUrl?: string;
  // Minimum graphics quality it's drawn at
  minQuality?: GraphicsQuality;
  label?: string;
  provenance: Provenance;
};

// Pit road and the pit lane inside it (docs/virtual-circuit.md). Pit road is everything off the racing surface from
// where it leaves the track (from) to where it rejoins it (to): its ends blend out from and back into the track's edge.
// The pit lane is the stretch of pit road between the speed limit lines, from the yellow cone (lane.from) to the green
// cone (lane.to), with a yellow dotted line down its middle; it always lies within pit road. Both are shares of the
// lap, round the start/finish line when to < from. Cars on pit road drive on the half nearest the race track; a car
// stopped in the pit lane sits on the far half, by the garages.
export type PitRoadDef = LapRange & {
  straight?: boolean;
  side: Side;
  // Meters from the track's edge to pit road's near edge, where it's fully apart from the track
  offset: number;
  width: number;
  // Meters over which it blends in and out of the track at each end
  blend: number;
  lane: LapRange;
  provenance: Provenance;
};

export type VegetationDef = {
  // Trees per hectare in the wooded areas, before the graphics quality's share
  density: number;
  // Meters from the road's edge kept clear
  clearance: number;
  // How much of the land is wooded (0-1); patches come from seeded noise
  cover: number;
  seed: number;
  provenance: Provenance;
};

export type TerrainDef = {
  // Extra samples of the elevation grid and finer contours beyond the shoulder.
  detail?: number;
  // Meters of land around the circuit's extent
  margin: number;
  // How the land away from the road is shaped: 'trackOnly' carries the road's own altitudes outward, 'decorated'
  // adds gentle undulation (labelled decorative) further out; 'heightmap' (future) uses a DEM from heightmapUrl
  mode: 'trackOnly' | 'decorated' | 'heightmap';
  undulation: number; // m, at most, far from the road
  heightmapUrl?: string;
  provenance: Provenance;
};

export type CameraDef = {
  id: string;
  kind: 'trackside';
  at: TrackAnchor;
  height: number;
  fov?: number;
  provenance: Provenance;
};

export type LightingDef = { sunAzimuth: number; sunElevation: number; turbidity: number; fogDensity: number };

export type GraphicsQuality = 'low' | 'medium' | 'high' | 'ultra';

export type DataSource = { what: string; source: string; provenance: Provenance; notes?: string };

export type VirtualCircuitConfig = {
  format: typeof VIRTUAL_CIRCUIT_FORMAT;
  id: string; // e.g. 'road-atlanta-full'
  version: number;
  name: string;
  // iRacing's track keys (WeekendInfo.TrackName) this layout is drawn for; the outline comes from Track Data by key
  trackKeys: string[];
  status: 'draft' | 'validated' | 'published';
  builderSource?: 'local' | 'rules';
  // The road: its racing surface (asphalt by default; dirt ovals and rallycross are drawn as dirt) and width
  surface?: 'asphalt' | 'dirt';
  // Rallycross (rallycross.ts): stretches of a paved road drawn as dirt, and jumps
  dirtSections?: DirtSection[];
  jumps?: JumpDef[];
  width: number | WidthPoint[];
  adjustments?: { pct: number; east: number; north: number; up: number }[];
  banking?: BankPoint[];
  // Light smoothing of the driven line (points each way), 0 for none
  smoothing: number;
  edgeLines: boolean;
  rubberDetail?: boolean;
  pitBoxes?: boolean;
  startFinish: { pct: number };
  gridSlots?: number;
  // 'auto': proposed from the line's corners (autoLayout.ts), provenance provisional; explicit entries are added to them
  curbs: CurbDef[] | 'auto';
  runoff: RunoffDef[] | 'auto';
  barriers: BarrierDef[] | 'auto';
  // Further explicit entries drawn as well as the automatic ones
  extraCurbs?: CurbDef[];
  extraRunoff?: RunoffDef[];
  extraBarriers?: BarrierDef[];
  // The painted curbs' two colors, '#rrggbb' (curbColors.ts); red and white, or the track's known ones, when unset
  curbColors?: [string, string];
  pitRoad?: PitRoadDef;
  secondaryPitRoad?: PitRoadDef; // separate backstretch lane on dual-pit ovals
  terrain: TerrainDef;
  vegetation: VegetationDef;
  objects: EnvironmentObject[];
  // A marshal post behind each corner found on the line (provisional)
  autoMarshalPosts?: boolean;
  cameras: CameraDef[];
  lighting: LightingDef;
  sources: DataSource[];
};
