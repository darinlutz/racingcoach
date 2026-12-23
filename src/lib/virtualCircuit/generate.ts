// The 3D Virtual Circuit engine's entry point (docs/virtual-circuit.md): a circuit configuration (types.ts) and Track
// Data's outline in, everything the scene draws out: the road, painted lines, start/finish, curbs, runoff by surface,
// pit lane, barriers by kind, terrain, trees, placed objects, TV camera positions, statistics and where each part
// came from. Deterministic and pure (no React, three.js or I/O), so it's the API a future Track Studio and AI Track
// Builder call, and scripts/virtual-circuit.test.mjs checks it with node. Nothing about any one circuit is written
// here: Road Atlanta is only data (circuits/roadAtlanta.ts).

import { curbColorsFor } from './curbColors.ts';
import { autoBarriers, autoCurbs, autoRunoff, findCorners, type Corner } from './autoLayout.ts';
import { autoTracksideCameras, type FixedCamera } from './cameras.ts';
import { buildTrackLine, poseAt, sideSign, type TrackLine, type TrackSample, type Vec3 } from './centerline.ts';
import { buildStrip, buildWall, mergeMeshes, resolveSide, roadHeight, triangleCount, type HeightFn, type MeshData } from './meshes.ts';
import { mulberry32 } from './proceduralTextures.ts';
import { pitEdges, rangeSpan } from './pitRoad.ts';
import { buildTerrainField, sinkUnderRoad, terrainMesh, trackIndex, type TerrainField } from './terrain.ts';
import { elevationName, projectLandscape, type Landscape } from './landscape.ts';
import { planRacingLine } from './racingLine.ts';
import { jumpRange } from './rallycross.ts';
import type {
  BarrierDef,
  BarrierKind,
  CurbDef,
  EnvironmentAssetId,
  EnvironmentObject,
  GraphicsQuality,
  LapRange,
  PitRoadDef,
  Provenance,
  RunoffDef,
  SurfaceKind,
  VirtualCircuitConfig,
} from './types.ts';
import type { LatLon } from '../liveMap3d.ts';

export type QualitySettings = {
  terrainCell: number; // m
  terrainMargin: number; // m, at most
  treeShare: number; // of the configuration's density
  maxTrees: number;
  textureSize: number;
  shadows: boolean;
  shadowMapSize: number;
  maxDpr: number;
  antialias: boolean;
  anisotropy: number;
  sampleSpacing: number; // m between track samples
  objectsFrom: GraphicsQuality[]; // objects whose minQuality is in this list are drawn
};

export const GRAPHICS_QUALITIES: GraphicsQuality[] = ['low', 'medium', 'high', 'ultra'];
export const QUALITY: Record<GraphicsQuality, QualitySettings> = {
  low: { terrainCell: 14, terrainMargin: 300, treeShare: 0.2, maxTrees: 900, textureSize: 256, shadows: false, shadowMapSize: 1024, maxDpr: 1, antialias: false, anisotropy: 1, sampleSpacing: 4, objectsFrom: ['low'] },
  medium: { terrainCell: 9, terrainMargin: 450, treeShare: 0.45, maxTrees: 2500, textureSize: 512, shadows: true, shadowMapSize: 2048, maxDpr: 1.5, antialias: true, anisotropy: 4, sampleSpacing: 2.5, objectsFrom: ['low', 'medium'] },
  high: { terrainCell: 6, terrainMargin: 600, treeShare: 0.75, maxTrees: 6000, textureSize: 1024, shadows: true, shadowMapSize: 4096, maxDpr: 2, antialias: true, anisotropy: 8, sampleSpacing: 2, objectsFrom: ['low', 'medium', 'high'] },
  ultra: { terrainCell: 4, terrainMargin: 800, treeShare: 1, maxTrees: 12000, textureSize: 1024, shadows: true, shadowMapSize: 4096, maxDpr: 2.5, antialias: true, anisotropy: 16, sampleSpacing: 1.5, objectsFrom: ['low', 'medium', 'high', 'ultra'] },
};

// hue and saturation (0..1): the canopy's own colour in the baked photograph (landscape.ts), so the trees match it
export type Tree = { position: Vec3; height: number; radius: number; kind: 'pine' | 'broadleaf'; tint: number; yaw: number; hue?: number; saturation?: number };

// An object as placed: its middle at ground level, turned to face the road (yaw, radians CCW from east), its size
// along the road, away from it and up
export type PlacedObject = {
  id: string;
  asset: EnvironmentAssetId;
  position: Vec3;
  yaw: number;
  size: Vec3;
  castShadow: boolean;
  foundationDepth?: number;
  assetUrl?: string;
  label?: string;
  provenance: Provenance;
};

