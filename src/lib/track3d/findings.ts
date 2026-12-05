// 3D Track Analysis's evidence for the AI Race Engineer (docs/track-3d-analysis.md, phase 6), pure: no React, Cesium
// or I/O, so Node tests it (scripts/track3d.test.mjs). Each finding is something measured on the two laps in one of
// Track Data's focus areas (Lap Compare's own areaStats and lapEvents, and the walls' LapChannels3D), with the places
// it happened on each lap. The AI summary may only point at these by ID (F1, F2, ...): it never gives a place, a
// coordinate or a telemetry event of its own, so every "Show on 3D Map" is the laps' own evidence.

import { areaStats, areaTrace, type LapSamples } from '../lapData.ts';
import { detectLapEvents, type LapEvents } from '../lapEvents.ts';
import { DISTANCE_UNIT, distanceFromMeters, SPEED_UNIT, speedFromMetersPerSecond, type Units } from '../units.ts';
import type { CameraMode } from './cameraRig.ts';
import type { ChartChannel } from './lapAnalysis3d.ts';
import { inArea, type LapChannels3D, type WallMode } from './telemetryWalls.ts';

export const FINDING_KINDS = [
  'timeLoss',
  'brakeEarly',
  'brakeLate',
  'trailBraking',
  'abs',
  'minSpeed',
  'understeer',
  'oversteer',
  'steering',
  'throttleLate',
  'throttleEarly',
  'line',
] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];
// What the map highlights: the area, the braking zone, the stretch from the apex to the throttle, the corner from
// turn-in to the apex, or the place the lines are furthest apart
export type HighlightType = 'segment' | 'brakingZone' | 'throttleZone' | 'cornerPhase' | 'line';

// The smallest differences reported. Below them the two laps did the same thing as far as the data can tell
export const THRESHOLDS = {
  timeLossS: 0.05,
  brakePointM: 5,
  throttlePointM: 5,
  minSpeedMps: 0.56, // 2 km/h
  trailM: 10,
  balanceDeg: 1,
  absShare: 0.1,
  lineM: 1,
  steeringDeg: 5,
  steeringShare: 0.1,
} as const;
const MAX_FINDINGS = 40;

// value units: 'm' distance, 'mps' speed, 'deg' angle, 'share' 0-1, 's' seconds
export type FindingUnit = 'm' | 'mps' | 'deg' | 'share' | 's';

export type LapFinding = {
  id: string;
  kind: FindingKind;
  // Track Data's focus area. Track Data has no corner IDs of their own: a focus area is the corner
  area: string;
  // The stretch to highlight: lap positions (0-1, end before start when it crosses the line)
  start: number;
  end: number;
  metric: WallMode;
  chart: ChartChannel;
  highlight: HighlightType;
  camera: CameraMode;
  // Where it happened on each lap (lap positions), null when that lap has no such event
  at: { target: number | null; compare: number | null };
  // Compare minus Target through the area (s, + the Compare lap slower)
  areaDelta: number;
  // The measurement on each lap and its difference (Compare minus Target, or Compare against Target for places:
  // + later), in unit
  target: number;
  compare: number;
  diff: number;
  unit: FindingUnit;
  // The understeer and oversteer balance is estimated for a typical GT3 (lapChannels.ts)
  estimated?: boolean;
};

// The spec's structured reference for a finding (docs/track-3d-analysis.md): the IDs it's tied to and what the map shows
export type FindingReference = {
  trackId: string;
  // iRacing's track key names the layout too (e.g. "monza full"), so it's both
  layoutId: string;
  focusAreaId: string;
  cornerId: string;
  lapIds: { target: string; compare: string };
  startDistance: number; // meters from the line
  endDistance: number;
  telemetryMetric: WallMode;
  highlightType: HighlightType;
  recommendedCameraMode: CameraMode;
};

export type FindingLap = { samples: LapSamples; seconds: number; channels: LapChannels3D };
// Lap Compare's driving line through an area (lapDrivingLine.ts): the Compare lap's largest distance from the Target
// line, and where in the area (0-100 %)
export type FindingLine = { area: string; secondsDiff: number; maxOffsetM: number; maxOffsetAtPct: number };

const wrap = (pct: number) => ((pct % 1) + 1) % 1;

// Signed distance (m) from a to b along the lap, the short way round: + b is later
function along(a: number, b: number, lapLengthM: number) {
  let d = wrap(b) - wrap(a);
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return d * lapLengthM;
}

// The stretch from a to b, whichever comes first on the lap
function span(a: number, b: number): [number, number] {
  return along(a, b, 1) >= 0 ? [wrap(a), wrap(b)] : [wrap(b), wrap(a)];
}

