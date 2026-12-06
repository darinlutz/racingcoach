// 3D Track Analysis's geographic calibration (docs/track-3d-analysis.md, Track Map Manager), pure: no Cesium, React
// or I/O, so Node tests it (scripts/track3d.test.mjs).
//
// What it is: a display transform that moves a track's drawn lines onto the satellite imagery, when the imagery and
// the simulator's positions disagree by a few meters. It never changes a lap: every engineering figure (distances,
// lines' difference, speeds) is measured from the lap's own samples, and this is applied to the copy the 3D view draws.
//
// Where it sits: iRacing laps carry WGS84 Lat/Lon/Alt already; ACC and AC laps are placed on the earth by the server's
// rigid fit of their world coordinates to the mapped iRacing track (src/lib/worldAlignment.ts, the coordinate axes,
// mirror, turn and move). So there is one simulator-to-WGS84 transform per simulator track, and this calibration is
// only the last step, from those positions to where the imagery shows the track.
//
// The transform is a 2D similarity in the local East-North-Up plane of `origin` (WGS84, through ECEF, so it's exact
// at any latitude): rotate by `rotationDeg` (clockwise seen from above, like a compass) and scale by `scale` about the
// origin, then move by `eastM`, `northM`; heights move by `altitudeM`. Rigid (scale 1) unless an Admin allows scale,
// as a scale away from 1 distorts the track's length.

export type GeoPoint = { lat: number; lon: number };
export type LatLon = [number, number];

export type MapTransform = {
  originLat: number;
  originLon: number;
  eastM: number;
  northM: number;
  rotationDeg: number;
  scale: number;
  altitudeM: number;
};

// A control point: `source` is where the simulator's positions put a place on the track (picked on the track's
// outline), `target` where the imagery shows that place
export type CalibrationPoint = { id: string; source: LatLon; target: LatLon };

// Verification tolerances: the calibrated lines must lie this close to the imagery at the control points (m). iRacing's
// positions already agree with Esri's imagery to about the width of the curbs
export const VERIFY_MAX_RMS_M = 2;
export const VERIFY_MAX_ERROR_M = 4;
// At least this many control points, spread around the circuit (not one anchor)
export const MIN_CALIBRATION_POINTS = 3;
// The points must span at least this share of the track's extent, and not lie on one line (the smaller spread of the
// points across their main direction, as a share of the larger)
export const MIN_SPAN_SHARE = 0.4;
export const MIN_SPREAD_RATIO = 0.1;
// Limits a transform may have: a calibration corrects imagery offsets, never moves a track to another place
export const MAX_OFFSET_M = 500;
export const MAX_ALTITUDE_OFFSET_M = 200;
export const SCALE_RANGE = [0.95, 1.05] as const;
export const MAX_POINTS_STORED = 40;

// ---- WGS84 / ECEF / ENU ----------------------------------------------------------------------------------------

const A = 6378137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const toRad = Math.PI / 180;
const toDeg = 180 / Math.PI;

export function toEcef(lat: number, lon: number, h = 0): [number, number, number] {
  const phi = lat * toRad;
  const lam = lon * toRad;
  const sinPhi = Math.sin(phi);
  const n = A / Math.sqrt(1 - E2 * sinPhi * sinPhi);
  return [(n + h) * Math.cos(phi) * Math.cos(lam), (n + h) * Math.cos(phi) * Math.sin(lam), (n * (1 - E2) + h) * sinPhi];
}

export function fromEcef(x: number, y: number, z: number): { lat: number; lon: number; h: number } {
  const lon = Math.atan2(y, x);
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - E2));
  let h = 0;
  for (let i = 0; i < 6; i++) {
    const sinLat = Math.sin(lat);
    const n = A / Math.sqrt(1 - E2 * sinLat * sinLat);
    h = p / Math.cos(lat) - n;
    lat = Math.atan2(z, p * (1 - (E2 * n) / (n + h)));
  }
  return { lat: lat * toDeg, lon: lon * toDeg, h };
}