// The cones at the pit lane's ends: yellow where it starts, green where it ends
export type PitCone = { kind: 'laneStart' | 'laneEnd'; pct: number; position: Vec3; heading: number };
export const PIT_YELLOW: Vec3 = [1, 0.8, 0.05];
export const PIT_GREEN: Vec3 = [0.1, 0.75, 0.25];

export type Skipped = { id: string; reason: 'overlapsTrack' | 'outsideTerrain' | 'quality' | 'hidden' };

export type CircuitBuild = {
  line: TrackLine;
  racingLine: TrackLine;
  corners: Corner[];
  meshes: {
    road: MeshData;
    lines: MeshData;
    startFinish: MeshData;
    curbs: MeshData | null;
    // Rallycross: the road's dirt sections, over the paved road, and the dirt banks either side of each jump
    dirt: MeshData | null;
    jumpBanks: MeshData | null;
    runoff: Partial<Record<SurfaceKind, MeshData>>;
    pitRoad: MeshData | null;
    // The pit lane's dotted line and the lines across its ends, painted (vertex colors)
    pitMarkings: MeshData | null;
    barriers: Partial<Record<BarrierKind, MeshData>>;
    terrain: MeshData;
  };
  terrain: TerrainField;
  surface: 'asphalt' | 'dirt';
  trees: Tree[];
  objects: PlacedObject[];
  skipped: Skipped[];
  cameras: FixedCamera[];
  pit?: PitRoadDef;
  secondaryPit?: PitRoadDef;
  pitCones: PitCone[];
  curbs: CurbDef[];
  // The curbs' two paint colors (curbColors.ts)
  curbColors: [string, string];
  runoff: RunoffDef[];
  barriers: BarrierDef[];
  stats: { triangles: number; roadTriangles: number; terrainTriangles: number; trees: number; objects: number; samples: number; buildMs: number };
  provenance: { geometry: Provenance; elevation: Provenance | 'none'; terrain: string; curbs: Provenance; runoff: Provenance; objects: Provenance };
};

// Default size [along the road, away from it, up] of each built-in asset
export const ASSET_SIZES: Record<EnvironmentAssetId, Vec3> = {
  grandstand: [60, 16, 12],
  bleachers: [60, 16, 12],
  pitBuilding: [110, 18, 9],
  garageRow: [90, 14, 6],
  controlTower: [14, 14, 20],
  marshalPost: [3, 3, 3.2],
  bridge: [6, 0, 7],
  gantry: [3, 0, 8],
  billboard: [14, 0.5, 4],
  floodlight: [1.2, 1.2, 24],
  tent: [12, 12, 5],
};
const SPANS: EnvironmentAssetId[] = ['bridge', 'gantry'];
const CURB_WIDTH = 1.2;

const wrap = (pct: number) => ((pct % 1) + 1) % 1;
const edgeOf = (sample: TrackSample) => sample.width / 2;
const withinRange = (pct: number, from: number, to: number) => wrap(pct - from) <= wrap(to - from);

export type OutlineInput = { points: LatLon[]; alts?: number[] | null; landscape?: Landscape | null };

// How far a straight pit road's surface carries on past its entry and exit points, into the track (meters)
const STRAIGHT_PIT_EXTENSION_M = 8;

