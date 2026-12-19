// Closes a driven track outline at the start/finish line (fix_track_line_at_start_finish). A recorded lap's first
// and last outline points often sit a few metres apart laterally, so a closed Catmull-Rom (the 3D road) jumps there.
// This shifts a short window at each end so the closing chord is one typical step along the track: the line meets
// and is smooth. Already-closed loops are left alone. Pure, so scripts/track-outlines.test.mjs runs it with node.

export type OutlineKind = 'latlon' | 'meters';
export type TrackLinePoints = [number, number][];

const MIN_POINTS = 10;
const MIN_BLEND_M = 40;
const MAX_BLEND_M = 120;
const DEFAULT_BLEND_M = 50;

const METERS_PER_DEG_LAT = 110_540;

function metersPerDegLon(lat: number): number {
  return 111_320 * Math.cos((lat * Math.PI) / 180);
}

function originOf(points: TrackLinePoints): [number, number] {
  return [
    points.reduce((sum, p) => sum + p[0], 0) / points.length,
    points.reduce((sum, p) => sum + p[1], 0) / points.length,
  ];
}

function toLocal(origin: [number, number], [lat, lon]: [number, number]): [number, number] {
  return [(lon - origin[1]) * metersPerDegLon(origin[0]), (lat - origin[0]) * METERS_PER_DEG_LAT];
}

function fromLocal(origin: [number, number], [east, north]: [number, number]): [number, number] {
  return [origin[0] + north / METERS_PER_DEG_LAT, origin[1] + east / metersPerDegLon(origin[0])];
}

function hypot2(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

function unit(dx: number, dy: number): [number, number] {
  const h = Math.hypot(dx, dy);
  return h > 1e-9 ? [dx / h, dy / h] : [1, 0];
}

function cosineBlend(distance: number, window: number): number {
  if (window <= 0 || distance >= window) return 0;
  if (distance <= 0) return 1;
  return 0.5 * (1 + Math.cos((Math.PI * distance) / window));
}

function alongDistances(points: TrackLinePoints): { prefix: number[]; suffix: number[]; open: number } {
  const n = points.length;
  const prefix = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) prefix[i] = prefix[i - 1] + hypot2(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
  const suffix = new Array<number>(n).fill(0);
  for (let i = n - 2; i >= 0; i--) suffix[i] = suffix[i + 1] + hypot2(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]);
  return { prefix, suffix, open: prefix[n - 1] };
}

function headingAtSeam(points: TrackLinePoints): [number, number] {
  const n = points.length;
  const incoming = unit(points[n - 1][0] - points[n - 2][0], points[n - 1][1] - points[n - 2][1]);
  const outgoing = unit(points[1][0] - points[0][0], points[1][1] - points[0][1]);
  if (incoming[0] * outgoing[0] + incoming[1] * outgoing[1] < 0.2) return incoming;
  return unit(incoming[0] + outgoing[0], incoming[1] + outgoing[1]);
}

function closeLocal(points: TrackLinePoints, alts: number[] | null | undefined): { points: TrackLinePoints; alts?: number[] } {
  const n = points.length;
  if (n < MIN_POINTS) return { points: points.map((p) => [p[0], p[1]]), ...(alts?.length === n ? { alts: alts.slice() } : {}) };
  const { prefix, suffix, open } = alongDistances(points);
  if (!(open > MIN_BLEND_M)) return { points: points.map((p) => [p[0], p[1]]), ...(alts?.length === n ? { alts: alts.slice() } : {}) };

  const meanStep = open / (n - 1);
  const heading = headingAtSeam(points);
  const currentClose: [number, number] = [points[0][0] - points[n - 1][0], points[0][1] - points[n - 1][1]];
  const targetClose: [number, number] = [heading[0] * meanStep, heading[1] * meanStep];
  const correction: [number, number] = [targetClose[0] - currentClose[0], targetClose[1] - currentClose[1]];
  const miss = Math.hypot(correction[0], correction[1]);
  const closeLen = Math.hypot(currentClose[0], currentClose[1]);
  const window = Math.min(
    MAX_BLEND_M,
    open * 0.12,
    Math.max(DEFAULT_BLEND_M, 5 * miss, 4 * Math.abs(closeLen - meanStep), MIN_BLEND_M)
  );

  const out: TrackLinePoints = points.map((p) => [p[0], p[1]]);
  for (let i = 0; i < n; i++) {
    if (prefix[i] <= suffix[i]) {
      const w = cosineBlend(prefix[i], window);
      out[i][0] += (correction[0] / 2) * w;
      out[i][1] += (correction[1] / 2) * w;
    } else {
      const w = cosineBlend(suffix[i], window);
      out[i][0] -= (correction[0] / 2) * w;
      out[i][1] -= (correction[1] / 2) * w;
    }
  }

  if (!alts || alts.length !== n || !alts.every(Number.isFinite)) return { points: out };

  const incomingAlt = alts[n - 1] - alts[n - 2];
  const outgoingAlt = alts[1] - alts[0];
  const targetAltClose = (incomingAlt + outgoingAlt) / 2;
  const currentAltClose = alts[0] - alts[n - 1];
  const altCorrection = targetAltClose - currentAltClose;
  const closedAlts = alts.slice();
  for (let i = 0; i < n; i++) {
    if (prefix[i] <= suffix[i]) closedAlts[i] += (altCorrection / 2) * cosineBlend(prefix[i], window);
    else closedAlts[i] -= (altCorrection / 2) * cosineBlend(suffix[i], window);
  }
  return { points: out, alts: closedAlts };
}

function roundLatLon(points: TrackLinePoints): TrackLinePoints {
  return points.map(([lat, lon]): [number, number] => [Math.round(lat * 1e7) / 1e7, Math.round(lon * 1e7) / 1e7]);
}

function roundAlts(alts: number[]): number[] {
  return alts.map((alt) => Math.round(alt * 100) / 100);
}

/**
 * Smooths a track outline so the start/finish line is continuous: the first and last points stay one typical step
 * apart along the track, with no lateral jump. `kind` is Track Data's (`latlon` degrees, or `meters` east/north).
 */
export function fixTrackLineAtStartFinish(
  points: TrackLinePoints,
  alts?: number[] | null,
  kind: OutlineKind = 'latlon'
): { points: TrackLinePoints; alts?: number[] } {
  if (kind === 'meters') return closeLocal(points, alts);
  const origin = originOf(points);
  const local = points.map((p) => toLocal(origin, p));
  const closed = closeLocal(local, alts);
  return {
    points: roundLatLon(closed.points.map((p) => fromLocal(origin, p))),
    ...(closed.alts ? { alts: roundAlts(closed.alts) } : {}),
  };
}

/** Snake_case name from the request; same as {@link fixTrackLineAtStartFinish}. */
export const fix_track_line_at_start_finish = fixTrackLineAtStartFinish;

export function closedTrackOutline<T extends { kind: OutlineKind; points: TrackLinePoints; alts?: number[] }>(outline: T): T {
  if (!outline.points || outline.points.length < MIN_POINTS) return outline;
  const closed = fixTrackLineAtStartFinish(outline.points, outline.alts, outline.kind);
  return {
    ...outline,
    points: closed.points,
    ...(closed.alts ? { alts: closed.alts } : outline.alts ? { alts: outline.alts } : {}),
  };
}
