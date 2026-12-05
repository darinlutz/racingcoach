'use client';

import { useMemo } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { BASE_LAP_COLOR, COMPARE_LAP_COLOR } from '@/lib/lapCharts';
import type { LapSamples } from '@/lib/lapData';
import { DISTANCE_UNIT, SPEED_UNIT, distanceFromMeters, speedFromMetersPerSecond } from '@/lib/units';
import {
  GRADIENT,
  WALL_MODES,
  gearColor,
  inArea,
  lateralOffset,
  modeAvailability,
  modeValues,
  pointAtPct,
  referencePoints,
  sharedScale,
  timeAt,
  wallShape,
  type LapChannels3D,
  type WallMode,
  type WallScale,
} from '@/lib/track3d/telemetryWalls';
import type { ViewerHit, ViewerLine, ViewerMarker, ViewerWall } from './Track3DViewer';
import type { WallSettings } from './TelemetryWallControls';

// What 3D Track Analysis draws from the laps' telemetry (src/lib/track3d/telemetryWalls.ts does the measuring): the
// walls for the picked mode, the corner labels, reference points and hover/pick markers, the legend and the tooltip's
// rows. Every value shown is the lap's own sample at that drawn point.

type LapIn = { channels: LapChannels3D; samples: LapSamples; seconds: number; deltas?: number[] };
type LapId = 'target' | 'compare';
const LAP_COLORS: Record<LapId, string> = { target: BASE_LAP_COLOR, compare: COMPARE_LAP_COLOR };

export type TooltipRow = { label: string; value: string; color?: string };
export type HoverInfo = { lap: LapId; title: string; rows: TooltipRow[]; note: string | null };

