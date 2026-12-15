'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, ChevronDown, ChevronUp, Maximize2, Minimize2, SlidersHorizontal, X } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { BASE_LAP_COLOR, COMPARE_LAP_COLOR } from '@/lib/lapCharts';
import { lapHeadings, type LapSamples } from '@/lib/lapData';
import { formatSpeed } from '@/lib/units';
import { useCarModel, type CarModelState } from '@/lib/carModels/carModelClient';
import { identity, normalizationMatrix } from '@/lib/carModels/matrix';
import { genericCarUrl } from '@/lib/carModels/genericCarGlb';
import { transformer } from '@/lib/track3d/calibration';
import { approximateLine, calibratedLine, clampExaggeration, stretch, type LapLine3D } from '@/lib/track3d/geometry';
import { gapBetween, timeAtPct, trailPoints, unwrapInto, type CarPose, type PlaybackLap } from '@/lib/track3d/playback';
import {
  cornerComparison,
  cornerZoom,
  deltaAtPct,
  DEFAULT_CHARTS,
  elevationProfile,
  valueAtPct,
  type ChartChannel,
} from '@/lib/track3d/lapAnalysis3d';
import { SIMULATORS } from '@/lib/simulators';
import { parsePreferences, PREFERENCES_KEY, type CarDisplay, type Track3dPreferences } from '@/lib/track3d/viewPreferences';
import type { CameraSettings } from '@/lib/track3d/cameraRig';
import { servicesForTrack, type Track3dTrackConfig } from '@/lib/track3d/trackMapView';
import { lapChannels3D, timeDeltas, type WallMode } from '@/lib/track3d/telemetryWalls';
import { webglAvailable } from './cesiumLoader';
import { MAP_MODES, type MapMode } from './providers';
import {
  BASIC_WALL_MODES,
  DEFAULT_MAP_SERVICES,
  GRAPHICS_PRESETS,
  graphicsSettings,
  type Blocked,
  type GraphicsPreset,
  type MapFeature,
} from '@/lib/track3d/mapAccess';
import { useMapUsage } from './useMapUsage';
import Track3DViewer, { type CameraCommand, type TerrainState, type ViewerCar, type ViewerHit, type ViewerLine, type ViewerRig, type ViewerStatus } from './Track3DViewer';
import TelemetryWallControls, { DEFAULT_WALL_SETTINGS, type WallSettings } from './TelemetryWallControls';
import { useTelemetryWalls } from './useTelemetryWalls';
import TrackHoverTooltip from './TrackHoverTooltip';
import { usePlayback } from './usePlayback';
import PlaybackControls from './PlaybackControls';
import CameraControls, { CameraModeBar } from './CameraControls';
import Track3DCharts, { chartUnit, displayValues } from './Track3DCharts';
import ElevationAnalysis from './ElevationAnalysis';
import CornerAnalysis from './CornerAnalysis';
import FindingsList, { findingText, findingTitle } from './FindingsList';
import type { LapFinding } from '@/lib/track3d/findings';

// Lap Compare's 3D Track Analysis section (docs/track-3d-analysis.md): the toolbar, the viewport and its floating lap
// panel around the 3D engine (Track3DViewer). It takes the laps Lap Compare already analyzed, so nothing is picked
// again. Nothing heavy loads until Open 3D view is pressed: CesiumJS, imagery tiles and terrain are fetched only then.

// line: the lap's own positions (null without them); samples: the lap (its walls, and the approximate line on the
// centerline); driver: who drove it; carKey/carName: the car, for its approved 3D model (docs/car-models.md)
export type Track3DLap = {
  line: LapLine3D | null;
  samples: LapSamples;
  lapTime: string;
  seconds: number;
  driver: string;
  carKey?: string | null;
  carName?: string | null;
};

// How long a car's trail is (s)
const TRAIL_SECONDS = 4;

// The floating panel's side-by-side values (phase 5)
const COMPACT: ChartChannel[] = ['speed', 'throttle', 'brake', 'gear', 'rpm', 'steering', 'elevation', 'gradient'];
const wrap = (pct: number) => ((pct % 1) + 1) % 1;

function readPreferences(): Track3dPreferences {
  try {
    return parsePreferences(window.localStorage.getItem(PREFERENCES_KEY));
  } catch {
    return parsePreferences(null);
  }
}
export type Track3DArea = { name: string; start: number; end: number };

const HEIGHTS = { small: 'h-[22rem]', medium: 'h-[34rem]', large: 'h-[48rem]' } as const;
type HeightKey = keyof typeof HEIGHTS;

const NO_SERVICES: Track3dTrackConfig = {
  imagery: { available: false, attribution: null },
  terrain: { ionToken: null },
  photoreal: { key: null, blocked: 'notConfigured' },
  features: [],
  defaults: DEFAULT_MAP_SERVICES.defaults,
  fallback: DEFAULT_MAP_SERVICES.fallback,
  sessionBlocked: null,
  trackMap: null,
  precise: false,
};

// What the browser can do, for the Automatic graphics preset
function deviceInfo() {
  const nav = navigator as Navigator & { deviceMemory?: number };
  return {
    cores: nav.hardwareConcurrency || 4,
    memoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    pixelRatio: window.devicePixelRatio || 1,
    mobile: window.matchMedia?.('(pointer: coarse)').matches ?? false,
  };
}

async function fetchConfig(trackKey: string, simulator: string): Promise<Track3dTrackConfig | null> {
  try {
    const res = await fetch(`/api/track3d/config?trackKey=${encodeURIComponent(trackKey)}&simulator=${encodeURIComponent(simulator)}`);
    return res.ok ? ((await res.json()) as Track3dTrackConfig) : null;
  } catch {
    return null;
  }
}

async function fetchOutline(trackKey: string): Promise<[number, number][] | null> {
  try {
    const res = await fetch(`/api/live/outline?key=${encodeURIComponent(trackKey)}`);
    if (!res.ok) return null;
    const data: { track: { outline: { kind: string; points: [number, number][] } | null } | null } = await res.json();
    const outline = data.track?.outline;
    return outline?.kind === 'latlon' && outline.points.length > 10 ? outline.points : null;
  } catch {
    return null;
  }
}

