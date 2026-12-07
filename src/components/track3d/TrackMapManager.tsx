'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Hand, MapPin, Move, RotateCw, Search, Trash2 } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { useNoSwipeBack } from '@/components/useNoSwipeBack';
import { BASE_LAP_COLOR } from '@/lib/lapCharts';
import { lapSamplesFromText } from '@/lib/lapData';
import {
  centroid,
  enuFrame,
  fitTransform,
  identityTransform,
  MAX_POINTS_STORED,
  MIN_SPAN_SHARE,
  MIN_SPREAD_RATIO,
  nearestOnPolyline,
  normalizeDeg,
  pointAlong,
  pointSpread,
  residuals,
  rotatedBy,
  SCALE_RANGE,
  transformer,
  VERIFY_MAX_ERROR_M,
  VERIFY_MAX_RMS_M,
  type CalibrationPoint,
  type LatLon,
  type MapTransform,
  type TrackMapStatus,
  type VerifyProblem,
} from '@/lib/track3d/calibration';
import { calibratedLine, lapLine3D, outlineLine, type LapLine3D } from '@/lib/track3d/geometry';
import type { Track3dServices } from '@/lib/track3d/mapServices';
import type { DefaultCamera, TrackMapConfig, TrackMapDetail, TrackMapListItem } from '@/lib/track3d/trackMapStore';
import { DEFAULT_TRACK_CATEGORY, trackCategoriesOf } from '@/lib/trackCategories';
import { webglAvailable } from './cesiumLoader';
import type { MapMode } from './providers';
import Track3DViewer, { type CameraCommand, type GroundPick, type ViewerHandle, type ViewerLine, type ViewerMarker, type ViewerSegment } from './Track3DViewer';

// The Admin page's Track Map Manager (docs/track-3d-analysis.md): each Track Data track's calibration onto the satellite
// imagery, per simulator. The track's outline (yellow, its iRacing positions) is moved onto the imagery by dragging it,
// typing the offsets, or best-fit from control points (a place on the outline and where the imagery shows it); the
// residual of each point is drawn and measured. Saving, verifying and enabling happen on the server, which works out
// every error figure itself (trackMapStore.ts). A recorded lap can be drawn over it to check. Display only: no lap is
// ever changed.

const OUTLINE_COLOR = '#facc15';
const SOURCE_COLOR = '#22d3ee';
const TARGET_COLOR = '#ffffff';
// A control point's source must be picked this close to the drawn outline (m)
const SNAP_M = 60;
const NUDGES = [0.1, 0.5, 2] as const;

type Tool = 'navigate' | 'move' | 'rotate' | 'points';
type Draft = {
  transform: MapTransform;
  allowScale: boolean;
  points: CalibrationPoint[];
  camera: DefaultCamera | null;
  imagery: 'esri' | 'none';
  terrain: 'cesiumWorldTerrain' | 'none';
};
type Message = { kind: 'ok' | 'error'; text: string } | null;

const STATUS_CLASS: Record<TrackMapStatus, string> = {
  notConfigured: 'border-border text-muted-foreground',
  calibrationRequired: 'border-amber-400/50 text-amber-300',
  calibrated: 'border-sky-400/50 text-sky-300',
  verified: 'border-emerald-400/50 text-emerald-300',
  enabled: 'border-emerald-400 bg-emerald-500/15 text-emerald-200',
  disabled: 'border-red-400/50 text-red-300',
};

const residualColor = (m: number) => (m <= 1 ? '#34d399' : m <= VERIFY_MAX_RMS_M ? '#fbbf24' : '#f87171');

function draftFrom(config: TrackMapConfig | null, outline: LatLon[]): Draft {
  if (config) {
    return { transform: config.transform, allowScale: config.allowScale, points: config.points, camera: config.camera, imagery: config.imagery, terrain: config.terrain };
  }
  const origin = centroid(outline) ?? { lat: 0, lon: 0 };
  return { transform: identityTransform(origin), allowScale: false, points: [], camera: null, imagery: 'esri', terrain: 'cesiumWorldTerrain' };
}

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10));