export function buildCircuit(config: VirtualCircuitConfig, outline: OutlineInput, quality: GraphicsQuality, now: () => number = () => 0): CircuitBuild | null {
  const started = now();
  const q = QUALITY[quality];
  const line = buildTrackLine(outline.points, outline.alts, {
    width: config.width,
    adjustments: config.adjustments,
    banking: config.banking,
    smoothing: config.smoothing,
    spacing: q.sampleSpacing,
    jumps: config.jumps,
  });
  if (!line) return null;
  const corners = findCorners(line);
  const pavedOval = config.id.startsWith('oval-') && !config.id.includes('figure');
  const { path: racingLine, offsets } = planRacingLine(line, corners, pavedOval);
  const index = trackIndex(line);
  const landscape = outline.landscape?.id === config.id && outline.alts?.length === outline.points.length ? projectLandscape(line, outline.landscape) : null;
  // Bound the extra vertices at each quality. The road always uses its original samples.
  const terrainCell = q.terrainCell / (1 + (config.terrain.detail ?? 0) * 0.12);
  const terrain = buildTerrainField(line, { ...config.terrain, margin: Math.min(config.terrain.margin, q.terrainMargin) }, terrainCell, index, 7, landscape);
  const drape = (lift: number): HeightFn => (x, y) => terrain.heightAt(x, y) + lift;

  // The road and its painted lines
  const road = buildStrip(line, {
    columns: sample => {
      const center = offsets[Math.round(sample.pct * offsets.length)];
      return [-edgeOf(sample), center - 1.65, center - 1.05, center - 0.72, center, center + 0.72, center + 1.05, center + 1.65, edgeOf(sample)];
    },
    repeatAlong: 8, repeatAcross: 8,
    color: (sample, distance, column) => {
      const wear = [0, 0.06, 0.8, 1, 0.38, 1, 0.8, 0.06, 0][column];
      const load = Math.min(1, Math.abs(sample.curvature) * 80);
      // Extra rubber under braking, leading into the corner rather than only at its apex.
      const ahead = line.samples[Math.floor((sample.pct + 45 / line.length) * line.samples.length) % line.samples.length];
      const braking = config.rubberDetail ? 0.2 * Math.min(1, Math.abs(ahead.curvature) * 110) : 0;
      const shade = 1 - wear * (0.22 + braking + load * 0.21 + 0.035 * Math.sin(sample.pct * 94 * Math.PI));
      return [shade, shade, shade];
    },
  });
  sinkUnderRoad(terrain, road.positions);
  const paint = (inset: number, width: number) => [
    buildStrip(line, { columns: (s) => [-edgeOf(s) + inset, -edgeOf(s) + inset + width], repeatAlong: 1, repeatAcross: 1, height: lift(roadHeight, 0.012) }),
    buildStrip(line, { columns: (s) => [edgeOf(s) - inset - width, edgeOf(s) - inset], repeatAlong: 1, repeatAcross: 1, height: lift(roadHeight, 0.012) }),
  ];
  const lineParts = config.edgeLines ? paint(0.3, 0.2) : [];
  // Grid slots behind the line: a short line across each slot's half of the road, alternate sides
  const slotMeters = 8;
  for (let k = 1; k <= (config.gridSlots ?? 0); k++) {
    const at = wrap(config.startFinish.pct - (k * slotMeters) / line.length);
    const to = wrap(at + 0.5 / line.length);
    const left = k % 2 === 1;
    lineParts.push(
      buildStrip(line, {
        range: { from: at, to },
        columns: (s) => (left ? [0.6, edgeOf(s) - 0.6] : [-edgeOf(s) + 0.6, -0.6]),
        repeatAlong: 1,
        repeatAcross: 1,
        height: lift(roadHeight, 0.012),
      })
    );
  }
  const lines = mergeMeshes(lineParts);
  const sf = config.startFinish.pct;
  const startFinish = buildStrip(line, {
    range: { from: wrap(sf - 1 / line.length), to: wrap(sf + 1 / line.length) },
    columns: (s) => [-edgeOf(s), edgeOf(s)],
    // A checker of 1 m squares: the texture is 12 squares across and 2 along
    repeatAlong: 2,
    repeatAcross: 12,
    height: lift(roadHeight, 0.014),
  });

  // Rallycross: dirt over the paved road where the layout says, and an earth bank either side of each jump down to the ground
  const dirtParts = (config.surface ?? 'asphalt') === 'dirt' ? [] : (config.dirtSections ?? []).map((section) =>
    buildStrip(line, { range: section, columns: (s) => [-edgeOf(s) - 0.05, edgeOf(s) + 0.05], repeatAlong: 8, repeatAcross: 8,
      height: lift(roadHeight, 0.02), color: () => [1, 1, 1] }));
  const bankParts = (config.jumps ?? []).flatMap((jump) => {
    const range = jumpRange(jump, line.length);
    const reach = Math.max(2, jump.height * 2.5);
    return [1, -1].map((sign) => buildStrip(line, {
      range,
      columns: (s) => (sign > 0 ? [edgeOf(s), edgeOf(s) + reach] : [-edgeOf(s) - reach, -edgeOf(s)]),
      height: (x, y, s, offset) => Math.abs(offset) <= edgeOf(s) + 0.01 ? roadHeight(x, y, s, offset) : terrain.heightAt(x, y) + 0.03,
      repeatAlong: 6, repeatAcross: 6,
    }));
  });
  const dirt = dirtParts.length ? mergeMeshes(dirtParts) : null;
  const jumpBanks = bankParts.length ? mergeMeshes(bankParts) : null;

  // Curbs: the configuration's, or proposed from the corners
  const curbs = [...(config.curbs === 'auto' ? autoCurbs(line, corners) : config.curbs), ...(config.extraCurbs ?? [])];
  const curbMeshes = curbs.map((curb) => {
    const sign = resolveSide(line, curb.side, curb);
    const width = curb.width ?? CURB_WIDTH;
    const tall = curb.height ?? 0.05;
    return buildStrip(line, {
      range: curb,
      columns: (s) => (sign > 0 ? [edgeOf(s), edgeOf(s) + width] : [-edgeOf(s) - width, -edgeOf(s)]),
      // Flush at the road, raised at the outer edge
      height: (x, y, s, offset) => roadHeight(x, y, s, sign * edgeOf(s)) + 0.012 + (tall * Math.max(0, Math.abs(offset) - edgeOf(s))) / width,
      repeatAlong: (curb.segment ?? 2.5) * 2,
      repeatAcross: width,
    });
  });

  // Runoff, by surface: draped on the land just above it
  const runoff = [...(config.runoff === 'auto' ? autoRunoff(line, corners) : config.runoff), ...(config.extraRunoff ?? [])];
  const runoffBySurface: Partial<Record<SurfaceKind, MeshData[]>> = {};
  // Runoff never covers pit road: where it would, it sinks out of sight under pit road's surface
  const pits = [config.pitRoad, config.secondaryPitRoad].filter((p): p is PitRoadDef => !!p);
  const underPit = (s: TrackSample, offset: number) => {
    const pitAt = pits.find(p => withinRange(s.pct, p.from, p.to));
    if (!pitAt || Math.sign(offset) !== sideSign(line, pitAt.side)) return false;
    const [near, far] = pitEdges(line, pitAt, s.pct, s.width);
    return Math.abs(offset) > near - 0.5 && Math.abs(offset) < far + 0.5;
  };
  runoff.forEach((r, i) => {
    const sign = resolveSide(line, r.side, r);
    const inner = r.inner ?? 0;
    const mesh = buildStrip(line, {
      range: r,
      columns: (s) => (sign > 0 ? [edgeOf(s) + inner, edgeOf(s) + r.outer] : [-edgeOf(s) - r.outer, -edgeOf(s) - inner]),
      height: (x, y, s, offset) => terrain.heightAt(x, y) + 0.02 + (i % 4) * 0.004 - (underPit(s, offset) ? 0.5 : 0),
      repeatAlong: r.surface === 'gravel' ? 6 : 8,
      repeatAcross: r.surface === 'gravel' ? 6 : 8,
    });
    (runoffBySurface[r.surface] ??= []).push(mesh);
  });

  // Pit road: alongside the track over its range, easing out from and back to the track's edge at each end. At its
  // entry and exit points it starts under the track (pitEdges), a little below the track's surface, so the two join
  // and the track is drawn over pit road where they overlap. The pit lane inside it with a yellow dotted line down its
  // middle, and a painted line across it with a cone beside it at each end (yellow where the pit lane starts, green
  // where it ends)
  let pitRoadMesh: MeshData | null = null;
  let pitMarkings: MeshData | null = null;
  const pitCones: PitCone[] = [];
  const pitWalls: MeshData[] = [];
  for (const pit of pits) {
    const sign = sideSign(line, pit.side);
    const edges = (s: TrackSample) => pitEdges(line, pit, s.pct, s.width);
    const pitHeight: HeightFn = (x, y, s, offset) => {
      const trackEdge = roadHeight(x, y, s, sign * edgeOf(s));
      const beside = Math.max(terrain.heightAt(x, y) + 0.03, Math.min(s.position[2], trackEdge) - 0.02);
      // Under the track: below its surface, so the track is always on top
      return Math.abs(offset) < edgeOf(s) - 0.01 ? Math.min(beside, roadHeight(x, y, s, offset) - 0.06) : beside;
    };
    // A share (0 to pit.width) of the way across pit road's surface, as offsets from the centre line
    const across = (s: TrackSample, from: number, to: number) => {
      const [near, far] = edges(s);
      const at = (k: number) => near + ((far - near) * k) / pit.width;
      return sign > 0 ? [at(from), at(to)] : [-at(to), -at(from)];
    };
    // Its surface, with a column at the track's edge so it meets the track along that edge. A straight pit road is a
    // chord beside a curved stretch that touches the track's edge only at its two ends, so it's carried on along the
    // same straight line a little past each end (STRAIGHT_PIT_EXTENSION_M), where it runs under the track's edge and
    // the two join smoothly. Nothing is paved between the chord and the track
    const extend = pit.straight ? STRAIGHT_PIT_EXTENSION_M / line.length : 0;
    const laneMesh = buildStrip(line, {
      range: { from: wrap(pit.from - extend), to: wrap(pit.to + extend) },
      columns: (s) => {
        const [near, far] = edges(s);
        const edge = Math.min(far, Math.max(near, edgeOf(s)));
        return sign > 0 ? [near, edge, far] : [-far, -edge, -near];
      },
      height: pitHeight,
      repeatAlong: 8,
      repeatAcross: 8,
    });
    pitRoadMesh = pitRoadMesh ? mergeMeshes([pitRoadMesh, laneMesh]) : laneMesh;
    const painted: MeshData[] = [];
    const paintOn = (range: LapRange, from: number, to: number, color: Vec3) =>
      painted.push(buildStrip(line, { range, columns: (s) => across(s, from, to), height: lift(pitHeight, 0.012), repeatAlong: 1, repeatAcross: 1, color: () => color }));
    // The dotted line: 3 m dashes, 3 m apart
    const laneMeters = rangeSpan(pit.lane) * line.length;
    for (let at = 1.5; at + 3 <= laneMeters - 1.5; at += 6) {
      paintOn({ from: wrap(pit.lane.from + at / line.length), to: wrap(pit.lane.from + (at + 3) / line.length) }, pit.width / 2 - 0.08, pit.width / 2 + 0.08, PIT_YELLOW);
    }
    if (config.pitBoxes) {
      // Open on the moving-lane side. Keep each box within the speed-limit lines.
      const white: Vec3 = [0.95, 0.95, 0.9];
      for (let at = 3; at + 8 < laneMeters - 3; at += 10) {
        const mark = (m: number) => wrap(pit.lane.from + m / line.length);
        for (const end of [at, at + 8]) {
          paintOn({ from: mark(end), to: mark(end + 0.16) }, pit.width * 0.57, pit.width * 0.95, white);
          // A strip spans at least one road sample (1.5–4 m). Trim its second row to paint width.
          const vertices = painted[painted.length - 1].positions;
          for (let i = 0; i < 6; i++) vertices[i + 6] = vertices[i] + (vertices[i + 6] - vertices[i]) * 0.16 / (line.length / line.samples.length);
        }
        paintOn({ from: mark(at), to: mark(at + 8) }, pit.width * 0.95 - 0.16, pit.width * 0.95, white);
      }
    }
    // The lines across the pit lane where it starts and ends, 0.5 m wide
    const across05 = 0.5 / line.length;
    paintOn({ from: wrap(pit.lane.from - across05 / 2), to: wrap(pit.lane.from + across05 / 2) }, 0, pit.width, PIT_YELLOW);
    paintOn({ from: wrap(pit.lane.to - across05 / 2), to: wrap(pit.lane.to + across05 / 2) }, 0, pit.width, PIT_GREEN);
    if (pitMarkings) painted.push(pitMarkings);
    pitMarkings = mergeMeshes(painted);
    // A cone just beyond the far edge at each end
    for (const [kind, pct] of [['laneStart', pit.lane.from], ['laneEnd', pit.lane.to]] as const) {
      const pose = poseAt(line, pct);
      const offset = sign * (pitEdges(line, pit, pct, pose.width)[1] + 0.6);
      const x = pose.position[0] + pose.left[0] * offset;
      const y = pose.position[1] + pose.left[1] * offset;
      pitCones.push({ kind, pct, position: [x, y, Math.max(terrain.heightAt(x, y) + 0.03, pose.position[2] - 0.02)], heading: pose.heading });
    }
    // The wall between pit road and the track, where pit road is fully apart
    const wallFrom = wrap(pit.from + pit.blend / line.length);
    const wallTo = wrap(pit.to - pit.blend / line.length);
    if (wrap(wallTo - wallFrom) < wrap(pit.to - pit.from)) {
      pitWalls.push(buildWall(line, { from: wallFrom, to: wallTo }, (s) => sign * (pit.straight ? edges(s)[0] - 0.6 : edgeOf(s) + pit.offset * 0.45), drape(0), 1.1, 4));
    }
  }

  // Barriers and fencing, by kind
  const barriers = [...(config.barriers === 'auto' ? autoBarriers(line, corners) : config.barriers), ...(config.extraBarriers ?? [])];
  const barrierMeshes: Partial<Record<BarrierKind, MeshData[]>> = {};
  for (const b of barriers) {
    const sign = resolveSide(line, b.side, b);
    // A barrier never stands across the pit lane: kept to the track side of it there
    const mesh = buildWall(line, b, (s) => sign * (edgeOf(s) + b.offset), drape(-0.05), b.height ?? defaultBarrierHeight(b.kind), b.kind === 'fence' ? 3 : 4);
    (barrierMeshes[b.kind] ??= []).push(mesh);
  }
  if (pitWalls.length) (barrierMeshes.concrete ??= []).push(...pitWalls);

  // Objects
  const skipped: Skipped[] = [];
  const objects: PlacedObject[] = [];
  const marshals: EnvironmentObject[] = config.autoMarshalPosts
    ? corners.map((corner, i) => ({
        id: `auto-marshal-${i + 1}`,
        asset: 'marshalPost' as const,
        at: { pct: wrap(corner.from + (corner.lengthMeters * 0.5) / line.length), side: corner.sign > 0 ? ('right' as const) : ('left' as const), offset: corner.minRadius < 90 ? 33 : 18 },
        provenance: 'provisional' as const,
      }))
    : [];
  for (const object of [...config.objects, ...marshals]) {
    if (object.visible === false) {
      skipped.push({ id: object.id, reason: 'hidden' });
      continue;
    }
    if (object.minQuality && !q.objectsFrom.includes(object.minQuality)) {
      skipped.push({ id: object.id, reason: 'quality' });
      continue;
    }
    const placed = placeObject(line, terrain, object);
    if (!placed) {
      skipped.push({ id: object.id, reason: 'outsideTerrain' });
      continue;
    }
    if (!SPANS.includes(object.asset) && overlapsTrack(index, line, placed)) {
      skipped.push({ id: object.id, reason: 'overlapsTrack' });
      continue;
    }
    objects.push(placed);
  }

  const trees = scatterTrees(line, terrain, index, config, q, objects, pits.map(p => pitRoadZone(line, p)));

  const cameras = [
    ...config.cameras.map((c) => {
      const pose = poseAt(line, c.at.pct);
      const sign = sideSign(line, c.at.side);
      const o = sign * (pose.width / 2 + c.at.offset);
      const x = pose.position[0] + pose.left[0] * o;
      const y = pose.position[1] + pose.left[1] * o;
      return { id: c.id, eye: [x, y, terrain.heightAt(x, y) + c.height] as Vec3, label: c.id, fov: c.fov };
    }),
    ...(config.cameras.some(c => !c.id.startsWith('factory-cam-')) ? [] : autoTracksideCameras(line, corners, terrain.heightAt)),
  ];

  const terrainData = terrainMesh(terrain, 6);
  const meshes = {
    road,
    lines,
    startFinish,
    curbs: curbMeshes.length ? mergeMeshes(curbMeshes) : null,
    dirt,
    jumpBanks,
    runoff: Object.fromEntries(Object.entries(runoffBySurface).map(([k, v]) => [k, mergeMeshes(v!)])) as Partial<Record<SurfaceKind, MeshData>>,
    pitRoad: pitRoadMesh,
    pitMarkings,
    barriers: Object.fromEntries(Object.entries(barrierMeshes).map(([k, v]) => [k, mergeMeshes(v!)])) as Partial<Record<BarrierKind, MeshData>>,
    terrain: terrainData,
  };
  const all = [road, lines, startFinish, meshes.curbs, dirt, jumpBanks, pitRoadMesh, pitMarkings, terrainData, ...Object.values(meshes.runoff), ...Object.values(meshes.barriers)].filter(
    (m): m is MeshData => !!m
  );
  const explicitCurbs = config.curbs !== 'auto';
  return {
    line,
    racingLine,
    corners,
    meshes,
    terrain,
    surface: config.surface ?? 'asphalt',
    trees,
    objects,
    skipped,
    cameras,
    pit: config.pitRoad,
    secondaryPit: config.secondaryPitRoad,
    pitCones,
    curbs,
    curbColors: curbColorsFor(config),
    runoff,
    barriers,
    stats: {
      triangles: all.reduce((sum, m) => sum + triangleCount(m), 0),
      roadTriangles: triangleCount(road),
      terrainTriangles: triangleCount(terrainData),
      trees: trees.length,
      objects: objects.length,
      samples: line.samples.length,
      buildMs: now() - started,
    },
    provenance: {
      geometry: 'measured',
      elevation: line.hasAltitudes ? 'measured' : 'none',
      terrain: landscape ? elevationName(landscape.source) : config.terrain.mode,
      curbs: explicitCurbs && curbs.every((c) => c.provenance === 'measured') ? 'measured' : 'provisional',
      runoff: config.runoff !== 'auto' && runoff.every((r) => r.provenance === 'measured') ? 'measured' : 'provisional',
      objects: objects.every((o) => o.provenance === 'measured') && objects.length > 0 ? 'measured' : 'provisional',
    },
  };
}