export function useTelemetryWalls({
  lines,
  laps,
  settings,
  lapLengthM,
  areas,
  hover,
  picked,
  evidence = null,
}: {
  lines: ViewerLine[];
  laps: Record<LapId, LapIn & { driver?: string; lapTime?: string }>;
  settings: WallSettings;
  lapLengthM: number;
  areas: { name: string; start: number; end: number }[];
  hover: ViewerHit | null;
  picked: number | null;
  // Phase 6: a finding's places, each on its own lap's line, labelled with the finding (FindingsList)
  evidence?: { target: number | null; compare: number | null; label: string } | null;
}) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.track3d;
  const units = useUnits();
  const { mode, showWalls, wallHeight, wallOpacity, intensity, smoothing, showCorners, showReferences } = settings;

  const shownIds = lines.map((l) => l.id as LapId);
  const shownKey = shownIds.join(',');
  const lineOf = (id: LapId) => lines.find((l) => l.id === id) ?? null;

  // Which modes the shown laps can be drawn in
  const modes = useMemo(() => {
    const visible = {
      target: shownKey.includes('target') ? laps.target.channels : null,
      compare: shownKey.includes('compare') ? laps.compare.channels : null,
    };
    // Time delta compares the laps, so it needs both even with one hidden
    const both = { target: laps.target.channels, compare: laps.compare.channels };
    return WALL_MODES.map((m) => ({ mode: m, unavailable: modeAvailability(m, m === 'delta' ? both : visible) }));
  }, [laps.target.channels, laps.compare.channels, shownKey]);
  const unavailable = modes.find((m) => m.mode === mode)?.unavailable ?? null;

  // Each shown lap's values for the mode, the shared scale and the walls
  const built = useMemo(() => {
    if (!showWalls || unavailable) return { walls: [] as ViewerWall[], scale: null as WallScale | null, missing: [] as LapId[], gears: [] as number[] };
    const sampleRate = (lap: LapIn) => (lap.seconds > 0 ? lap.channels.pcts.length / lap.seconds : 60);
    const values = lines.map((l) => {
      const lap = laps[l.id as LapId];
      return modeValues(mode, { channels: lap.channels, deltas: l.id === 'compare' ? lap.deltas : null }, smoothing * sampleRate(lap), lapLengthM);
    });
    const scale = sharedScale(mode, values);
    const walls: ViewerWall[] = [];
    const missing: LapId[] = [];
    lines.forEach((l, i) => {
      const v = values[i];
      if (!v || !scale) {
        if (mode !== 'delta') missing.push(l.id as LapId);
        return;
      }
      const shape = wallShape(mode, l.line.points, v, scale, intensity);
      const make = (id: string, sh: { heights: number[]; colors: string[] }): ViewerWall => ({
        id,
        lineId: l.id,
        points: l.line.points,
        heights: sh.heights.map((h) => h * wallHeight),
        colors: sh.colors,
        opacity: wallOpacity,
      });
      if (shape.second) walls.push(make(`${l.id}:throttle`, shape.second));
      walls.push(make(`${l.id}:main`, shape.main));
    });
    const gears =
      mode === 'gear'
        ? [...new Set(values.flatMap((v) => (v ? v.values.filter((g) => Number.isFinite(g) && g >= 1) : [])))].sort((a, b) => a - b)
        : [];
    return { walls, scale, missing, gears };
  }, [showWalls, unavailable, lines, laps, mode, smoothing, lapLengthM, intensity, wallHeight, wallOpacity]);

  // Each lap's reference points (Lap Compare's own lap events), measured once per lap
  const targetSamples = laps.target.samples;
  const compareSamples = laps.compare.samples;
  const targetSeconds = laps.target.seconds;
  const compareSeconds = laps.compare.seconds;
  const references = useMemo(
    () => ({
      target: referencePoints(targetSamples, targetSeconds, areas),
      compare: referencePoints(compareSamples, compareSeconds, areas),
    }),
    [targetSamples, compareSamples, targetSeconds, compareSeconds, areas]
  );

  const areaOf = (pct: number) => areas.find((a) => inArea(pct, a.start, a.end))?.name ?? null;

  const markers = useMemo(() => {
    const out: ViewerMarker[] = [];
    const first = lines[0];
    if (showCorners && first) {
      for (const a of areas) {
        const mid = a.end >= a.start ? (a.start + a.end) / 2 : ((a.start + a.end + 1) / 2) % 1;
        const p = pointAtPct(first.line, mid);
        if (p) out.push({ id: `corner:${a.name}`, lat: p.lat, lon: p.lon, alt: p.alt, color: '#e5e7eb', size: 6, label: a.name });
      }
      // The start/finish line, where the lap positions start
      const line = pointAtPct(first.line, 0);
      if (line) out.push({ id: 'startFinish', lat: line.lat, lon: line.lon, alt: line.alt, color: '#ffffff', size: 8, label: t.analysis.corners.startFinish });
    }
    if (showReferences) {
      for (const l of lines) {
        const id = l.id as LapId;
        for (const r of references[id]) {
          const p = pointAtPct(l.line, r.pct);
          if (p) out.push({ id: `ref:${id}:${r.area}:${r.kind}`, lat: p.lat, lon: p.lon, alt: p.alt, color: LAP_COLORS[id], size: 7, label: t.walls.references[r.kind] });
        }
      }
    }
    for (const [kind, pct, color, size] of [
      ['pick', picked, '#facc15', 11],
      ['hover', hover?.point.pct ?? null, '#ffffff', 9],
    ] as const) {
      if (pct === null) continue;
      for (const l of lines) {
        const p = pointAtPct(l.line, pct);
        if (p) out.push({ id: `${kind}:${l.id}`, lat: p.lat, lon: p.lon, alt: p.alt, color: kind === 'hover' ? LAP_COLORS[l.id as LapId] : color, size });
      }
    }
    if (evidence) {
      for (const l of lines) {
        const pct = evidence[l.id as LapId];
        const p = pct === null ? null : pointAtPct(l.line, pct);
        if (p) out.push({ id: `evidence:${l.id}`, lat: p.lat, lon: p.lon, alt: p.alt, color: LAP_COLORS[l.id as LapId], size: 13, label: `${t.legend[l.id as LapId]}: ${evidence.label}` });
      }
    }
    return out;
  }, [lines, areas, showCorners, showReferences, references, picked, hover, evidence, t]);

  const number = (v: number, digits: number) => v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const placeLabel = (pct: number) => {
    const p = ((pct % 1) + 1) % 1;
    return lapLengthM > 0 ? `${number(distanceFromMeters(p * lapLengthM, units), 0)} ${DISTANCE_UNIT[units]}` : `${number(p * 100, 1)}%`;
  };

  // The legend for the mode, with its shared scale in the user's units
  const legend = useMemo(() => {
    if (!showWalls || unavailable || !built.scale) return null;
    const sc = built.scale;
    const text = t.walls.legend[mode];
    const lines: string[] = [];
    const scaled: Partial<Record<WallMode, Record<string, string>>> = {
      speed: { min: number(speedFromMetersPerSecond(sc.min, units), 0), max: number(speedFromMetersPerSecond(sc.max, units), 0), unit: SPEED_UNIT[units] },
      rpm: { min: number(sc.min, 0), max: number(sc.max, 0) },
      delta: { max: number(sc.max, 2) },
      steering: { max: number(sc.max, 0) },
      frontSlip: { max: number(sc.max, 1) },
      rearSlip: { max: number(sc.max, 1) },
      balance: { max: number(sc.max, 1) },
      longG: { max: number(sc.max, 2) },
      latG: { max: number(sc.max, 2) },
      elevation: { min: number(0, 0), max: number(distanceFromMeters(sc.max - sc.min, units), 1), unit: DISTANCE_UNIT[units] },
    };
    if (text) lines.push(fmt(text, scaled[mode] ?? {}));
    if (built.walls.length > 0 && new Set(built.walls.map((w) => w.lineId)).size > 1) lines.push(t.walls.scaleNote);
    if (showReferences) lines.push(t.walls.references.legend);
    const gradient = mode === 'speed' || mode === 'rpm' || mode === 'frontSlip' || mode === 'rearSlip' ? GRADIENT : null;
    const chips = mode === 'gear' ? built.gears.map((g) => ({ label: fmt(t.walls.gear, { n: String(g) }), color: gearColor(g) })) : null;
    return { lines, gradient, chips };
    // number/placeLabel follow locale and units
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWalls, unavailable, built, mode, t, units, locale, showReferences, fmt]);

  const notices = built.missing.map((lap) => fmt(t.walls.missingOnLap, { lap: lap === 'target' ? t.legend.target : t.legend.compare }));
  const unavailableReason = showWalls && unavailable ? t.walls.unavailable[unavailable] : null;

  // The tooltip for a hovered point: the lap's own sample there
  const info = (hit: ViewerHit): HoverInfo => {
    const id = hit.lineId as LapId;
    const lap = laps[id];
    const ch = lap.channels;
    const i = hit.point.index;
    const tt = t.walls.tooltip;
    const dash = '—';
    const val = (arr: number[] | null | undefined, f: (v: number) => string) => (arr && Number.isFinite(arr[i]) ? f(arr[i]) : dash);
    const rows: TooltipRow[] = [];
    if (lap.driver) rows.push({ label: tt.driver, value: lap.driver });
    if (lap.lapTime) rows.push({ label: tt.lapTime, value: lap.lapTime });
    rows.push({ label: tt.distance, value: placeLabel(hit.point.pct) });
    rows.push({ label: tt.elapsed, value: `${number(ch.times[i] ?? NaN, 3)} s` });
    rows.push({ label: tt.speed, value: val(ch.speed, (v) => `${number(speedFromMetersPerSecond(v, units), 0)} ${SPEED_UNIT[units]}`) });
    rows.push({ label: tt.throttle, value: val(ch.throttle, (v) => `${number(v * 100, 0)}%`) });
    rows.push({ label: tt.brake, value: val(ch.brake, (v) => `${number(v * 100, 0)}%`) });
    rows.push({ label: tt.steering, value: val(ch.steering, (v) => `${number(v, 0)}°`) });
    rows.push({ label: tt.gear, value: val(ch.gear, (v) => String(Math.round(v))) });
    rows.push({ label: tt.rpm, value: val(ch.rpm, (v) => number(v, 0)) });
    const d = timeAt(laps.compare.channels, hit.point.pct) - timeAt(laps.target.channels, hit.point.pct);
    if (Number.isFinite(d)) {
      rows.push({ label: tt.delta, value: `${d > 0 ? '+' : d < 0 ? '−' : ''}${number(Math.abs(d), 3)} s`, color: d < 0 ? '#6ee7b7' : d > 0 ? '#fca5a5' : undefined });
    }
    rows.push({ label: tt.elevation, value: val(ch.altitude, (v) => `${number(distanceFromMeters(v, units), 1)} ${DISTANCE_UNIT[units]}`) });
    rows.push({ label: tt.gradient, value: val(ch.gradient, (v) => `${number(v, 1)}%`) });
    const area = areaOf(hit.point.pct);
    if (area) rows.push({ label: tt.corner, value: area });
    // Line separation, only between two precise lines (approximate ones share the centerline)
    const target = lineOf('target');
    const compare = lineOf('compare');
    if (target && compare && !target.line.approximate && !compare.line.approximate) {
      const point = id === 'compare' ? hit.point : pointAtPct(compare.line, hit.point.pct);
      const off = point ? lateralOffset(target.line, point) : null;
      if (off !== null) {
        rows.push({
          label: tt.separation,
          value: fmt(tt.separationValue, { d: number(distanceFromMeters(Math.abs(off), units), 1), unit: DISTANCE_UNIT[units], side: off >= 0 ? tt.left : tt.right }),
        });
      }
    }
    const line = lineOf(id);
    return { lap: id, title: id === 'target' ? t.legend.target : t.legend.compare, rows, note: line?.line.approximate ? tt.approximate : null };
  };

  return { modes, unavailableReason, walls: built.walls, markers, legend, notices, info, areaOf, placeLabel };
}