// Values of a whole-lap channel inside a stretch
function within(channels: LapChannels3D, values: number[] | null, from: number, to: number): number[] {
  if (!values) return [];
  const out: number[] = [];
  for (let i = 0; i < channels.pcts.length; i++) {
    if (Number.isFinite(values[i]) && inArea(wrap(channels.pcts[i]), from, to)) out.push(values[i]);
  }
  return out;
}
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);

type Measured = {
  stats: NonNullable<ReturnType<typeof areaStats>>;
  events: LapEvents | null;
  lap: FindingLap;
};

function measure(lap: FindingLap, area: { start: number; end: number }): Measured | null {
  const stats = areaStats(lap.samples, lap.seconds, area.start, area.end);
  if (!stats) return null;
  const trace = areaTrace(lap.samples, lap.seconds, area.start, area.end);
  return { stats, events: trace ? detectLapEvents(trace) : null, lap };
}

const pctOf = (p: number | null | undefined) => (p === null || p === undefined || !Number.isFinite(p) ? null : wrap(p));

// Braking after turn-in (m): from turn-in to the brake coming fully off, 0 when it's off by then
function trailMeters(m: Measured, lapLengthM: number): number | null {
  const e = m.events;
  if (!e || e.turnIn === null || e.brakeRelease === null) return null;
  return Math.max(0, along(e.turnIn, e.brakeRelease, lapLengthM));
}