const lift = (fn: HeightFn, by: number): HeightFn => (x, y, s, o) => fn(x, y, s, o) + by;
const defaultBarrierHeight = (kind: BarrierKind) => (kind === 'fence' ? 4 : kind === 'tires' ? 0.9 : kind === 'concrete' ? 1 : 0.75);

export function placeObject(line: TrackLine, terrain: TerrainField, object: EnvironmentObject): PlacedObject | null {
  const base = ASSET_SIZES[object.asset];
  const scale = object.scale ?? 1;
  const size: Vec3 = Array.isArray(scale) ? [base[0] * scale[0], base[1] * scale[1], base[2] * scale[2]] : [base[0] * scale, base[1] * scale, base[2] * scale];
  let x: number;
  let y: number;
  let yaw: number;
  if ('pct' in object.at) {
    const pose = poseAt(line, object.at.pct);
    if (SPANS.includes(object.asset)) {
      // Across the road: centered on it, as long as the road is wide plus room either side
      x = pose.position[0];
      y = pose.position[1];
      yaw = pose.heading;
      size[1] = pose.width + 8;
    } else {
      const sign = sideSign(line, object.at.side);
      const o = sign * (pose.width / 2 + object.at.offset + size[1] / 2);
      x = pose.position[0] + pose.left[0] * o;
      y = pose.position[1] + pose.left[1] * o;
      // Local +y faces the road
      yaw = pose.heading + (sign > 0 ? Math.PI : 0);
    }
  } else {
    x = object.at.east;
    y = object.at.north;
    yaw = 0;
  }
  yaw += ((object.rotation ?? 0) * Math.PI) / 180;
  const margin = terrain.cell;
  const maxX = terrain.minX + (terrain.cols - 1) * terrain.cell;
  const maxY = terrain.minY + (terrain.rows - 1) * terrain.cell;
  if (x < terrain.minX + margin || x > maxX - margin || y < terrain.minY + margin || y > maxY - margin) return null;
  let ground = terrain.heightAt(x, y);
  let foundationDepth = 0;
  if (SPANS.includes(object.asset)) {
    ground = poseAt(line, (object.at as { pct: number }).pct).position[2];
  } else {
    const corners = footprint({ position: [x, y, 0], yaw, size });
    const heights = corners.map(([cx, cy]) => terrain.heightAt(cx, cy));
    const lowest = Math.min(ground, ...heights);
    if (['grandstand', 'bleachers', 'pitBuilding', 'garageRow'].includes(object.asset)) {
      // Tall changes of grade can bury the front of a long stand or garage. Sample both
      // edges along its length and support the downhill end with a concrete base.
      const steps = Math.ceil(size[0] / terrain.cell);
      let floor = ground;
      let bottom = lowest;
      for (let i = 0; i <= steps; i++) {
        for (const [a, b] of [[0, 1], [3, 2]]) {
          const [cx, cy] = corners[a];
          const z = terrain.heightAt(cx + (corners[b][0] - cx) * i / steps, cy + (corners[b][1] - cy) * i / steps);
          bottom = Math.min(bottom, z);
          // The seats rise towards the back, which can sit partway into a hillside.
          const bank = a === 0 && (object.asset === 'grandstand' || object.asset === 'bleachers');
          floor = Math.max(floor, z - size[2] * (bank ? 0.55 : 0.12));
        }
      }
      foundationDepth = floor - bottom;
      ground = floor;
    } else ground = lowest;
  }
  return {
    id: object.id,
    foundationDepth,
    asset: object.asset,
    position: [x, y, ground + (object.elevationOffset ?? 0)],
    yaw,
    size,
    castShadow: object.castShadow ?? object.asset !== 'marshalPost',
    assetUrl: object.assetUrl,
    label: object.label,
    provenance: object.provenance,
  };
}

