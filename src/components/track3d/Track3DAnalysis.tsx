'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Maximize2, Minimize2 } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { BASE_LAP_COLOR, COMPARE_LAP_COLOR } from '@/lib/lapCharts';
import { clampExaggeration, type LapLine3D } from '@/lib/track3d/geometry';
import type { Track3dConfig } from '@/lib/track3d/mapServices';
import { webglAvailable } from './cesiumLoader';
import { AVAILABLE_MODES, MAP_MODES, type MapMode } from './providers';
import Track3DViewer, { type CameraCommand, type TerrainState, type ViewerLine, type ViewerStatus } from './Track3DViewer';

// Lap Compare's 3D Track Analysis section (docs/track-3d-analysis.md): the toolbar, the viewport and its floating lap
// panel around the 3D engine (Track3DViewer). It takes the laps Lap Compare already analyzed, so nothing is picked
// again. Nothing heavy loads until Open 3D view is pressed: CesiumJS, imagery tiles and terrain are fetched only then.

export type Track3DLap = { line: LapLine3D | null; lapTime: string; seconds: number };

const HEIGHTS = { small: 'h-[22rem]', medium: 'h-[34rem]', large: 'h-[48rem]' } as const;
type HeightKey = keyof typeof HEIGHTS;

async function fetchConfig(): Promise<Track3dConfig | null> {
  try {
    const res = await fetch('/api/track3d/config');
    return res.ok ? ((await res.json()) as Track3dConfig) : null;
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
  target,
  compare,
  focusArea,
}: {
  trackName: string;
  trackKey: string;
  target: Track3DLap;
  compare: Track3DLap;
  focusArea: { name: string; start: number; end: number } | null;
}) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.track3d;
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<Track3dConfig | null>(null);
  const [outline, setOutline] = useState<[number, number][] | null>(null);
  const [webgl, setWebgl] = useState(true);
  const [mode, setMode] = useState<MapMode>('satellite3d');
  const [exaggeration, setExaggeration] = useState(1);
  const [height, setHeight] = useState<HeightKey>('medium');
  const [camera, setCamera] = useState<CameraCommand | null>(null);
  const [status, setStatus] = useState<ViewerStatus>({ phase: 'loading', terrain: 'off' });
  const [panelOpen, setPanelOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void fetchConfig().then((c) => active && setConfig(c ?? { imagery: { available: false, attribution: null }, terrain: { ionToken: null } }));
    void fetchOutline(trackKey).then((o) => active && setOutline(o));
    return () => {
      active = false;
    };
  }, [open, trackKey]);

  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === stage.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  // Kept the same objects while the laps and area are, so the viewer doesn't redraw on every render
  const lines = useMemo(() => {
    const next: ViewerLine[] = [];
    if (target.line) next.push({ id: 'target', color: BASE_LAP_COLOR, line: target.line });
    if (compare.line) next.push({ id: 'compare', color: COMPARE_LAP_COLOR, line: compare.line });
    return next;
  }, [target.line, compare.line]);
  const focusStart = focusArea?.start;
  const focusEnd = focusArea?.end;
  const focus = useMemo(
    () => (focusStart !== undefined && focusEnd !== undefined ? { start: focusStart, end: focusEnd } : null),
    [focusStart, focusEnd]
  );

  const command = (kind: CameraCommand['kind']) => setCamera((c) => ({ kind, seq: (c?.seq ?? 0) + 1 }));

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage.current?.requestFullscreen();
  };

  const diff = compare.seconds - target.seconds;
  const seconds = (s: number) => s.toLocaleString(locale, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const missing = !target.line && !compare.line ? 'both' : !target.line ? 'target' : !compare.line ? 'compare' : null;
  const notices: string[] = [];
  if (missing && missing !== 'both') notices.push(fmt(t.notices.onePosition, { lap: missing === 'target' ? t.legend.target : t.legend.compare }));
  if (config && !config.imagery.available && mode !== 'engineering') notices.push(t.notices.noImagery);
  if (config && mode === 'satellite3d') {
    if (!config.terrain.ionToken) notices.push(t.notices.noTerrain);
    else if (status.terrain === 'failed') notices.push(t.notices.terrainFailed);
  }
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
    <section className="space-y-3" aria-labelledby="track3d-title" data-scroll-anchor="track3d">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 id="track3d-title" className="text-sm font-medium text-foreground">
            {t.title}
          </h3>
          <p className="text-xs text-muted-foreground">{t.intro}</p>
          <p className="text-xs text-amber-300/80">{t.preview}</p>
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

      {open && missing === 'both' && <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">{t.notices.noPositions}</p>}
      {open && missing !== 'both' && !webgl && (
        <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">{t.notices.noWebgl}</p>
      )}

      {open && missing !== 'both' && webgl && (
        <>
          {/* Toolbar */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-border bg-card px-3 py-2">
            <div className="flex items-center gap-1.5" role="group" aria-label={t.modes.label}>
              <span className="tele-label mr-1">{t.modes.label}</span>
              {MAP_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={!AVAILABLE_MODES.has(m)}
                  title={AVAILABLE_MODES.has(m) ? undefined : t.photorealUnavailable}
                  aria-pressed={mode === m}
                  onClick={() => setMode(m)}
                  className={button(mode === m)}
                >
                  {t.modes[m]}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5" role="group" aria-label={t.camera.label}>
              <span className="tele-label mr-1">{t.camera.label}</span>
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
            <button type="button" onClick={toggleFullscreen} className={`${button(false)} ml-auto flex items-center gap-1`}>
              {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              {fullscreen ? t.exitFullscreen : t.fullscreen}
            </button>
          </div>

          {/* The viewport */}
          <div ref={stage} className={`relative overflow-hidden rounded-lg border border-border bg-[#0b0d10] ${fullscreen ? 'h-screen' : HEIGHTS[height]}`}>
            {config && (
              <Track3DViewer
                lines={lines}
                outline={outline}
                focus={focus}
                mode={mode}
                exaggeration={exaggeration}
                config={config}
                camera={camera}
                onStatus={setStatus}
              />
            )}
            {(!config || status.phase === 'loading') && (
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
                  <p className="pt-1 text-[11px] text-slate-400">{hasAltitude ? heightsNote[status.terrain] : t.heights.flat}</p>
                </div>
              )}
            </div>
          </div>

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