export function lapFindings(input: {
  areas: { name: string; start: number; end: number }[];
  target: FindingLap;
  compare: FindingLap;
  lapLengthM: number;
  lines?: FindingLine[];
}): LapFinding[] {
  const { areas, lapLengthM } = input;
  if (!(lapLengthM > 0)) return [];
  const byArea: { delta: number; items: Omit<LapFinding, 'id'>[] }[] = [];

  for (const area of areas) {
    const t = measure(input.target, area);
    const c = measure(input.compare, area);
    if (!t || !c) continue;
    const delta = c.stats.seconds - t.stats.seconds;
    const items: Omit<LapFinding, 'id'>[] = [];
    const base = { area: area.name, areaDelta: delta };
    const whole = { start: wrap(area.start), end: wrap(area.end) };

    if (delta >= THRESHOLDS.timeLossS) {
      items.push({
        ...base,
        ...whole,
        kind: 'timeLoss',
        metric: 'delta',
        chart: 'delta',
        highlight: 'segment',
        camera: 'corner',
        at: { target: null, compare: null },
        target: t.stats.seconds,
        compare: c.stats.seconds,
        diff: delta,
        unit: 's',
      });
    }

    // The brakepoints: areaStats', the focus area table's
    const tb = pctOf(t.stats.brakePct);
    const cb = pctOf(c.stats.brakePct);
    if (tb !== null && cb !== null) {
      const d = along(tb, cb, lapLengthM);
      if (Math.abs(d) >= THRESHOLDS.brakePointM) {
        // The braking zone: from the first brakepoint to the later of the two brakes coming off
        const releases = [pctOf(t.events?.brakeRelease), pctOf(c.events?.brakeRelease)].filter((p): p is number => p !== null);
        const first = along(tb, cb, 1) >= 0 ? tb : cb;
        const last = releases.reduce((a, r) => (along(a, r, 1) > 0 ? r : a), along(tb, cb, 1) >= 0 ? cb : tb);
        const [start, end] = span(first, last);
        items.push({
          ...base,
          start,
          end,
          kind: d < 0 ? 'brakeEarly' : 'brakeLate',
          metric: 'brake',
          chart: 'brake',
          highlight: 'brakingZone',
          camera: 'corner',
          at: { target: tb, compare: cb },
          target: 0,
          compare: d,
          diff: d,
          unit: 'm',
        });
      }
    }

    // Trail braking: how far each lap kept braking after turning in
    const tt = trailMeters(t, lapLengthM);
    const ct = trailMeters(c, lapLengthM);
    if (tt !== null && ct !== null && ct - tt >= THRESHOLDS.trailM) {
      const turnIn = pctOf(c.events?.turnIn) as number;
      const release = pctOf(c.events?.brakeRelease) as number;
      const [start, end] = span(turnIn, release);
      items.push({
        ...base,
        start,
        end,
        kind: 'trailBraking',
        metric: 'pedals',
        chart: 'brake',
        highlight: 'brakingZone',
        camera: 'corner',
        at: { target: pctOf(t.events?.brakeRelease), compare: release },
        target: tt,
        compare: ct,
        diff: ct - tt,
        unit: 'm',
      });
    }

    // ABS: the share of the area each lap had it working (laps that record it)
    if (t.lap.channels.abs && c.lap.channels.abs) {
      const ts = mean(within(t.lap.channels, t.lap.channels.abs, area.start, area.end).map((v) => (v > 0.5 ? 1 : 0)));
      const cs = mean(within(c.lap.channels, c.lap.channels.abs, area.start, area.end).map((v) => (v > 0.5 ? 1 : 0)));
      if (Number.isFinite(ts) && Number.isFinite(cs) && cs - ts >= THRESHOLDS.absShare) {
        items.push({
          ...base,
          ...whole,
          kind: 'abs',
          metric: 'abs',
          chart: 'abs',
          highlight: 'brakingZone',
          camera: 'corner',
          at: { target: tb, compare: cb },
          target: ts,
          compare: cs,
          diff: cs - ts,
          unit: 'share',
        });
      }
    }

    // The minimum speed, at each lap's apex
    const minDiff = c.stats.minSpeed - t.stats.minSpeed;
    if (Math.abs(minDiff) >= THRESHOLDS.minSpeedMps) {
      items.push({
        ...base,
        ...whole,
        kind: 'minSpeed',
        metric: 'speed',
        chart: 'speed',
        highlight: 'cornerPhase',
        camera: 'corner',
        at: { target: pctOf(t.events?.apex?.pct), compare: pctOf(c.events?.apex?.pct) },
        target: t.stats.minSpeed,
        compare: c.stats.minSpeed,
        diff: minDiff,
        unit: 'mps',
      });
    }

    // Understeer and oversteer: the estimated balance (understeer positive) from turn-in to the apex, each lap's own
    const phase = (m: Measured): [number, number] | null => {
      const from = pctOf(m.events?.turnIn ?? m.events?.mainBrakeStart);
      const to = pctOf(m.events?.apex?.end);
      return from === null || to === null ? null : span(from, to);
    };
    const tp = phase(t);
    const cp = phase(c);
    if (t.lap.channels.balance && c.lap.channels.balance && tp && cp) {
      const tbal = mean(within(t.lap.channels, t.lap.channels.balance, tp[0], tp[1]));
      const cbal = mean(within(c.lap.channels, c.lap.channels.balance, cp[0], cp[1]));
      const d = cbal - tbal;
      if (Number.isFinite(d) && Math.abs(d) >= THRESHOLDS.balanceDeg) {
        items.push({
          ...base,
          start: cp[0],
          end: cp[1],
          kind: d > 0 ? 'understeer' : 'oversteer',
          metric: 'balance',
          chart: 'balance',
          highlight: 'cornerPhase',
          camera: 'corner',
          at: { target: pctOf(t.events?.turnIn), compare: pctOf(c.events?.turnIn) },
          target: tbal,
          compare: cbal,
          diff: d,
          unit: 'deg',
          estimated: true,
        });
      }
    }

    // Steering: the largest steering wheel angle in the area
    if (t.lap.channels.steering && c.lap.channels.steering) {
      const peak = (m: Measured) => {
        const ch = m.lap.channels;
        let best = NaN;
        let at: number | null = null;
        for (let i = 0; i < ch.pcts.length; i++) {
          const v = Math.abs(ch.steering![i]);
          if (Number.isFinite(v) && inArea(wrap(ch.pcts[i]), area.start, area.end) && !(v <= best)) {
            best = v;
            at = wrap(ch.pcts[i]);
          }
        }
        return { best, at };
      };
      const ts = peak(t);
      const cs = peak(c);
      const d = cs.best - ts.best;
      if (Number.isFinite(d) && d >= THRESHOLDS.steeringDeg && d >= ts.best * THRESHOLDS.steeringShare) {
        items.push({
          ...base,
          ...whole,
          kind: 'steering',
          metric: 'steering',
          chart: 'steering',
          highlight: 'cornerPhase',
          camera: 'corner',
          at: { target: ts.at, compare: cs.at },
          target: ts.best,
          compare: cs.best,
          diff: d,
          unit: 'deg',
        });
      }
    }

    // The throttle pickup: areaStats', the table's
    const tq = pctOf(t.stats.throttlePct);
    const cq = pctOf(c.stats.throttlePct);
    if (tq !== null && cq !== null) {
      const d = along(tq, cq, lapLengthM);
      if (Math.abs(d) >= THRESHOLDS.throttlePointM) {
        const apex = pctOf(c.events?.apex?.pct) ?? pctOf(t.events?.apex?.pct) ?? (along(tq, cq, 1) >= 0 ? tq : cq);
        const later = along(tq, cq, 1) >= 0 ? cq : tq;
        const [start, end] = span(apex, later);
        items.push({
          ...base,
          start,
          end,
          kind: d > 0 ? 'throttleLate' : 'throttleEarly',
          metric: 'throttle',
          chart: 'throttle',
          highlight: 'throttleZone',
          camera: 'corner',
          at: { target: tq, compare: cq },
          target: 0,
          compare: d,
          diff: d,
          unit: 'm',
        });
      }
    }

    // The driving line, where the Compare lap was slower: Lap Compare's own measurement (lapDrivingLine.ts)
    const line = input.lines?.find((l) => l.area === area.name);
    if (line && line.secondsDiff > 0 && Math.abs(line.maxOffsetM) >= THRESHOLDS.lineM) {
      const length = along(area.start, area.end, 1) > 0 ? along(area.start, area.end, 1) : 1 + along(area.start, area.end, 1);
      const at = wrap(area.start + (length * line.maxOffsetAtPct) / 100);
      items.push({
        ...base,
        ...whole,
        kind: 'line',
        metric: 'delta',
        chart: 'delta',
        highlight: 'line',
        camera: 'comparison',
        at: { target: at, compare: at },
        target: 0,
        compare: line.maxOffsetM,
        diff: line.maxOffsetM,
        unit: 'm',
      });
    }

    if (items.length) byArea.push({ delta, items });
  }

  // The areas the Compare lap lost the most time in first, then each area's findings in FINDING_KINDS' order
  byArea.sort((a, b) => b.delta - a.delta);
  return byArea
    .flatMap((a) => a.items.sort((x, y) => FINDING_KINDS.indexOf(x.kind) - FINDING_KINDS.indexOf(y.kind)))
    .slice(0, MAX_FINDINGS)
    .map((f, i) => ({ id: `F${i + 1}`, ...f }));
}