// The local East-North-Up frame at an origin on the ellipsoid
export function enuFrame(originLat: number, originLon: number) {
  const o = toEcef(originLat, originLon, 0);
  const phi = originLat * toRad;
  const lam = originLon * toRad;
  const sp = Math.sin(phi), cp = Math.cos(phi), sl = Math.sin(lam), cl = Math.cos(lam);
  return {
    toEnu(lat: number, lon: number, h = 0): [number, number, number] {
      const [x, y, z] = toEcef(lat, lon, h);
      const dx = x - o[0], dy = y - o[1], dz = z - o[2];
      return [-sl * dx + cl * dy, -sp * cl * dx - sp * sl * dy + cp * dz, cp * cl * dx + cp * sl * dy + sp * dz];
    },
    fromEnu(e: number, n: number, u: number): { lat: number; lon: number; h: number } {
      const dx = -sl * e - sp * cl * n + cp * cl * u;
      const dy = cl * e - sp * sl * n + cp * sl * u;
      const dz = cp * n + sp * u;
      return fromEcef(o[0] + dx, o[1] + dy, o[2] + dz);
    },
  };
}

// ---- The transform ---------------------------------------------------------------------------------------------

export function identityTransform(origin: GeoPoint): MapTransform {
  return { originLat: origin.lat, originLon: origin.lon, eastM: 0, northM: 0, rotationDeg: 0, scale: 1, altitudeM: 0 };
}

export const isIdentity = (t: MapTransform) =>
  t.eastM === 0 && t.northM === 0 && t.rotationDeg === 0 && t.scale === 1 && t.altitudeM === 0;

// A point in the origin's plane moved by the transform (e, n in meters)
export function moveEn(t: MapTransform, e: number, n: number): [number, number] {
  const th = t.rotationDeg * toRad;
  const c = Math.cos(th), s = Math.sin(th);
  return [t.scale * (e * c + n * s) + t.eastM, t.scale * (-e * s + n * c) + t.northM];
}

export function unmoveEn(t: MapTransform, e: number, n: number): [number, number] {
  const th = t.rotationDeg * toRad;
  const c = Math.cos(th), s = Math.sin(th);
  const x = (e - t.eastM) / t.scale, y = (n - t.northM) / t.scale;
  return [x * c - y * s, x * s + y * c];
}

// A transformer for many points: builds the frame once
export function transformer(t: MapTransform) {
  const frame = enuFrame(t.originLat, t.originLon);
  const identity = isIdentity(t);
  return {
    apply(lat: number, lon: number): LatLon {
      if (identity) return [lat, lon];
      const [e, n, u] = frame.toEnu(lat, lon, 0);
      const [e2, n2] = moveEn(t, e, n);
      const g = frame.fromEnu(e2, n2, u);
      return [g.lat, g.lon];
    },
    invert(lat: number, lon: number): LatLon {
      if (identity) return [lat, lon];
      const [e, n, u] = frame.toEnu(lat, lon, 0);
      const [e2, n2] = unmoveEn(t, e, n);
      const g = frame.fromEnu(e2, n2, u);
      return [g.lat, g.lon];
    },
    enu: (lat: number, lon: number): [number, number] => {
      const [e, n] = frame.toEnu(lat, lon, 0);
      return [e, n];
    },
    altitude: (alt: number) => (Number.isFinite(alt) ? alt + t.altitudeM : alt),
  };
}

// The transform turned by `deltaDeg` about where its origin now is (eastM, northM), the Track Map Manager's rotate
// drag: as rotation is about the origin before the move, only the angle changes
export const rotatedBy = (t: MapTransform, deltaDeg: number): MapTransform => ({ ...t, rotationDeg: normalizeDeg(t.rotationDeg + deltaDeg) });

export const normalizeDeg = (d: number) => {
  const x = ((((d + 180) % 360) + 360) % 360) - 180;
  return Object.is(x, -0) ? 0 : x;
};

// ---- Fitting ---------------------------------------------------------------------------------------------------

// The best-fit transform from control points (least squares, Umeyama's closed form in the origin's plane): rigid
// unless allowScale. Needs 2 points (a single anchor can't fix the rotation); null with fewer. Keeps the altitude offset
export function fitTransform(points: CalibrationPoint[], base: MapTransform, allowScale = false): MapTransform | null {
  if (points.length < 2) return null;
  const frame = enuFrame(base.originLat, base.originLon);
  const src = points.map((p) => frame.toEnu(p.source[0], p.source[1], 0));
  const dst = points.map((p) => frame.toEnu(p.target[0], p.target[1], 0));
  const k = points.length;
  const ma = [src.reduce((s, p) => s + p[0], 0) / k, src.reduce((s, p) => s + p[1], 0) / k];
  const mb = [dst.reduce((s, p) => s + p[0], 0) / k, dst.reduce((s, p) => s + p[1], 0) / k];
  let dot = 0, cross = 0, norm = 0;
  for (let i = 0; i < k; i++) {
    const ax = src[i][0] - ma[0], ay = src[i][1] - ma[1];
    const bx = dst[i][0] - mb[0], by = dst[i][1] - mb[1];
    dot += ax * bx + ay * by;
    cross += ax * by - ay * bx;
    norm += ax * ax + ay * ay;
  }
  if (norm < 1e-6) return null;
  // Counterclockwise angle from source to target; the transform's rotation is clockwise
  const phi = Math.atan2(cross, dot);
  const scale = allowScale ? Math.hypot(dot, cross) / norm : 1;
  const rotationDeg = normalizeDeg(-phi * toDeg);
  const t: MapTransform = { ...base, rotationDeg, scale, eastM: 0, northM: 0 };
  const [me, mn] = moveEn(t, ma[0], ma[1]);
  return { ...t, eastM: mb[0] - me, northM: mb[1] - mn };
}