// The four corners of an object's footprint
export function footprint(o: Pick<PlacedObject, 'position' | 'yaw' | 'size'>): [number, number][] {
  const [x, y] = o.position;
  const c = Math.cos(o.yaw);
  const s = Math.sin(o.yaw);
  const hx = o.size[0] / 2;
  const hy = o.size[1] / 2;
  return [
    [-hx, -hy],
    [hx, -hy],
    [hx, hy],
    [-hx, hy],
  ].map(([a, b]) => [x + a * c - b * s, y + a * s + b * c]);
}

// Whether any of an object's footprint (corners, middle and edge midpoints) is on or right beside the road
export function overlapsTrack(index: ReturnType<typeof trackIndex>, line: TrackLine, o: PlacedObject): boolean {
  const corners = footprint(o);
  const points: [number, number][] = [...corners, [o.position[0], o.position[1]]];
  for (let k = 0; k < 4; k++) {
    const [a, b] = [corners[k], corners[(k + 1) % 4]];
    for (let t = 0.25; t < 1; t += 0.25) points.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return points.some(([x, y]) => {
    const near = index.nearest(x, y, 60);
    return !!near && near.distance < line.samples[near.index].width / 2 + 3;
  });
}

// Where pit road runs, so trees keep off it
function pitRoadZone(line: TrackLine, pit: PitRoadDef) {
  return { from: pit.from, to: pit.to, sign: sideSign(line, pit.side), outer: (s: TrackSample) => pit.straight ? pitEdges(line, pit, s.pct, s.width)[1] - edgeOf(s) + 25 : pit.offset + pit.width + 25 };
}

// Trees: a jittered grid over the land, kept where seeded noise says it's wooded, clear of the road, runoff, pit lane
// and objects; decorative (where real woods are is for Track Studio)
function scatterTrees(
  line: TrackLine,
  terrain: TerrainField,
  index: ReturnType<typeof trackIndex>,
  config: VirtualCircuitConfig,
  q: QualitySettings,
  objects: PlacedObject[],
  pits: ReturnType<typeof pitRoadZone>[]
): Tree[] {
  const v = config.vegetation;
  const density = Math.max(0, v.density * q.treeShare);
  if (density <= 0) return [];
  const spacing = Math.sqrt(10000 / density);
  const rng = mulberry32(v.seed);
  const patch = patchNoise(v.seed + 1);
  const trees: Tree[] = [];
  const select = mulberry32(v.seed + 2);
  let candidates = 0;
  const canopy = terrain.landscape?.kindsKnown ? { evergreen: hueOf(terrain.landscape.canopy.evergreen), deciduous: hueOf(terrain.landscape.canopy.deciduous) } : null;
  // Anchor the forest to the original quality grid. Refining the terrain only
  // moves tree roots vertically, without re-seeding the woodland.
  const margin = Math.min(config.terrain.margin, q.terrainMargin);
  const minX = Math.floor((line.bounds.minX - margin) / q.terrainCell) * q.terrainCell;
  const minY = Math.floor((line.bounds.minY - margin) / q.terrainCell) * q.terrainCell;
  const maxX = Math.ceil((line.bounds.maxX + margin) / q.terrainCell) * q.terrainCell;
  const maxY = Math.ceil((line.bounds.maxY + margin) / q.terrainCell) * q.terrainCell;
  const objectBoxes = objects.map((o) => ({ o, r: Math.hypot(o.size[0], o.size[1]) / 2 + 6 }));
  for (let y = minY + spacing / 2; y < maxY; y += spacing) {
    for (let x = minX + spacing / 2; x < maxX; x += spacing) {
      const px = x + (rng() - 0.5) * spacing;
      const py = y + (rng() - 0.5) * spacing;
      const keep = rng();
      if (terrain.landscape ? !terrain.landscape.wooded(px, py) || keep > v.cover : patch(px, py) < 1 - v.cover) continue;
      if (keep > 0.92) continue;
      const near = index.nearest(px, py, 240);
      if (terrain.landscape && keep > v.cover * Math.max(0.045, 1 - (near?.distance ?? 240) / 240)) continue;
      if (near) {
        const sample = line.samples[near.index];
        const beyond = near.distance - sample.width / 2;
        if (beyond < v.clearance) continue;
        if (pits.some(pit => withinRange(sample.pct, pit.from, pit.to) && Math.sign(near.offset) === pit.sign && beyond < pit.outer(sample))) continue;
      }
      if (objectBoxes.some(({ o, r }) => Math.hypot(o.position[0] - px, o.position[1] - py) < r)) continue;
      // Where the photograph tells evergreens from hardwoods (leaf-off imagery), it decides; else a seeded mix
      const random = rng();
      const pine = canopy ? terrain.landscape!.evergreen(px, py) : random < 0.62;
      const height = pine ? 14 + rng() * 12 : 9 + rng() * 9;
      candidates++;
      const slot = candidates <= q.maxTrees ? candidates - 1 : Math.floor(select() * candidates);
      if (slot >= q.maxTrees) continue;
      trees[slot] = {
        position: [px, py, terrain.heightAt(px, py) - 0.2],
        height,
        radius: pine ? height * (0.18 + rng() * 0.06) : height * (0.32 + rng() * 0.1),
        kind: pine ? 'pine' : 'broadleaf',
        tint: rng(),
        yaw: rng() * Math.PI * 2,
        ...(canopy ? canopy[pine ? 'evergreen' : 'deciduous'] : {}),
      };
    }
  }
  return trees;
}

// An sRGB colour's hue and saturation (HSL, 0..1)
function hueOf([r, g, b]: [number, number, number]): { hue: number; saturation: number } {
  const [red, green, blue] = [r / 255, g / 255, b / 255];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const chroma = max - min;
  if (chroma === 0) return { hue: 0.25, saturation: 0 };
  const lightness = (max + min) / 2;
  const saturation = chroma / (1 - Math.abs(2 * lightness - 1));
  const sector = max === red ? ((green - blue) / chroma + 6) % 6 : max === green ? (blue - red) / chroma + 2 : (red - green) / chroma + 4;
  return { hue: sector / 6, saturation };
}

// 0..1 patches a few hundred meters across
function patchNoise(seed: number): (x: number, y: number) => number {
  const rng = mulberry32(seed);
  const waves = Array.from({ length: 5 }, (_, k) => ({ a: rng() * Math.PI * 2, l: 140 + rng() * 260 / (1 + k * 0.5), p: rng() * Math.PI * 2 }));
  return (x, y) => {
    let sum = 0;
    for (const w of waves) sum += Math.sin(((x * Math.cos(w.a) + y * Math.sin(w.a)) / w.l) * Math.PI * 2 + w.p);
    return 0.5 + sum / (waves.length * 2);
  };
}