// Whether a text names a focus area as a whole word: "T1" isn't in "T12" or "T1-2"
export function namesArea(text: string, area: string): boolean {
  const escaped = area.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}-])${escaped}($|[^\\p{L}\\p{N}-])`, 'iu').test(text);
}

export function findingReference(f: LapFinding, ctx: { trackKey: string; targetLapId: string; compareLapId: string; lapLengthM: number }): FindingReference {
  return {
    trackId: ctx.trackKey,
    layoutId: ctx.trackKey,
    focusAreaId: f.area,
    cornerId: f.area,
    lapIds: { target: ctx.targetLapId, compare: ctx.compareLapId },
    startDistance: Math.round(f.start * ctx.lapLengthM),
    endDistance: Math.round(f.end * ctx.lapLengthM),
    telemetryMetric: f.metric,
    highlightType: f.highlight,
    recommendedCameraMode: f.camera,
  };
}

// One line per finding for the AI, in English like the rest of its facts and in the driver's units. Places are only
// ever relative to the other lap, never where on the track (the AI's track position rule)
export function findingFacts(findings: LapFinding[], units: Units): { id: string; area: string; text: string }[] {
  const dist = (m: number) => `${Math.round(distanceFromMeters(Math.abs(m), units))} ${DISTANCE_UNIT[units]}`;
  const speed = (v: number) => `${Math.round(speedFromMetersPerSecond(Math.abs(v), units) * 10) / 10} ${SPEED_UNIT[units]}`;
  const deg = (v: number) => `${Math.round(Math.abs(v) * 10) / 10} degrees`;
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return findings.map((f) => {
    const s = (v: number) => `${v >= 0 ? '+' : '-'}${Math.abs(v).toFixed(3)} s`;
    let what: string;
    switch (f.kind) {
      case 'timeLoss':
        what = `the Compare lap lost ${Math.abs(f.diff).toFixed(3)} s through the area`;
        break;
      case 'brakeEarly':
      case 'brakeLate':
        what = `the Compare lap first braked ${dist(f.diff)} ${f.diff < 0 ? 'earlier' : 'later'} than the Target lap`;
        break;
      case 'trailBraking':
        what = `the Compare lap kept braking ${dist(f.compare)} after turning in, ${dist(f.diff)} further than the Target lap (${dist(f.target)})`;
        break;
      case 'abs':
        what = `ABS was working for ${pct(f.compare)} of the area on the Compare lap against ${pct(f.target)} on the Target lap`;
        break;
      case 'minSpeed':
        what = `the Compare lap's minimum speed was ${speed(f.diff)} ${f.diff < 0 ? 'lower' : 'higher'} than the Target lap's`;
        break;
      case 'understeer':
      case 'oversteer':
        what =
          `the Compare lap's estimated car balance from turn-in to the apex showed ${deg(f.diff)} more ${f.kind} than the ` +
          "Target lap's (estimated from the laps, for a typical GT3)";
        break;
      case 'steering':
        what = `the Compare lap used up to ${deg(f.compare)} of steering wheel angle, ${deg(f.diff)} more than the Target lap`;
        break;
      case 'throttleEarly':
      case 'throttleLate':
        what = `the Compare lap picked up the throttle ${dist(f.diff)} ${f.diff > 0 ? 'later' : 'earlier'} than the Target lap`;
        break;
      case 'line':
        what = `the Compare lap's line was up to ${dist(f.diff)} from the Target lap's line`;
        break;
    }
    return { id: f.id, area: f.area, text: `${f.id} (${f.area}, Compare ${s(f.areaDelta)} in the area): ${what}.` };
  });
}