export type Residuals = { perPoint: number[]; rms: number | null; max: number | null };

// How far each control point's source, once transformed, is from its target (m), with the RMS and the largest
export function residuals(points: CalibrationPoint[], t: MapTransform): Residuals {
  if (points.length === 0) return { perPoint: [], rms: null, max: null };
  const tr = transformer(t);
  const frame = enuFrame(t.originLat, t.originLon);
  const perPoint = points.map((p) => {
    const [lat, lon] = tr.apply(p.source[0], p.source[1]);
    const a = frame.toEnu(lat, lon, 0);
    const b = frame.toEnu(p.target[0], p.target[1], 0);
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  });
  const rms = Math.sqrt(perPoint.reduce((s, d) => s + d * d, 0) / perPoint.length);
  return { perPoint, rms, max: Math.max(...perPoint) };
}

// How spread round the circuit the control points are, for pointsSpread and the Track Map Manager's warning:
// spanShare, the two points farthest apart as a share of the diagonal of the track's extent (at least MIN_SPAN_SHARE);
// spreadRatio, their spread across their main direction as a share of their spread along it (the square roots of their
// covariance's eigenvalues; at least MIN_SPREAD_RATIO, 0 when they lie on one line). Null with fewer than
// MIN_CALIBRATION_POINTS points or no extent. `extent` is the track's outline (or line) the points are on
export type PointSpread = { spanShare: number; spreadRatio: number };

export function pointSpread(points: CalibrationPoint[], extent: LatLon[], origin: GeoPoint): PointSpread | null {
  if (points.length < MIN_CALIBRATION_POINTS || extent.length < 2) return null;
  const frame = enuFrame(origin.lat, origin.lon);
  const pts = points.map((p) => frame.toEnu(p.source[0], p.source[1], 0));
  const ext = extent.map(([lat, lon]) => frame.toEnu(lat, lon, 0));
  const e = ext.map((p) => p[0]), n = ext.map((p) => p[1]);
  const diag = Math.hypot(Math.max(...e) - Math.min(...e), Math.max(...n) - Math.min(...n));
  let span = 0;
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) span = Math.max(span, Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]));
  const k = pts.length;
  const me = pts.reduce((s, p) => s + p[0], 0) / k, mn = pts.reduce((s, p) => s + p[1], 0) / k;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) {
    sxx += (p[0] - me) ** 2;
    syy += (p[1] - mn) ** 2;
    sxy += (p[0] - me) * (p[1] - mn);
  }
  const tr = sxx + syy, det = sxx * syy - sxy * sxy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const big = tr / 2 + disc, small = Math.max(0, tr / 2 - disc);
  return { spanShare: diag > 0 ? span / diag : 0, spreadRatio: big > 0 ? Math.sqrt(small / big) : 0 };
}

// Whether the control points are spread round the circuit: span a good share of the track's extent and don't lie on
// one line (pointSpread)
export function pointsSpread(points: CalibrationPoint[], extent: LatLon[], origin: GeoPoint): boolean {
  const m = pointSpread(points, extent, origin);
  return !!m && m.spanShare >= MIN_SPAN_SHARE && m.spreadRatio >= MIN_SPREAD_RATIO;
}

// ---- Status ----------------------------------------------------------------------------------------------------

export type CalibrationState = 'notConfigured' | 'calibrationRequired' | 'calibrated' | 'verified';
export type TrackMapStatus = CalibrationState | 'enabled' | 'disabled';
export type VerifyProblem = 'tooFewPoints' | 'pointsNotSpread' | 'errorTooLarge';