export default function TrackMapManager({ services }: { services: Track3dServices }) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.track3d.manager;
  const statusText = dictionary.track3d.status;
  const [tracks, setTracks] = useState<TrackMapListItem[] | null>(null);
  const [simulators, setSimulators] = useState<string[]>(['iracing']);
  const [simulator, setSimulator] = useState('iracing');
  const [search, setSearch] = useState('');
  // The Track Types listed ("Tracks".track_category; a track without one counts as Road Course), any number at once
  const [types, setTypes] = useState<string[]>([DEFAULT_TRACK_CATEGORY]);
  const [trackId, setTrackId] = useState<number | null>(null);
  const [detail, setDetail] = useState<TrackMapDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<string>('');
  const [tool, setTool] = useState<Tool>('navigate');
  const [pendingSource, setPendingSource] = useState<LatLon | null>(null);
  const [nudge, setNudge] = useState<(typeof NUDGES)[number]>(0.5);
  const [mode, setMode] = useState<MapMode>('satellite2d');
  const [camera, setCamera] = useState<CameraCommand | null>(null);
  const [preview, setPreview] = useState<LapLine3D | null>(null);
  const [previewLap, setPreviewLap] = useState<number | ''>('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const viewerHandle = useRef<ViewerHandle | null>(null);
  const dragStart = useRef<{ at: [number, number]; transform: MapTransform } | null>(null);
  // A trackpad scroll down this long page that drifts sideways would otherwise swipe back to the Admin page
  useNoSwipeBack();

  const loadList = useCallback(async () => {
    const res = await fetch('/api/admin/track-maps');
    if (!res.ok) {
      setMessage({ kind: 'error', text: t.errors.failed });
      return;
    }
    const data: { tracks: TrackMapListItem[]; simulators: string[] } = await res.json();
    setTracks(data.tracks);
    setSimulators(data.simulators);
  }, [t.errors.failed]);

  useEffect(() => {
    // The list loads once; refreshed after each save
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadList();
  }, [loadList]);

  const applyDetail = useCallback((d: TrackMapDetail) => {
    setDetail(d);
    const next = draftFrom(d.config, d.track.outline);
    setDraft(next);
    setSaved(JSON.stringify(next));
    setPendingSource(null);
  }, []);

  useEffect(() => {
    if (trackId === null) return;
    let active = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDetail(null);
    setPreview(null);
    setPreviewLap('');
    setMessage(null);
    void fetch(`/api/admin/track-maps/${trackId}?simulator=${encodeURIComponent(simulator)}`).then(async (res) => {
      if (!active) return;
      if (!res.ok) {
        setMessage({ kind: 'error', text: t.errors.failed });
        return;
      }
      applyDetail(await res.json());
    });
    return () => {
      active = false;
    };
  }, [trackId, simulator, applyDetail, t.errors.failed]);

  const outline = useMemo(() => detail?.track.outline ?? [], [detail]);
  const transform = draft?.transform ?? null;
  const tr = useMemo(() => (transform ? transformer(transform) : null), [transform]);
  const drawnOutline = useMemo(() => (tr ? outline.map(([lat, lon]) => tr.apply(lat, lon)) : outline), [tr, outline]);
  const frame = useMemo(() => (transform ? enuFrame(transform.originLat, transform.originLon) : null), [transform]);
  const fit = useMemo(() => (draft ? residuals(draft.points, draft.transform) : null), [draft]);
  const dirty = draft !== null && JSON.stringify(draft) !== saved;

  const lines = useMemo(() => {
    const next: ViewerLine[] = [];
    const o = outlineLine(drawnOutline);
    if (o) next.push({ id: 'outline', color: OUTLINE_COLOR, line: o, width: 3 });
    if (preview && transform) next.push({ id: 'preview', color: BASE_LAP_COLOR, line: calibratedLine(preview, transform) });
    return next;
  }, [drawnOutline, preview, transform]);

  const markers = useMemo(() => {
    const list: ViewerMarker[] = [];
    if (!draft || !tr) return list;
    draft.points.forEach((p, i) => {
      const [lat, lon] = tr.apply(p.source[0], p.source[1]);
      list.push({ id: `s${p.id}`, lat, lon, color: SOURCE_COLOR, label: String(i + 1), size: 9 });
      list.push({ id: `t${p.id}`, lat: p.target[0], lon: p.target[1], color: TARGET_COLOR, size: 7 });
    });
    if (pendingSource) {
      const [lat, lon] = tr.apply(pendingSource[0], pendingSource[1]);
      list.push({ id: 'pending', lat, lon, color: SOURCE_COLOR, label: String(draft.points.length + 1), size: 12 });
    }
    return list;
  }, [draft, tr, pendingSource]);

  const segments = useMemo(() => {
    const list: ViewerSegment[] = [];
    if (!draft || !tr || !fit) return list;
    draft.points.forEach((p, i) => {
      list.push({ id: p.id, from: tr.apply(p.source[0], p.source[1]), to: p.target, color: residualColor(fit.perPoint[i]) });
    });
    return list;
  }, [draft, tr, fit]);

  const update = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const updateTransform = (patch: Partial<MapTransform>) => setDraft((d) => (d ? { ...d, transform: { ...d.transform, ...patch } } : d));

  const onPick = (at: GroundPick) => {
    if (tool !== 'points' || !draft || !transform) return;
    if (!pendingSource) {
      const near = nearestOnPolyline(drawnOutline, [at.lat, at.lon], { lat: transform.originLat, lon: transform.originLon });
      if (!near || near.distance > SNAP_M) {
        setMessage({ kind: 'error', text: t.points.clickOutline });
        return;
      }
      setMessage(null);
      setPendingSource(pointAlong(outline, near.segment, near.fraction));
      return;
    }
    if (draft.points.length >= MAX_POINTS_STORED) return;
    update({ points: [...draft.points, { id: newId(), source: pendingSource, target: [at.lat, at.lon] }] });
    setPendingSource(null);
  };

  const onDrag = (phase: 'start' | 'move' | 'end', at: GroundPick) => {
    if (!frame || !transform) return;
    const [e, n] = frame.toEnu(at.lat, at.lon, 0);
    if (phase === 'start') {
      dragStart.current = { at: [e, n], transform };
      return;
    }
    const start = dragStart.current;
    if (!start) return;
    if (tool === 'move') {
      updateTransform({ eastM: start.transform.eastM + (e - start.at[0]), northM: start.transform.northM + (n - start.at[1]) });
    } else if (tool === 'rotate') {
      // About where the origin now is; clockwise positive
      const pe = start.transform.eastM, pn = start.transform.northM;
      const a0 = Math.atan2(start.at[1] - pn, start.at[0] - pe);
      const a1 = Math.atan2(n - pn, e - pe);
      setDraft((d) => (d ? { ...d, transform: rotatedBy(start.transform, (-(a1 - a0) * 180) / Math.PI) } : d));
    }
    if (phase === 'end') dragStart.current = null;
  };

  const fitPoints = () => {
    if (!draft) return;
    const next = fitTransform(draft.points, draft.transform, draft.allowScale);
    if (!next) {
      setMessage({ kind: 'error', text: t.points.needTwo });
      return;
    }
    if (next.scale < SCALE_RANGE[0] || next.scale > SCALE_RANGE[1]) {
      setMessage({ kind: 'error', text: t.errors.outOfBounds });
      return;
    }
    update({ transform: next });
    setMessage(null);
  };

  // The problems' text, with the saved calibration's measured figures beside what Verify needs (the same pure
  // functions the server checks with), so an Admin can see how far off each one is
  const problemText = (problems: VerifyProblem[]) =>
    problems
      .map((p) => {
        const saved = detail?.config;
        if (p === 'pointsNotSpread' && saved) {
          const m = pointSpread(saved.points, outline, { lat: saved.transform.originLat, lon: saved.transform.originLon });
          if (m)
            return `${t.problems[p]} ${fmt(t.problemMeasures.spread, {
              span: number(m.spanShare * 100, 0),
              spanMin: number(MIN_SPAN_SHARE * 100, 0),
              ratio: number(m.spreadRatio * 100, 1),
              ratioMin: number(MIN_SPREAD_RATIO * 100, 0),
            })}`;
        }
        if (p === 'errorTooLarge' && saved) {
          const r = residuals(saved.points, saved.transform);
          if (r.rms !== null && r.max !== null)
            return `${t.problems[p]} ${fmt(t.problemMeasures.error, {
              rms: number(r.rms, 2),
              rmsMax: number(VERIFY_MAX_RMS_M, 1),
              max: number(r.max, 2),
              maxMax: number(VERIFY_MAX_ERROR_M, 1),
            })}`;
        }
        return t.problems[p];
      })
      .join(' ');

  const send = async (body: Record<string, unknown>, done: string) => {
    if (!detail || trackId === null) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/track-maps/${trackId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ simulator, expectedRevision: detail.config?.revision ?? null, ...body }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = (data as { code?: keyof typeof t.errors }).code;
        const problems = (data as { problems?: VerifyProblem[] }).problems ?? [];
        setMessage({ kind: 'error', text: code === 'notVerifiable' ? problemText(problems) : (code && t.errors[code]) || t.errors.failed });
        return;
      }
      applyDetail(data as TrackMapDetail);
      setMessage({ kind: 'ok', text: done });
      void loadList();
    } finally {
      setBusy(false);
    }
  };

  const loadPreview = async (id: number) => {
    setPreviewLap(id);
    setPreview(null);
    const lap = detail?.laps.find((l) => l.id === id);
    const res = await fetch(`/api/collector/laps/${id}`);
    if (!res.ok || !lap) {
      setMessage({ kind: 'error', text: t.errors.lap });
      return;
    }
    const line = lapLine3D(lapSamplesFromText(await res.text()), lap.lapTimeSeconds);
    if (!line) setMessage({ kind: 'error', text: t.errors.lapNoPositions });
    setPreview(line);
  };

  const typeOf = (tk: TrackMapListItem) => tk.category ?? DEFAULT_TRACK_CATEGORY;
  const trackTypes = trackCategoriesOf((tracks ?? []).map((tk) => ({ category: typeOf(tk) })));
  const typeLabel = (value: string) => dictionary.tracks.categories[value] ?? value;
  const toggleType = (value: string) => setTypes((ts) => (ts.includes(value) ? ts.filter((x) => x !== value) : [...ts, value]));
  const shown = (tracks ?? []).filter((tk) => {
    const q = search.trim().toLowerCase();
    return types.includes(typeOf(tk)) && (!q || tk.name.toLowerCase().includes(q) || tk.trackKey.toLowerCase().includes(q));
  });
  const number = (x: number, digits = 2) => x.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(locale) : '—');
  const simulatorName = (id: string) => t.simulators[id as keyof typeof t.simulators] ?? id;
  const status = detail ? (dirty ? null : detail.status) : null;
  const config = detail?.config ?? null;
  // Checked once a track is open (after mount, so never on the server)
  const detailTrack = detail?.track.id;
  const webgl = useMemo(() => (detailTrack === undefined ? true : webglAvailable()), [detailTrack]);

  const button = (active = false) =>
    `inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
      active ? 'bg-primary text-white' : 'border border-border bg-card text-muted-foreground hover:text-foreground'
    }`;
  const input = 'w-24 rounded-md border border-border bg-card px-2 py-1 text-right text-xs text-foreground tele-num focus:border-primary focus:outline-none';
  const panel = 'rounded-lg border border-border bg-secondary p-4';

  const toolHint: Record<Tool, string> = {
    navigate: t.tools.navigateHint,
    move: t.tools.moveHint,
    rotate: t.tools.rotateHint,
    points: pendingSource ? t.tools.pointsTargetHint : t.tools.pointsSourceHint,
  };

  const transformRow = (key: 'eastM' | 'northM' | 'rotationDeg' | 'altitudeM', label: string, unit: string, step: number) =>
    draft && (
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="flex items-center gap-1">
          <button type="button" className={button()} onClick={() => updateTransform({ [key]: key === 'rotationDeg' ? normalizeDeg(draft.transform[key] - step) : draft.transform[key] - step })} aria-label={`${label} −`}>
            −
          </button>
          <input
            type="number"
            className={input}
            step={step}
            value={Number(draft.transform[key].toFixed(3))}
            onChange={(e) => Number.isFinite(e.target.valueAsNumber) && updateTransform({ [key]: e.target.valueAsNumber })}
            aria-label={label}
          />
          <button type="button" className={button()} onClick={() => updateTransform({ [key]: key === 'rotationDeg' ? normalizeDeg(draft.transform[key] + step) : draft.transform[key] + step })} aria-label={`${label} +`}>
            +
          </button>
          <span className="w-4 text-xs text-muted-foreground">{unit}</span>
        </span>
      </div>
    );

  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-[18rem_1fr]">
      {/* Tracks */}
      <aside className="space-y-3">
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t.simulator}>
          {simulators.map((s) => (
            <button key={s} type="button" role="radio" aria-checked={simulator === s} onClick={() => setSimulator(s)} className={button(simulator === s)}>
              {simulatorName(s)}
            </button>
          ))}
        </div>
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-muted-foreground">{dictionary.tracks.trackType}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {trackTypes.map((value) => (
              <label key={value} className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={types.includes(value)}
                  onChange={() => toggleType(value)}
                  data-track={`track-map-type-${value}`}
                  className="h-4 w-4 accent-primary"
                />
                <span className="font-semibold">{typeLabel(value)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.search}
            className="w-full rounded-lg border border-border bg-card py-2 pl-8 pr-3 text-sm text-foreground focus:border-primary focus:outline-none"
          />
        </label>
        <ul className="max-h-[42rem] space-y-1 overflow-y-auto pr-1" aria-label={t.tracks}>
          {tracks === null && <li className="text-sm text-muted-foreground">{t.loading}</li>}
          {shown.map((tk) => {
            const s = tk.statuses[simulator] ?? 'notConfigured';
            return (
              <li key={tk.trackId}>
                <button
                  type="button"
                  onClick={() => setTrackId(tk.trackId)}
                  aria-current={trackId === tk.trackId}
                  className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                    trackId === tk.trackId ? 'border-primary bg-card' : 'border-transparent hover:border-border hover:bg-card'
                  }`}
                >
                  <span className="block truncate text-sm text-foreground" title={tk.name}>{tk.name}</span>
                  <span className="mt-1 flex items-center gap-2">
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${STATUS_CLASS[s]}`}>{statusText[s]}</span>
                    {!tk.hasOutline && <span className="text-[10px] text-muted-foreground">{t.noOutline}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      {/* Editor */}
      <div className="min-w-0 space-y-4">
        {trackId === null && <p className="rounded-lg border border-border bg-card px-4 py-6 text-sm text-muted-foreground">{t.pickTrack}</p>}
        {trackId !== null && !detail && !message && <p className="text-sm text-muted-foreground">{t.loading}</p>}
        {message && (
          <p role="status" className={`rounded-lg border px-3 py-2 text-sm ${message.kind === 'ok' ? 'border-emerald-400/40 text-emerald-300' : 'border-red-400/40 text-red-300'}`}>
            {message.text}
          </p>
        )}

        {detail && draft && (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold text-foreground">{detail.track.name}</h2>
                <p className="text-xs text-muted-foreground">
                  <span className="font-mono">{detail.track.key}</span> · {simulatorName(simulator)}
                  {config && ` · ${fmt(t.version, { n: config.calibrationVersion })}`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {dirty && <span className="text-xs font-semibold text-amber-300">{t.unsaved}</span>}
                {status && <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold uppercase tracking-wide ${STATUS_CLASS[status]}`}>{statusText[status]}</span>}
              </div>
            </div>
            {simulator !== 'iracing' && (
              <p className="rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
                {detail.worldAligned ? t.worldAligned : t.notWorldAligned}
              </p>
            )}

            {outline.length < 10 ? (
              <p className="rounded-lg border border-border bg-card px-4 py-6 text-sm text-muted-foreground">{t.noOutlineLong}</p>
            ) : !webgl ? (
              <p className="rounded-lg border border-border bg-card px-4 py-6 text-sm text-muted-foreground">{dictionary.track3d.notices.noWebgl}</p>
            ) : (
              <div className="relative h-[36rem] overflow-hidden rounded-lg border border-border bg-[#0b0d10]">
                <Track3DViewer
                  key={`${detail.track.id}:${simulator}`}
                  lines={lines}
                  outline={null}
                  focus={null}
                  mode={mode}
                  exaggeration={1}
                  config={{
                    imagery: draft.imagery === 'none' ? { available: false, attribution: null } : services.imagery,
                    terrain: draft.terrain === 'none' ? { ionToken: null } : services.terrain,
                    photoreal: services.photoreal,
                  }}
                  camera={camera}
                  home={draft.camera}
                  markers={markers}
                  segments={segments}
                  onPick={onPick}
                  dragMode={tool === 'move' || tool === 'rotate' ? 'drag' : 'none'}
                  onDrag={onDrag}
                  viewRef={viewerHandle}
                  className={tool === 'navigate' ? '' : 'cursor-crosshair'}
                />
                {/* Tools */}
                <div className="absolute left-3 top-3 z-10 space-y-2 rounded-lg border border-white/10 bg-black/60 p-2 text-xs text-slate-100 shadow-xl backdrop-blur">
                  <div className="flex gap-1" role="radiogroup" aria-label={t.tools.label}>
                    {(
                      [
                        ['navigate', Hand, t.tools.navigate],
                        ['move', Move, t.tools.move],
                        ['rotate', RotateCw, t.tools.rotate],
                        ['points', MapPin, t.tools.points],
                      ] as const
                    ).map(([key, Icon, label]) => (
                      <button
                        key={key}
                        type="button"
                        role="radio"
                        aria-checked={tool === key}
                        onClick={() => {
                          setTool(key);
                          setPendingSource(null);
                        }}
                        className={button(tool === key)}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="max-w-xs text-[11px] text-slate-300">{toolHint[tool]}</p>
                </div>
                <div className="absolute right-3 top-3 z-10 flex gap-1 rounded-lg border border-white/10 bg-black/60 p-1.5 backdrop-blur">
                  {(['satellite2d', 'satellite3d', 'engineering'] as const).map((m) => (
                    <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={button(mode === m)}>
                      {dictionary.track3d.modes[m]}
                    </button>
                  ))}
                  <button type="button" onClick={() => setCamera((c) => ({ kind: 'overhead', seq: (c?.seq ?? 0) + 1 }))} className={button()}>
                    <Crosshair className="h-3.5 w-3.5" />
                    {dictionary.track3d.camera.overhead}
                  </button>
                </div>
                <div className="absolute bottom-3 left-3 z-10 flex flex-wrap items-center gap-3 rounded-lg border border-white/10 bg-black/60 px-3 py-1.5 text-[11px] text-slate-200 backdrop-blur">
                  <span className="flex items-center gap-1.5"><span className="inline-block h-1 w-4 rounded-full" style={{ backgroundColor: OUTLINE_COLOR }} />{t.legend.outline}</span>
                  <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: SOURCE_COLOR }} />{t.legend.source}</span>
                  <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full bg-white" />{t.legend.target}</span>
                  {preview && <span className="flex items-center gap-1.5"><span className="inline-block h-1 w-4 rounded-full" style={{ backgroundColor: BASE_LAP_COLOR }} />{t.legend.lap}</span>}
                </div>
              </div>
            )}

            <div className="grid gap-4 xl:grid-cols-2">
              {/* Alignment */}
              <section className={panel} aria-labelledby="tm-alignment">
                <h3 id="tm-alignment" className="mb-3 text-sm font-semibold text-foreground">{t.alignment.title}</h3>
                <div className="mb-3 flex items-center gap-1.5" role="radiogroup" aria-label={t.alignment.step}>
                  <span className="mr-1 text-xs text-muted-foreground">{t.alignment.step}</span>
                  {NUDGES.map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={nudge === n} onClick={() => setNudge(n)} className={button(nudge === n)}>
                      {number(n, 1)}
                    </button>
                  ))}
                </div>
                <div className="space-y-2">
                  {transformRow('eastM', t.alignment.east, 'm', nudge)}
                  {transformRow('northM', t.alignment.north, 'm', nudge)}
                  {transformRow('rotationDeg', t.alignment.rotation, '°', nudge / 10)}
                  {transformRow('altitudeM', t.alignment.altitude, 'm', nudge)}
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                      <input type="checkbox" checked={draft.allowScale} onChange={(e) => update({ allowScale: e.target.checked, transform: e.target.checked ? draft.transform : { ...draft.transform, scale: 1 } })} />
                      {t.alignment.allowScale}
                    </label>
                    <input
                      type="number"
                      className={input}
                      step={0.0005}
                      min={SCALE_RANGE[0]}
                      max={SCALE_RANGE[1]}
                      disabled={!draft.allowScale}
                      value={Number(draft.transform.scale.toFixed(5))}
                      onChange={(e) => Number.isFinite(e.target.valueAsNumber) && updateTransform({ scale: e.target.valueAsNumber })}
                      aria-label={t.alignment.scale}
                    />
                  </div>
                  <p className="text-[11px] text-muted-foreground">{t.alignment.scaleNote}</p>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={fitPoints} disabled={draft.points.length < 2} className={button()}>{t.alignment.fit}</button>
                  <button
                    type="button"
                    onClick={() => {
                      update({ transform: identityTransform({ lat: draft.transform.originLat, lon: draft.transform.originLon }), allowScale: false });
                      setMessage(null);
                    }}
                    className={button()}
                  >
                    {t.alignment.reset}
                  </button>
                </div>
              </section>

              {/* Control points */}
              <section className={panel} aria-labelledby="tm-points">
                <div className="mb-2 flex items-center justify-between">
                  <h3 id="tm-points" className="text-sm font-semibold text-foreground">{t.points.title}</h3>
                  {draft.points.length > 0 && (
                    <button type="button" onClick={() => update({ points: [] })} className={button()}>{t.points.clear}</button>
                  )}
                </div>
                <p className="mb-2 text-[11px] text-muted-foreground">{fmt(t.points.intro, { rms: number(VERIFY_MAX_RMS_M, 1), max: number(VERIFY_MAX_ERROR_M, 1) })}</p>
                {draft.points.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t.points.none}</p>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-muted-foreground">
                        <th className="py-1 font-medium">#</th>
                        <th className="py-1 text-right font-medium">{t.points.residual}</th>
                        <th className="sr-only">{t.points.remove}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {draft.points.map((p, i) => (
                        <tr key={p.id} className="border-t border-border">
                          <td className="py-1 text-foreground">{i + 1}</td>
                          <td className="py-1 text-right tele-num" style={{ color: residualColor(fit?.perPoint[i] ?? 0) }}>
                            {number(fit?.perPoint[i] ?? 0)} m
                          </td>
                          <td className="py-1 text-right">
                            <button type="button" onClick={() => update({ points: draft.points.filter((x) => x.id !== p.id) })} aria-label={`${t.points.remove} ${i + 1}`} className="text-muted-foreground hover:text-red-300">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <dt className="text-muted-foreground">{t.points.rms}</dt>
                    <dd className="tele-num text-foreground">{fit?.rms == null ? '—' : `${number(fit.rms)} m`}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t.points.max}</dt>
                    <dd className="tele-num text-foreground">{fit?.max == null ? '—' : `${number(fit.max)} m`}</dd>
                  </div>
                </dl>
              </section>

              {/* Preview lap and camera */}
              <section className={panel} aria-labelledby="tm-preview">
                <h3 id="tm-preview" className="mb-2 text-sm font-semibold text-foreground">{t.preview.title}</h3>
                {detail.laps.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t.preview.none}</p>
                ) : (
                  <select
                    value={previewLap}
                    onChange={(e) => (e.target.value ? void loadPreview(Number(e.target.value)) : (setPreview(null), setPreviewLap('')))}
                    className="w-full rounded-md border border-border bg-card px-2 py-1.5 text-xs text-foreground"
                    aria-label={t.preview.title}
                  >
                    <option value="">{t.preview.pick}</option>
                    {detail.laps.map((l) => (
                      <option key={l.id} value={l.id}>
                        {`${l.driver} · ${l.car} · ${number(l.lapTimeSeconds, 3)} s · ${new Date(l.recordedAt).toLocaleDateString(locale)}`}
                      </option>
                    ))}
                  </select>
                )}
                <p className="mt-2 text-[11px] text-muted-foreground">{t.preview.note}</p>

                <h3 className="mb-2 mt-4 text-sm font-semibold text-foreground">{t.camera.title}</h3>
                <p className="text-xs text-muted-foreground">
                  {draft.camera
                    ? fmt(t.camera.saved, { heading: number(draft.camera.heading, 0), pitch: number(draft.camera.pitch, 0), range: number(draft.camera.rangeM, 0) })
                    : t.camera.none}
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const view = viewerHandle.current?.currentView();
                      if (view) update({ camera: { heading: view.heading, pitch: view.pitch, rangeM: Math.min(50000, Math.max(50, view.rangeM)) } });
                    }}
                    className={button()}
                  >
                    {t.camera.useCurrent}
                  </button>
                  {draft.camera && <button type="button" onClick={() => update({ camera: null })} className={button()}>{t.camera.clear}</button>}
                </div>
              </section>

              {/* Providers and state */}
              <section className={panel} aria-labelledby="tm-providers">
                <h3 id="tm-providers" className="mb-2 text-sm font-semibold text-foreground">{t.providers.title}</h3>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="block text-muted-foreground">{t.providers.imagery}</span>
                    <select value={draft.imagery} onChange={(e) => update({ imagery: e.target.value as Draft['imagery'] })} className="w-full rounded-md border border-border bg-card px-2 py-1.5 text-foreground">
                      <option value="esri">{t.providers.esri}</option>
                      <option value="none">{t.providers.none}</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="block text-muted-foreground">{t.providers.terrain}</span>
                    <select value={draft.terrain} onChange={(e) => update({ terrain: e.target.value as Draft['terrain'] })} className="w-full rounded-md border border-border bg-card px-2 py-1.5 text-foreground">
                      <option value="cesiumWorldTerrain">{t.providers.cesiumWorldTerrain}</option>
                      <option value="none">{t.providers.none}</option>
                    </select>
                  </label>
                </div>
                {!services.terrain.ionToken && <p className="mt-2 text-[11px] text-muted-foreground">{t.providers.noTerrainToken}</p>}

                <dl className="mt-4 grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <dt className="text-muted-foreground">{t.state.updated}</dt>
                    <dd className="text-foreground">{config ? `${when(config.updatedAt)}${config.updatedBy ? ` · ${config.updatedBy}` : ''}` : '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t.state.verified}</dt>
                    <dd className="text-foreground">{config?.verifiedAt ? `${when(config.verifiedAt)}${config.verifiedBy ? ` · ${config.verifiedBy}` : ''}` : '—'}</dd>
                  </div>
                </dl>
                {!dirty && detail.problems.length > 0 && config && !config.isVerified && (
                  <p className="mt-2 text-[11px] text-amber-300">{problemText(detail.problems)}</p>
                )}
              </section>
            </div>

            {/* Actions */}
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
              <button type="button" disabled={busy || !dirty} onClick={() => void send({ action: 'save', calibration: draft }, t.done.saved)} className={button(true)}>
                {t.actions.save}
              </button>
              <button
                type="button"
                disabled={busy || !dirty}
                onClick={() => {
                  if (detail) applyDetail(detail);
                  setMessage(null);
                }}
                className={button()}
              >
                {t.actions.discard}
              </button>
              <span className="mx-1 h-5 w-px bg-border" />
              <button type="button" disabled={busy || dirty || !config || config.isVerified || detail.problems.length > 0} onClick={() => void send({ action: 'verify' }, t.done.verified)} className={button()}>
                {t.actions.verify}
              </button>
              {config?.isVerified && (
                <button type="button" disabled={busy || dirty} onClick={() => void send({ action: 'unverify' }, t.done.unverified)} className={button()}>
                  {t.actions.unverify}
                </button>
              )}
              {config?.isEnabled ? (
                <button type="button" disabled={busy || dirty} onClick={() => void send({ action: 'disable' }, t.done.disabled)} className={button()}>
                  {t.actions.disable}
                </button>
              ) : (
                <button type="button" disabled={busy || dirty || !config?.isVerified} title={config?.isVerified ? undefined : t.actions.enableNeedsVerify} onClick={() => void send({ action: 'enable' }, t.done.enabled)} className={button()}>
                  {t.actions.enable}
                </button>
              )}
              <p className="ml-auto text-[11px] text-muted-foreground">{t.actions.note}</p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