export default function Track3DAnalysis({
  trackName,
  trackKey,
  simulator,
  target,
  compare,
  focusArea,
  areas,
  lengthFeet,
  onPick,
  findings = [],
  show = null,
  features: featuresProp = [],
}: {
  trackName: string;
  trackKey: string;
  simulator: string;
  target: Track3DLap;
  compare: Track3DLap;
  focusArea: Track3DArea | null;
  // The track's focus areas (corner labels, reference points, the tooltip's area) and Track Data's length
  areas: Track3DArea[];
  lengthFeet: number | null;
  // A click on a lap line: where on the lap, and the focus area it's in (null outside every one), for the charts
  onPick?: (pct: number, area: string | null) => void;
  // Phase 6: the laps' measured findings (findings.ts), and a Show on 3D Map from Lap Compare's AI summary (seq changes
  // with each press)
  findings?: LapFinding[];
  show?: { finding: LapFinding; seq: number } | null;
  // Phase 7: what of it the viewer's level may use (3D Map Services); the server's answer replaces it once loaded
  features?: MapFeature[];
}) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.track3d;
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<Track3dTrackConfig | null>(null);
  // undefined until it's been asked for
  const [outline, setOutline] = useState<[number, number][] | null | undefined>(undefined);
  const [webgl, setWebgl] = useState(true);
  const [mode, setMode] = useState<MapMode>('satellite3d');
  const [exaggeration, setExaggeration] = useState(1);
  const [height, setHeight] = useState<HeightKey>('medium');
  const [camera, setCamera] = useState<CameraCommand | null>(null);
  const [status, setStatus] = useState<ViewerStatus>({ phase: 'loading', terrain: 'off' });
  const [panelOpen, setPanelOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [wallSettings, setWallSettings] = useState<WallSettings>(DEFAULT_WALL_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [hover, setHover] = useState<ViewerHit | null>(null);
  const [picked, setPicked] = useState<{ pct: number; area: string | null } | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const units = useUnits();
  // The camera, the cars' display and playback start from the preferred settings saved in this browser, if any
  const [preferences] = useState(readPreferences);
  const [cameraSettings, setCameraSettings] = useState<CameraSettings>(preferences.camera);
  const [carDisplay, setCarDisplay] = useState<CarDisplay>(preferences.cars);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  // Each car's GLB as the viewer found it (a model that failed to load shows the stand-in)
  const [modelLoad, setModelLoad] = useState<Record<string, 'ready' | 'failed'>>({});
  // Phase 5: the corner picked in Corner analysis, a place marked from the charts' panels, the charts shown and the
  // panel's side-by-side values
  const [selectedCorner, setSelectedCorner] = useState<string | null>(null);
  const [marked, setMarked] = useState<number | null>(null);
  const [charts, setCharts] = useState<ChartChannel[]>(DEFAULT_CHARTS);
  const [compactOpen, setCompactOpen] = useState(false);
  // Phase 6: the finding shown (Show on 3D Map), and a lap position to move the cars to once the lines are drawn
  const [activeFinding, setActiveFinding] = useState<LapFinding | null>(null);
  const [pendingSeek, setPendingSeek] = useState<number | null>(null);
  const [scrollSeq, setScrollSeq] = useState(0);
  const section = useRef<HTMLElement>(null);
  // Phase 7: the graphics preset, the mode the server's defaults picked (once), and photorealistic tiles that failed
  const [graphicsPreset, setGraphicsPreset] = useState<GraphicsPreset>(preferences.graphics);
  const [modeFor, setModeFor] = useState<Track3dTrackConfig | null>(null);
  const [photorealFailed, setPhotorealFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void fetchConfig(trackKey, simulator).then((c) => active && setConfig(c ?? NO_SERVICES));
    void fetchOutline(trackKey).then((o) => active && setOutline(o));
    return () => {
      active = false;
    };
  }, [open, trackKey, simulator]);

  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === stage.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  // What's drawn (docs/track-3d-analysis.md): the track's calibration (the Track Map Manager's display transform) moves
  // the drawn copies of the outline and the laps' lines onto the imagery, never the laps. A lap without positions, or
  // a viewer the track's calibration isn't verified and enabled for (config.precise), gets the approximate line: its
  // samples placed on the (calibrated) centerline by lap position, dashed and labelled
  const transform = config?.trackMap?.transform ?? null;
  const drawnOutline = useMemo(() => {
    if (!outline || !transform) return outline ?? null;
    const tr = transformer(transform);
    return outline.map(([lat, lon]) => tr.apply(lat, lon));
  }, [outline, transform]);
  const precise = config?.precise ?? false;
  // Kept the same objects while the laps and area are, so the viewer doesn't redraw on every render
  const lines = useMemo(() => {
    const next: ViewerLine[] = [];
    const lineOf = (lap: Track3DLap): LapLine3D | null =>
      precise && lap.line ? calibratedLine(lap.line, transform) : approximateLine(lap.samples, lap.seconds, drawnOutline);
    const t1 = lineOf(target);
    const c1 = lineOf(compare);
    if (t1) next.push({ id: 'target', color: BASE_LAP_COLOR, line: t1, dashed: t1.approximate });
    if (c1) next.push({ id: 'compare', color: COMPARE_LAP_COLOR, line: c1, dashed: c1.approximate });
    return next;
    // target/compare are new objects each render; their lines and samples are what matter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.line, compare.line, target.samples, compare.samples, precise, transform, drawnOutline]);
  // The lines as shown: the display settings' laps, thickness and opacity
  const { showTarget, showCompare, lineWidth, lineOpacity } = wallSettings;
  const shownLines = useMemo(
    () =>
      lines
        .filter((l) => (l.id === 'target' ? showTarget : showCompare))
        .map((l) => ({ ...l, width: lineWidth, opacity: lineOpacity })),
    [lines, showTarget, showCompare, lineWidth, lineOpacity]
  );
  // Each lap's channels for the walls and the tooltip, worked out once per lap
  const targetSamples = target.samples;
  const compareSamples = compare.samples;
  const targetChannels = useMemo(() => lapChannels3D(targetSamples, target.seconds), [targetSamples, target.seconds]);
  const compareChannels = useMemo(() => lapChannels3D(compareSamples, compare.seconds), [compareSamples, compare.seconds]);
  const compareDeltas = useMemo(() => timeDeltas(compareChannels, targetChannels), [compareChannels, targetChannels]);
  const lapLengthM = lengthFeet ? lengthFeet * 0.3048 : (lines[0]?.line.lengthMeters ?? 0);
  const walls = useTelemetryWalls({
    lines: shownLines,
    laps: useMemo(
      () => ({
        target: { channels: targetChannels, samples: targetSamples, seconds: target.seconds, driver: target.driver, lapTime: target.lapTime },
        compare: { channels: compareChannels, samples: compareSamples, seconds: compare.seconds, deltas: compareDeltas, driver: compare.driver, lapTime: compare.lapTime },
      }),
      [targetChannels, targetSamples, target.seconds, target.driver, target.lapTime, compareChannels, compareSamples, compare.seconds, compareDeltas, compare.driver, compare.lapTime]
    ),
    settings: wallSettings,
    lapLengthM,
    areas,
    hover,
    picked: marked ?? picked?.pct ?? null,
    evidence: useMemo(
      () => (activeFinding ? { ...activeFinding.at, label: findingTitle(activeFinding, t.findings) } : null),
      [activeFinding, t.findings]
    ),
  });
  const setWallMode = (m: WallMode) => setWallSettings((s) => ({ ...s, mode: m }));
  const anyApproximate = lines.some((l) => l.line.approximate);
  const services = useMemo(() => (config ? servicesForTrack(config, config.trackMap) : null), [config]);
  // What this viewer may use (3D Map Services, phase 7): its level's modes, advanced walls, animated cars and the AI
  // Race Engineer's Show on 3D Map; Photorealistic 3D also needs the key the server sends only while it's allowed
  const features = config?.features ?? featuresProp;
  const modeAllowed = (m: MapMode) =>
    features.includes(m) && (m !== 'photoreal' || (!!services?.photoreal.key && !photorealFailed));
  const advancedWalls = features.includes('advancedWalls');
  const animatedCars = features.includes('animatedCars');
  const aiMap = features.includes('aiMapIntegration');
  // The Admins' default mode once the settings arrive (else the first mode allowed). Adjusted while rendering, as
  // React's guide has state that follows other state
  if (config && modeFor !== config) {
    setModeFor(config);
    const preferred = config.defaults.mode;
    setMode(modeAllowed(preferred) ? preferred : (MAP_MODES.find(modeAllowed) ?? 'engineering'));
  }
  const graphics = useMemo(() => graphicsSettings(graphicsPreset, deviceInfo()), [graphicsPreset]);
  const usage = useMapUsage({ active: open && !!config && !config.sessionBlocked, mode, trackKey, simulator, graphics: graphicsPreset });
  const blocked: Blocked | null = config?.sessionBlocked ?? usage.blocked ?? null;
  // A provider failed: photorealistic tiles fall back to the Admins' fallback mode (3D Satellite, else Engineering)
  const providerError = (provider: 'esri' | 'cesiumIon' | 'google', message: string) => {
    let fallbackTo: MapMode | null = null;
    if (provider === 'google' && mode === 'photoreal') {
      const preferred = config?.fallback ?? 'satellite3d';
      fallbackTo = features.includes(preferred) ? preferred : features.includes('engineering') ? 'engineering' : (MAP_MODES.find((m) => m !== 'photoreal' && features.includes(m)) ?? 'engineering');
      setPhotorealFailed(true);
      setMode(fallbackTo);
    }
    usage.reportError(provider, message, fallbackTo);
  };
  // The corner picked in Corner analysis is highlighted, else Lap Compare's focus area
  const cornerArea = selectedCorner ? areas.find((a) => a.name === selectedCorner) ?? null : null;
  // A finding shown highlights its own stretch (the braking zone, the corner phase, ...)
  const focusStart = activeFinding?.start ?? (cornerArea ?? focusArea)?.start;
  const focusEnd = activeFinding?.end ?? (cornerArea ?? focusArea)?.end;
  const focus = useMemo(
    () => (focusStart !== undefined && focusEnd !== undefined ? { start: focusStart, end: focusEnd } : null),
    [focusStart, focusEnd]
  );

  // The saved views (whole track, overhead, focus area) are Free Look's: pressing one hands the camera back to the user
  const command = (kind: CameraCommand['kind']) => {
    setCameraSettings((c) => ({ ...c, mode: 'free' }));
    setCamera((c) => ({ kind, seq: (c?.seq ?? 0) + 1 }));
  };

  // Playback (phase 4): each lap's drawn line with its own samples' times, lap positions, speeds and headings. The
  // heading is the lap's own Yaw on its own (calibrated) line; the approximate line uses the direction of travel
  const targetHeadings = useMemo(() => lapHeadings(targetSamples), [targetSamples]);
  const compareHeadings = useMemo(() => lapHeadings(compareSamples), [compareSamples]);
  const rotation = precise && transform ? transform.rotationDeg : 0;
  const playbackLaps = useMemo(() => {
    const make = (id: 'target' | 'compare'): PlaybackLap | null => {
      const drawn = lines.find((l) => l.id === id);
      if (!drawn) return null;
      const channels = id === 'target' ? targetChannels : compareChannels;
      const samples = id === 'target' ? targetSamples : compareSamples;
      return {
        line: drawn.line,
        times: channels.times,
        pcts: channels.pcts,
        speeds: samples.speeds,
        headings: id === 'target' ? targetHeadings : compareHeadings,
        headingOffsetDeg: rotation,
      };
    };
    return { target: make('target'), compare: make('compare') };
  }, [lines, targetChannels, compareChannels, targetSamples, compareSamples, targetHeadings, compareHeadings, rotation]);
  // The clock runs on the Target lap's timeline, or the Compare lap's when the Target lap has no line
  const referenceId: 'target' | 'compare' = playbackLaps.target ? 'target' : 'compare';
  const playback = usePlayback({
    reference: playbackLaps.target ?? playbackLaps.compare,
    other: playbackLaps.target ? playbackLaps.compare : null,
    areas,
    initial: { speed: preferences.speed, sync: preferences.sync },
  });
  const poses: Record<'target' | 'compare', CarPose | null> =
    referenceId === 'target'
      ? { target: playback.poses.reference, compare: playback.poses.other }
      : { target: null, compare: playback.poses.reference };
  const rawGap = gapBetween(playback.state.sync, poses.target, poses.compare, lapLengthM);
  const referenceLap = referenceId === 'target' ? playbackLaps.target : playbackLaps.compare;
  const referencePct = (referenceId === 'target' ? poses.target : poses.compare)?.pct ?? null;
  // Moves both cars to a lap position (the reference lap's, unwrapped onto it), from the charts, the elevation profile,
  // the corner's events or a click on a line
  const seekPct = (pct: number) => {
    if (!referenceLap) return;
    const at = timeAtPct(referenceLap, unwrapInto(referenceLap, pct));
    if (at !== null) playback.actions.seek(at);
  };
  const jump = (pct: number) => {
    setMarked(wrap(pct));
    seekPct(pct);
  };
  // A finding's start, once there's a line to move the cars on (the section may only just have opened). Done while
  // rendering, as React's guide has state that follows other state adjusted
  if (pendingSeek !== null && referenceLap) {
    setPendingSeek(null);
    seekPct(pendingSeek);
  }
  // Picking a corner: the camera turns to it, the line is highlighted, the charts zoom and playback loops through it
  const selectCorner = (name: string | null) => {
    setActiveFinding(null);
    setSelectedCorner(name);
    setMarked(null);
    playback.actions.setLoopCorner(name);
    if (name) setCameraSettings((c) => ({ ...c, mode: 'corner' }));
  };
  // The charts zoom to the finding's stretch, else the corner
  const chartZoom = useMemo(() => {
    if (activeFinding) {
      return { ...cornerZoom(activeFinding, 0.004), name: activeFinding.area, wraps: activeFinding.end < activeFinding.start };
    }
    return cornerArea ? { ...cornerZoom(cornerArea), name: cornerArea.name, wraps: cornerArea.end < cornerArea.start } : null;
  }, [activeFinding, cornerArea]);
  // Show on 3D Map (phase 6): the section opens, the camera turns to the corner, the stretch is highlighted, the wall and
  // chart show the finding's telemetry, each lap's place is marked, the charts zoom to it and playback loops the corner
  const showFinding = (f: LapFinding) => {
    setWebgl(webglAvailable());
    setOpen(true);
    selectCorner(f.area);
    setActiveFinding(f);
    setMarked(null);
    setPicked(null);
    setWallSettings((s) => ({ ...s, mode: f.metric, showWalls: true, showTarget: true, showCompare: true }));
    setCharts((c) => (c.includes(f.chart) ? c : [f.chart, ...c]));
    setPendingSeek(f.start);
    setScrollSeq((n) => n + 1);
  };
  // A press in Lap Compare's summary, taken once (while rendering, like the seek above)
  const [shownSeq, setShownSeq] = useState<number | null>(null);
  if (show && show.seq !== shownSeq) {
    setShownSeq(show.seq);
    showFinding(show.finding);
  }
  // Each Show on 3D Map brings the section into view
  useEffect(() => {
    if (scrollSeq > 0) section.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [scrollSeq]);
  const comparison = useMemo(
    () =>
      cornerArea
        ? cornerComparison(
            cornerArea,
            { samples: targetSamples, seconds: target.seconds, channels: targetChannels },
            { samples: compareSamples, seconds: compare.seconds, channels: compareChannels }
          )
        : null,
    [cornerArea, targetSamples, target.seconds, targetChannels, compareSamples, compare.seconds, compareChannels]
  );
  // The elevation profile: the reference lap's own altitude, else the other lap's
  const profiled: 'target' | 'compare' | null = targetChannels.altitude ? 'target' : compareChannels.altitude ? 'compare' : null;
  const profiledChannels = profiled === 'target' ? targetChannels : profiled === 'compare' ? compareChannels : null;
  const profile = useMemo(() => (profiledChannels ? elevationProfile(profiledChannels, lapLengthM) : null), [profiledChannels, lapLengthM]);
  const chartTarget = useMemo(() => ({ channels: targetChannels }), [targetChannels]);
  const chartCompare = useMemo(() => ({ channels: compareChannels, deltas: compareDeltas }), [compareChannels, compareDeltas]);
  // The panel's side-by-side values in the viewer's units, worked out once per lap
  const compactSeries = useMemo(
    () => ({
      target: Object.fromEntries(COMPACT.map((id) => [id, displayValues(id, chartTarget, units)])) as Record<ChartChannel, number[] | null>,
      compare: Object.fromEntries(COMPACT.map((id) => [id, displayValues(id, chartCompare, units)])) as Record<ChartChannel, number[] | null>,
    }),
    [chartTarget, chartCompare, units]
  );
  const deltaHere = referencePct === null ? NaN : deltaAtPct(targetChannels, compareChannels, referencePct);

  // The cars: each lap's approved 3D model, or the generic car (genericCarGlb.ts) when it has none
  const targetModel = useCarModel({ carKey: target.carKey, carName: target.carName });
  const compareModel = useCarModel({ carKey: compare.carKey, carName: compare.carName });
  const modelOf = (state: CarModelState) =>
    state.status === 'ready'
      ? { url: state.model.url, normalization: normalizationMatrix(state.model.normalization, state.model.rawBounds) }
      : state.status === 'loading'
        ? null
        : { url: genericCarUrl(), normalization: identity() };
  const targetGlb = useMemo(() => modelOf(targetModel), [targetModel]);
  const compareGlb = useMemo(() => modelOf(compareModel), [compareModel]);
  const driving = cameraSettings.mode === 'driver' && mode !== 'satellite2d';
  const drivenBy = cameraSettings.follow === 'compare' ? 'compare' : 'target';
  const viewerCars: ViewerCar[] = [];
  if (carDisplay.show && animatedCars) {
    for (const [id, color, pose, lap, glb, playbackLap] of [
      ['target', BASE_LAP_COLOR, poses.target, target, targetGlb, playbackLaps.target],
      ['compare', COMPARE_LAP_COLOR, poses.compare, compare, compareGlb, playbackLaps.compare],
    ] as const) {
      if (!pose || !playbackLap || !(id === 'target' ? showTarget : showCompare)) continue;
      const parts = [carDisplay.labels ? lap.driver : null, carDisplay.speeds && Number.isFinite(pose.speed) ? formatSpeed(pose.speed, units, 0) : null].filter(Boolean);
      viewerCars.push({
        id,
        color,
        pose,
        model: glb,
        scale: carDisplay.scale,
        label: parts.length ? parts.join(' · ') : null,
        trail: carDisplay.trails ? trailPoints(playbackLap, pose.t, TRAIL_SECONDS) : null,
        dim: pose.state === 'outside',
        hidden: driving && drivenBy === id,
      });
    }
  }
  // The corner the cameras frame: the one the clock is in, else the next, on the reference lap's drawn line
  // (the corner picked in Corner analysis wins, as focus areas can overlap)
  const cornerName = selectedCorner ?? playback.corner?.name ?? null;
  const referenceLine = (referenceId === 'target' ? playbackLaps.target : playbackLaps.compare)?.line ?? null;
  const rigCorner = useMemo(() => {
    const area = cornerName ? areas.find((a) => a.name === cornerName) : null;
    if (!area || !referenceLine) return null;
    const pts = stretch(referenceLine, area.start, area.end);
    return pts.length > 1 ? pts : null;
  }, [cornerName, areas, referenceLine]);
  const carScale = carDisplay.scale;
  const rig = useMemo<ViewerRig>(() => ({ settings: cameraSettings, corner: rigCorner, carScale }), [cameraSettings, rigCorner, carScale]);
  const savePreferences = () => {
    try {
      window.localStorage.setItem(
        PREFERENCES_KEY,
        JSON.stringify({ camera: cameraSettings, cars: carDisplay, speed: playback.state.speed, sync: playback.state.sync, graphics: graphicsPreset })
      );
      setSaved(true);
    } catch {
      setSaved(false);
    }
  };
  // What the page says about the cars: stand-ins, models loading or failed, where a lap's car is held, the scale and
  // the models' credits
  const carNotes: string[] = [];
  const credits: string[] = [];
  if (carDisplay.show && animatedCars) {
    for (const [id, state, pose] of [
      ['target', targetModel, poses.target],
      ['compare', compareModel, poses.compare],
    ] as const) {
      if (!pose) continue;
      const lap = t.legend[id];
      if (state.status === 'ready') {
        if (modelLoad[id] === 'failed') carNotes.push(fmt(t.cars.failed, { lap }));
        else if (modelLoad[id] !== 'ready') carNotes.push(fmt(t.cars.loading, { lap }));
        else if (state.model.attribution && !credits.includes(state.model.attribution)) credits.push(state.model.attribution);
      } else if (state.status === 'loading') carNotes.push(fmt(t.cars.loading, { lap }));
      else carNotes.push(fmt(t.cars.standIn, { lap }));
      if (pose.state === 'outside') carNotes.push(fmt(t.playback.outside, { lap }));
      else if (pose.state === 'finished') carNotes.push(fmt(t.playback.finished, { lap }));
    }
  }

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage.current?.requestFullscreen();
  };

  const diff = compare.seconds - target.seconds;
  const ta = t.analysis;
  const simulatorName = SIMULATORS.find((x) => x.id === simulator)?.displayName ?? simulator;
  const carNames = [
    { key: 'target', name: target.carName, color: BASE_LAP_COLOR },
    { key: 'compare', name: compare.carName, color: COMPARE_LAP_COLOR },
  ].filter((c, i, all): c is { key: string; name: string; color: string } => !!c.name && all.findIndex((o) => o.name === c.name) === i);
  const clockText = (sec: number) => {
    const m = Math.floor(sec / 60);
    const rest = sec - m * 60;
    return `${m}:${rest < 10 ? '0' : ''}${rest.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
  };
  const compactNumber = (v: number, digits: number, signed: boolean) => {
    if (!Number.isFinite(v)) return '—';
    const r = Number(v.toFixed(digits));
    return `${signed && r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  };
  const seconds = (s: number) => s.toLocaleString(locale, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  // Nothing to draw: neither lap has positions and the track has no outline to place them on
  const nothingDrawn = lines.length === 0;
  const notices: string[] = [];
  // A lap with no line at all (no positions and no outline to place it on)
  const undrawn = lines.length === 1 ? (lines[0].id === 'target' ? 'compare' : 'target') : null;
  if (undrawn) notices.push(fmt(t.notices.onePosition, { lap: undrawn === 'target' ? t.legend.target : t.legend.compare }));
  if (anyApproximate) notices.push(precise ? t.notices.approximateNoPositions : t.notices.approximateUnverified);
  if (services && !services.imagery.available && mode !== 'engineering') {
    notices.push(config?.trackMap?.imagery === 'none' ? t.notices.imageryOffForTrack : t.notices.noImagery);
  }
  if (services && mode === 'satellite3d') {
    if (!services.terrain.ionToken) notices.push(config?.trackMap?.terrain === 'none' ? t.notices.terrainOffForTrack : t.notices.noTerrain);
    else if (status.terrain === 'failed') notices.push(t.notices.terrainFailed);
  }
  if (wallSettings.showWalls) notices.push(...walls.notices);
  if (photorealFailed) notices.push(fmt(t.services.photorealFailed, { mode: t.modes[mode] }));
  if (features.includes('photoreal') && services && !services.photoreal.key && services.photoreal.blocked && ['siteLimit', 'userLimit', 'budget'].includes(services.photoreal.blocked)) {
    // A limit reached is said once here; switched off or not set up only on the button's tooltip
    notices.push(t.services.photorealBlocked[services.photoreal.blocked]);
  }
  const alignment = !config
    ? null
    : !config.trackMap || config.trackMap.status === 'notConfigured'
      ? t.alignment.notConfigured
      : fmt(t.alignment.status, {
          status: dictionary.track3d.status[config.trackMap.status],
          rms: config.trackMap.rmsM === null ? '—' : config.trackMap.rmsM.toLocaleString(locale, { maximumFractionDigits: 1 }),
        });
  const hasAltitude = lines.some((l) => l.line.hasAltitude);
  const heightsNote: Record<TerrainState, string> = {
    on: t.heights.lapsOnTerrain,
    off: t.heights.laps,
    failed: t.heights.laps,
  };

  const button = (active: boolean) =>
    `rounded-md px-2.5 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
      active ? 'bg-primary text-white' : 'bg-card text-muted-foreground hover:text-foreground border border-border'
    }`;

  return (
    <section ref={section} className="scroll-mt-4 space-y-3" aria-labelledby="track3d-title" data-scroll-anchor="track3d">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 id="track3d-title" className="text-sm font-medium text-foreground">
            {t.title}
          </h3>
          <p className="text-xs text-muted-foreground">{t.intro}</p>
        </div>
        {!open && (
          <button type="button" onClick={() => {
              setWebgl(webglAvailable());
              setOpen(true);
            }} className={button(true)} data-track="track3d-open">
            {t.open}
          </button>
        )}
      </div>

      {open && config && outline !== undefined && nothingDrawn && <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">{t.notices.noPositions}</p>}
      {open && (!config || outline === undefined || !nothingDrawn) && !webgl && (
        <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">{t.notices.noWebgl}</p>
      )}

      {open && (!config || outline === undefined || !nothingDrawn) && webgl && (
        <>
          {/* Toolbar */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-border bg-card px-3 py-2">
            <div className="flex items-center gap-1.5" role="group" aria-label={t.modes.label}>
              <span className="tele-label mr-1">{t.modes.label}</span>
              {MAP_MODES.filter((m) => features.includes(m)).map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={!modeAllowed(m)}
                  title={modeAllowed(m) ? undefined : services?.photoreal.blocked ? t.services.photorealBlocked[services.photoreal.blocked] : t.photorealUnavailable}
                  aria-pressed={mode === m}
                  onClick={() => setMode(m)}
                  className={button(mode === m)}
                >
                  {t.modes[m]}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5" role="group" aria-label={t.cameras.views}>
              <span className="tele-label mr-1">{t.cameras.views}</span>
              <button type="button" onClick={() => command('overview')} className={button(false)}>
                {t.camera.overview}
              </button>
              <button type="button" onClick={() => command('overhead')} className={button(false)}>
                {t.camera.overhead}
              </button>
              <button
                type="button"
                onClick={() => command('focus')}
                disabled={!focusArea}
                title={focusArea ? undefined : t.camera.focusNone}
                className={button(false)}
              >
                {focusArea ? `${t.camera.focus}: ${focusArea.name}` : t.camera.focus}
              </button>
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground" title={t.exaggerationNote}>
              <span className="tele-num w-20">{fmt(t.exaggeration, { n: exaggeration.toLocaleString(locale, { maximumFractionDigits: 1 }) })}</span>
              <input
                type="range"
                min={1}
                max={3}
                step={0.5}
                value={exaggeration}
                disabled={!hasAltitude || mode === 'satellite2d'}
                onChange={(e) => setExaggeration(clampExaggeration(Number(e.target.value)))}
                className="accent-primary"
              />
            </label>
            <div className="flex items-center gap-1.5" role="group" aria-label={t.height.label}>
              <span className="tele-label mr-1">{t.height.label}</span>
              {(Object.keys(HEIGHTS) as HeightKey[]).map((h) => (
                <button key={h} type="button" aria-pressed={height === h} onClick={() => setHeight(h)} className={button(height === h)}>
                  {t.height[h]}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs" title={t.services.graphicsNote}>
              <span className="tele-label">{t.services.graphics}</span>
              <select
                value={graphicsPreset}
                onChange={(e) => {
                  setGraphicsPreset(e.target.value as GraphicsPreset);
                  setSaved(false);
                }}
                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                data-track="track3d-graphics"
              >
                {GRAPHICS_PRESETS.map((p) => (
                  <option key={p} value={p}>
                    {t.services.presets[p]}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={toggleFullscreen} className={`${button(false)} ml-auto flex items-center gap-1`}>
              {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              {fullscreen ? t.exitFullscreen : t.fullscreen}
            </button>
          </div>

          {/* Telemetry walls and the display settings */}
          <div className="rounded-lg border border-border bg-card px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <label className="flex items-center gap-2 text-xs">
                <span className="tele-label">{t.walls.mode}</span>
                <select
                  value={wallSettings.mode}
                  onChange={(e) => setWallMode(e.target.value as WallMode)}
                  className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                  data-track="track3d-wall-mode"
                >
                  {walls.modes.filter(({ mode: m }) => advancedWalls || (BASIC_WALL_MODES as readonly string[]).includes(m)).map(({ mode: m, unavailable }) => (
                    <option key={m} value={m}>
                      {unavailable ? fmt(t.walls.notAvailable, { mode: t.walls.modes[m] }) : t.walls.modes[m]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={wallSettings.showWalls}
                  onChange={(e) => setWallSettings((s) => ({ ...s, showWalls: e.target.checked }))}
                  className="accent-primary"
                />
                {t.walls.settings.showWalls}
              </label>
              {advancedWalls && (
                <button
                  type="button"
                  onClick={() => setSettingsOpen((v) => !v)}
                  aria-expanded={settingsOpen}
                  className={`${button(settingsOpen)} ml-auto flex items-center gap-1`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  {settingsOpen ? t.walls.settings.close : t.walls.settings.open}
                </button>
              )}
            </div>
            {walls.unavailableReason && <p className="mt-1.5 text-xs text-amber-200/90">{walls.unavailableReason}</p>}
            {settingsOpen && advancedWalls && (
              <TelemetryWallControls settings={wallSettings} onChange={setWallSettings} />
            )}
          </div>

          {/* Playback, the camera mode and the cars (Animated 3D cars) */}
          {animatedCars && (
          <div className="space-y-2 rounded-lg border border-border bg-card px-3 py-2">
            <PlaybackControls
              state={playback.state}
              duration={playback.duration}
              corners={playback.corners}
              lapLengthM={lapLengthM}
              refPct={(referenceId === 'target' ? poses.target : poses.compare)?.pct ?? 0}
              gap={rawGap}
              actions={playback.actions}
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-2">
              <CameraModeBar settings={cameraSettings} onChange={setCameraSettings} disabled={mode === 'satellite2d'} />
              <button
                type="button"
                onClick={() => setCameraOpen((v) => !v)}
                aria-expanded={cameraOpen}
                className={`${button(cameraOpen)} ml-auto flex items-center gap-1`}
              >
                <Camera className="h-3.5 w-3.5" />
                {cameraOpen ? t.cameras.close : t.cameras.adjust}
              </button>
            </div>
            {mode === 'satellite2d' && <p className="text-[11px] text-muted-foreground">{t.cameras.only3d}</p>}
            {cameraOpen && (
              <CameraControls
                camera={cameraSettings}
                onCamera={(next) => {
                  setCameraSettings(next);
                  setSaved(false);
                }}
                cars={carDisplay}
                onCars={(next) => {
                  setCarDisplay(next);
                  setSaved(false);
                }}
                onSave={savePreferences}
                saved={saved}
              />
            )}
          </div>
          )}

          {/* The viewport */}
          <div ref={stage} className={`relative overflow-hidden rounded-lg border border-border bg-[#0b0d10] ${fullscreen ? 'h-screen' : HEIGHTS[height]}`}>
            {blocked && (
              <div className="absolute inset-0 z-20 flex items-center justify-center px-6 text-center text-sm text-amber-200">
                {t.services.sessionBlocked[blocked]}
              </div>
            )}
            {config && services && outline !== undefined && lines.length > 0 && !blocked && usage.blocked !== undefined && (
              <Track3DViewer
                lines={shownLines}
                walls={walls.walls}
                markers={walls.markers}
                offset={wallSettings.offset}
                onHover={setHover}
                onLineClick={(hit) => {
                  const area = walls.areaOf(hit.point.pct);
                  setMarked(null);
                  seekPct(hit.point.pct);
                  setPicked({ pct: hit.point.pct, area });
                  onPick?.(hit.point.pct, area);
                }}
                outline={drawnOutline}
                focus={focus}
                mode={mode}
                exaggeration={exaggeration}
                config={services}
                camera={camera}
                home={config.trackMap?.camera ?? null}
                onStatus={setStatus}
                cars={viewerCars}
                rig={rig}
                onCarModel={(id, state) => setModelLoad((m) => ({ ...m, [id]: state }))}
                graphics={graphics}
                counts={usage.counts}
                onProviderError={providerError}
              />
            )}
            {!blocked && (!config || outline === undefined || usage.blocked === undefined || status.phase === 'loading') && (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">{t.loading}</div>
            )}
            {status.phase === 'failed' && (
              <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-red-300">
                {fmt(t.notices.loadFailed, { error: status.error ?? '' })}
              </div>
            )}

            {/* Floating lap panel */}
            <div className="absolute top-3 left-3 z-10 max-w-xs rounded-lg border border-white/10 bg-black/60 text-xs text-slate-100 shadow-xl backdrop-blur">
              <button
                type="button"
                onClick={() => setPanelOpen((v) => !v)}
                aria-expanded={panelOpen}
                className="flex w-full items-center justify-between gap-3 px-3 py-2 font-semibold"
              >
                <span className="truncate">{trackName}</span>
                {panelOpen ? <ChevronUp className="h-3.5 w-3.5" aria-label={t.panel.hide} /> : <ChevronDown className="h-3.5 w-3.5" aria-label={t.panel.show} />}
              </button>
              {panelOpen && (
                <div className="space-y-1.5 border-t border-white/10 px-3 py-2">
                  {(
                    [
                      ['target', BASE_LAP_COLOR, target],
                      ['compare', COMPARE_LAP_COLOR, compare],
                    ] as const
                  ).map(([key, color, lap]) => (
                    <div key={key} className="flex items-center justify-between gap-4">
                      <span className="flex items-center gap-1.5">
                        <span className="inline-block h-1 w-4 rounded-full" style={{ backgroundColor: color }} />
                        {t.legend[key]}
                        <span className="max-w-[9rem] truncate text-slate-300">{lap.driver}</span>
                      </span>
                      <span className="tele-num">{lap.lapTime}</span>
                    </div>
                  ))}
                  <div className="flex items-center justify-between gap-4" title={t.panel.differenceNote}>
                    <span className="text-slate-300">{t.panel.difference}</span>
                    <span className={`tele-num font-semibold ${diff < 0 ? 'text-emerald-300' : diff > 0 ? 'text-red-300' : ''}`}>
                      {diff > 0 ? '+' : diff < 0 ? '−' : ''}
                      {seconds(Math.abs(diff))} s
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-4" title={ta.panel.currentDeltaNote}>
                    <span className="text-slate-300">{ta.panel.currentDelta}</span>
                    <span className={`tele-num font-semibold ${deltaHere < -0.0005 ? 'text-emerald-300' : deltaHere > 0.0005 ? 'text-red-300' : ''}`}>
                      {Number.isFinite(deltaHere) ? `${deltaHere > 0.0005 ? '+' : deltaHere < -0.0005 ? '−' : ''}${seconds(Math.abs(deltaHere))} s` : '—'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-slate-300">{ta.panel.corner}</span>
                    <span className="font-semibold">{cornerName ?? '—'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-slate-300">{ta.panel.playback}</span>
                    <span className="tele-num">
                      {clockText(playback.state.clock)} · {t.playback.syncModes[playback.state.sync]}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-slate-300">{ta.panel.simulator}</span>
                    <span>{simulatorName}</span>
                  </div>
                  {carNames.length > 0 && (
                    <div className="flex items-start justify-between gap-4">
                      <span className="text-slate-300">{ta.panel.car}</span>
                      <span className="text-right">
                        {carNames.map((c) => (
                          <span key={c.key} className="block max-w-[11rem] truncate" style={carNames.length > 1 ? { color: c.color } : undefined}>
                            {c.name}
                          </span>
                        ))}
                      </span>
                    </div>
                  )}
                  {focusArea && (
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-slate-300">{t.panel.focus}</span>
                      <span className="font-semibold">{focusArea.name}</span>
                    </div>
                  )}
                  {outline && (
                    <div className="flex items-center gap-1.5 text-slate-300">
                      <span className="inline-block h-0 w-4 border-t border-dashed border-white/70" />
                      {t.legend.outline}
                    </div>
                  )}
                  {anyApproximate && (
                    <div className="flex items-center gap-1.5 text-amber-200">
                      <span className="inline-block h-0 w-4 border-t-2 border-dashed border-amber-200" />
                      {t.legend.approximate}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setCompactOpen((v) => !v)}
                    aria-expanded={compactOpen}
                    className="flex w-full items-center justify-between pt-1 text-[11px] font-semibold text-slate-200 hover:text-white"
                  >
                    {ta.panel.compact}
                    {compactOpen ? <ChevronUp className="h-3 w-3" aria-label={ta.panel.compactHide} /> : <ChevronDown className="h-3 w-3" aria-label={ta.panel.compactShow} />}
                  </button>
                  {compactOpen && (
                    <table className="w-full text-[11px]">
                      <tbody>
                        {COMPACT.map((id) => {
                          const { unit, digits, signed } = chartUnit(id, units);
                          const tv = poses.target ? valueAtPct(targetChannels.pcts, compactSeries.target[id], poses.target.pct) : NaN;
                          const cv = poses.compare ? valueAtPct(compareChannels.pcts, compactSeries.compare[id], poses.compare.pct) : NaN;
                          return (
                            <tr key={id}>
                              <th scope="row" className="py-0.5 pr-2 text-left font-normal text-slate-300">
                                {id === 'gradient' ? ta.charts.gradient : t.walls.modes[id]}
                              </th>
                              <td className="tele-num py-0.5 pr-2 text-right" style={{ color: BASE_LAP_COLOR }}>
                                {compactNumber(tv, digits, signed)}
                              </td>
                              <td className="tele-num py-0.5 pr-1 text-right" style={{ color: COMPARE_LAP_COLOR }}>
                                {compactNumber(cv, digits, signed)}
                              </td>
                              <td className="py-0.5 text-slate-400">{unit}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                  {compactOpen && <p className="text-[10px] leading-snug text-slate-400">{ta.panel.compactNote}</p>}
                  {alignment && <p className="pt-1 text-[11px] text-slate-300">{alignment}</p>}
                  <p className="text-[11px] text-slate-400">{hasAltitude ? heightsNote[status.terrain] : t.heights.flat}</p>
                </div>
              )}
            </div>

            {/* The telemetry mode's legend */}
            {wallSettings.showWalls && walls.legend && (
              <div className="absolute bottom-3 left-3 z-10 max-w-md rounded-lg border border-white/10 bg-black/60 px-3 py-2 text-[11px] leading-snug text-slate-100 shadow-xl backdrop-blur">
                <p className="mb-1 font-semibold">{t.walls.modes[wallSettings.mode]}</p>
                {walls.legend.gradient && (
                  <div className="mb-1 h-1.5 w-40 rounded-full" style={{ background: `linear-gradient(to right, ${walls.legend.gradient.join(', ')})` }} />
                )}
                {walls.legend.chips && (
                  <div className="mb-1 flex flex-wrap gap-1">
                    {walls.legend.chips.map((c) => (
                      <span key={c.label} className="flex items-center gap-1">
                        <span className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: c.color }} />
                        {c.label}
                      </span>
                    ))}
                  </div>
                )}
                {walls.legend.lines.map((line) => (
                  <p key={line} className="text-slate-300">
                    {line}
                  </p>
                ))}
              </div>
            )}

            {/* The cars: what's shown for each, where it's held, the display scale and the models' credits */}
            {carDisplay.show && (carNotes.length > 0 || credits.length > 0 || carDisplay.scale !== 1 || cornerName) && (
              <div className="absolute top-3 right-3 z-10 max-w-xs space-y-0.5 rounded-lg border border-white/10 bg-black/60 px-3 py-2 text-[11px] leading-snug text-slate-100 shadow-xl backdrop-blur">
                {cornerName && cameraSettings.mode !== 'free' && <p className="font-semibold">{fmt(t.playback.corner, { name: cornerName })}</p>}
                {carDisplay.scale !== 1 && <p className="text-amber-200">{fmt(t.cars.scaleNote, { n: carDisplay.scale.toLocaleString(locale) })}</p>}
                {carNotes.map((n) => (
                  <p key={n} className="text-slate-300">
                    {n}
                  </p>
                ))}
                {credits.map((credit) => (
                  <p key={credit} className="text-slate-400">
                    {fmt(dictionary.setups.carModels.credit, { credit })}
                  </p>
                ))}
              </div>
            )}

            {/* The finding shown (Show on 3D Map) */}
            {activeFinding && (
              <div className="absolute right-3 bottom-3 z-10 max-w-sm rounded-lg border border-primary/50 bg-black/70 px-3 py-2 text-[11px] leading-snug text-slate-100 shadow-xl backdrop-blur" data-track="track3d-finding">
                <div className="flex items-start justify-between gap-3">
                  <p className="font-semibold">
                    {t.findings.active}: {findingTitle(activeFinding, t.findings)} · {activeFinding.area}
                  </p>
                  <button type="button" onClick={() => setActiveFinding(null)} className="text-slate-300 hover:text-white" aria-label={t.findings.clear} title={t.findings.clear}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <p className="text-slate-200">{findingText(activeFinding, t.findings, units, locale, fmt)}</p>
                {activeFinding.estimated && <p className="text-amber-200/90">{t.findings.estimated}</p>}
              </div>
            )}

            {hover && <TrackHoverTooltip hit={hover} info={walls.info(hover)} />}
          </div>

          {/* Phase 6: what was measured, each with Show on 3D Map */}
          {aiMap && <FindingsList findings={findings} active={activeFinding?.id ?? null} onShow={showFinding} />}

          {/* Phase 5: the charts, the corners and the elevation, all on the same playback */}
          <Track3DCharts
            target={chartTarget}
            compare={chartCompare}
            selected={charts}
            onSelected={setCharts}
            cursor={{ reference: referencePct, compare: poses.compare?.pct ?? null }}
            zoom={chartZoom}
            onClearZoom={() => selectCorner(null)}
            areas={areas}
            selectedCorner={selectedCorner}
            onSeek={seekPct}
            timeSync={playback.state.sync === 'time'}
          />
          <CornerAnalysis
            areas={areas}
            selected={selectedCorner}
            onSelect={selectCorner}
            comparison={comparison}
            lapLengthM={lapLengthM}
            placeLabel={walls.placeLabel}
            onJump={jump}
          />
          <ElevationAnalysis
            channels={profiledChannels}
            profile={profile}
            lapLabel={profiled ? t.legend[profiled] : ''}
            cursorPct={(profiled === 'compare' ? poses.compare : poses.target)?.pct ?? null}
            lapLengthM={lapLengthM}
            placeLabel={walls.placeLabel}
            onJump={jump}
          />

          {picked && (
            <p className="text-xs text-muted-foreground" role="status">
              {picked.area
                ? fmt(t.walls.picked, { place: walls.placeLabel(picked.pct), area: picked.area })
                : fmt(t.walls.pickedOutside, { place: walls.placeLabel(picked.pct) })}
            </p>
          )}
          {notices.length > 0 && (
            <ul className="space-y-1 text-xs text-amber-200/90">
              {notices.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