export type CalibrationSummary = {
  points: CalibrationPoint[];
  transform: MapTransform;
  extent: LatLon[];
  isVerified: boolean;
  isEnabled: boolean;
};

// Why the calibration can't be verified yet ([] when it can)
export function verifyProblems(c: Pick<CalibrationSummary, 'points' | 'transform' | 'extent'>): VerifyProblem[] {
  const problems: VerifyProblem[] = [];
  if (c.points.length < MIN_CALIBRATION_POINTS) problems.push('tooFewPoints');
  else if (!pointsSpread(c.points, c.extent, { lat: c.transform.originLat, lon: c.transform.originLon })) problems.push('pointsNotSpread');
  const r = residuals(c.points, c.transform);
  if (r.rms !== null && (r.rms > VERIFY_MAX_RMS_M || (r.max ?? 0) > VERIFY_MAX_ERROR_M)) problems.push('errorTooLarge');
  return problems;
}

export function calibrationState(c: CalibrationSummary | null): CalibrationState {
  if (!c) return 'notConfigured';
  if (c.isVerified) return 'verified';
  return verifyProblems(c).length === 0 ? 'calibrated' : 'calibrationRequired';
}

// The one status the Track Map Manager shows: Enabled once verified and turned on, Disabled when an Admin turned a
// configuration off (or it lost its verification), else how far its calibration has got
export function trackMapStatus(c: (CalibrationSummary & { exists: boolean; disabledByAdmin: boolean }) | null): TrackMapStatus {
  if (!c || !c.exists) return 'notConfigured';
  if (c.isEnabled && c.isVerified) return 'enabled';
  if (c.disabledByAdmin) return 'disabled';
  return calibrationState(c);
}

// Whether a viewer gets the laps' precise lines on the imagery: Admins always (they see the status beside them);
// anyone else only on a track whose configuration is verified and enabled, else the labelled approximate lines on the
// track's centerline (docs/track-3d-analysis.md). No configuration counts as not verified
export function preciseLinesAllowed(config: { isVerified: boolean; isEnabled: boolean } | null, isAdmin: boolean): boolean {
  return isAdmin || Boolean(config?.isVerified && config.isEnabled);
}

// ---- Picking ---------------------------------------------------------------------------------------------------

// The nearest place to `p` on a polyline (in the origin's plane): the segment and how far along it, and the distance
// (m). The Track Map Manager snaps a control point's source to the outline with it, then finds the same place on the
// untransformed outline (the same segment and fraction, as the transform is a similarity)
export function nearestOnPolyline(line: LatLon[], p: LatLon, origin: GeoPoint): { segment: number; fraction: number; distance: number } | null {
  if (line.length < 2) return null;
  const frame = enuFrame(origin.lat, origin.lon);
  const q = frame.toEnu(p[0], p[1], 0);
  const pts = line.map(([lat, lon]) => frame.toEnu(lat, lon, 0));
  let best: { segment: number; fraction: number; distance: number } | null = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const f = len2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len2)) : 0;
    const d = Math.hypot(a[0] + f * dx - q[0], a[1] + f * dy - q[1]);
    if (!best || d < best.distance) best = { segment: i, fraction: f, distance: d };
  }
  return best;
}

export function pointAlong(line: LatLon[], segment: number, fraction: number): LatLon {
  const a = line[segment], b = line[Math.min(segment + 1, line.length - 1)];
  return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
}

// Where an outline is centered: the mean of its points, the configuration's default origin
export function centroid(points: LatLon[]): GeoPoint | null {
  if (points.length === 0) return null;
  return { lat: points.reduce((s, p) => s + p[0], 0) / points.length, lon: points.reduce((s, p) => s + p[1], 0) / points.length };
}

// Whether a transform is within what a calibration may do
export function transformInBounds(t: MapTransform): boolean {
  return (
    [t.originLat, t.originLon, t.eastM, t.northM, t.rotationDeg, t.scale, t.altitudeM].every(Number.isFinite) &&
    Math.abs(t.originLat) <= 90 &&
    Math.abs(t.originLon) <= 180 &&
    Math.hypot(t.eastM, t.northM) <= MAX_OFFSET_M &&
    Math.abs(t.altitudeM) <= MAX_ALTITUDE_OFFSET_M &&
    t.scale >= SCALE_RANGE[0] &&
    t.scale <= SCALE_RANGE[1] &&
    Math.abs(t.rotationDeg) <= 180
  );
}
