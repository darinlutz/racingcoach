'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { Activity, Maximize2, Minimize2, Pause, Play, RotateCcw } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { formatSpeed } from '@/lib/units';
import type { Programme } from '@/lib/virtualCircuit/visionDirector';
import { InstantReplay } from '@/lib/virtualCircuit/instantReplay';
import { webglAvailable } from '@/components/car3d/threeModels';
import { CAMERA_KINDS, type CameraKind } from '@/lib/virtualCircuit/cameras';
import { demoField, demoPitStops, speedProfile, type LiveCarInput } from '@/lib/virtualCircuit/carMotion';
import { GRAPHICS_QUALITIES, type CircuitBuild } from '@/lib/virtualCircuit/generate';
import { elevationName } from '@/lib/virtualCircuit/landscape';
import { circuitById, circuitForTrackKey, VIRTUAL_CIRCUITS } from '@/lib/virtualCircuit/registry';
import type { GraphicsQuality, VirtualCircuitConfig } from '@/lib/virtualCircuit/types';
import { WEATHER_PRESETS, weatherFor, type WeatherPreset } from '@/lib/virtualCircuit/weather';
import type { LiveCarsStore, LiveTrackCars } from './liveCarsStore';
import { createCueResolver } from './sceneCue';
import { LIVE_CIRCUIT_ENDPOINTS, useCircuitBuild } from './useCircuitBuild';
import { useCircuitEnvironment } from './useCircuitEnvironment';
import type { DemoClock, MotionSource, SceneStats, VirtualCircuitSceneProps } from './VirtualCircuitScene';
import type { ModelStatus, SceneCar } from './VirtualCars';

// The Live Racing page's 3D Virtual Circuit tab (docs/virtual-circuit.md): a circuit from its configuration
// (src/lib/virtualCircuit/circuits/) and Track Data's outline, built in the browser and drawn with React Three Fiber.
// Live when someone the user may watch is on that circuit (the page's own cars, handed over by LiveRacing through the
// live cars store, so there's no second poller), else a simulated demo, always labelled. A live session at a circuit
// with no configuration shows a message rather than another circuit. The scene is mounted only while the tab is
// shown, so switching tabs gives its GPU memory back.

const VirtualCircuitScene = dynamic(() => import('./VirtualCircuitScene'), { ssr: false, loading: () => <SceneLoading /> });
const MemoScene = memo(function MemoScene(props: VirtualCircuitSceneProps) {
  return <VirtualCircuitScene {...props} />;
});

type Source = 'auto' | 'live' | 'demo';
type Settings = {
  circuit: string;
  camera: CameraKind;
  quality: GraphicsQuality;
  labels: boolean;
  environment: boolean;
  timeOfDay: number;
  weather: WeatherPreset;
  source: Source;
  diagnostics: boolean;
  speed: number;
};
const DEFAULTS: Settings = {
  circuit: VIRTUAL_CIRCUITS[0].id,
  camera: 'overview',
  quality: 'medium',
  labels: true,
  environment: true,
  timeOfDay: 15,
  weather: 'live',
  source: 'auto',
  diagnostics: false,
  speed: 1,
};
const SETTINGS_KEY = 'virtualCircuit.settings';
const SPEEDS = [0.25, 0.5, 1, 2, 4];
const SELECT = 'rounded-md border border-border bg-background px-2 py-1 text-foreground';
const BUTTON = 'inline-flex items-center justify-center rounded-md border border-border p-1.5 text-foreground hover:bg-muted';

function readSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<Settings> | null;
    if (!saved || typeof saved !== 'object') return DEFAULTS;
    return {
      circuit: typeof saved.circuit === 'string' && circuitById(saved.circuit) ? saved.circuit : DEFAULTS.circuit,
      camera: CAMERA_KINDS.includes(saved.camera as CameraKind) ? (saved.camera as CameraKind) : DEFAULTS.camera,
      quality: GRAPHICS_QUALITIES.includes(saved.quality as GraphicsQuality) ? (saved.quality as GraphicsQuality) : DEFAULTS.quality,
      labels: typeof saved.labels === 'boolean' ? saved.labels : DEFAULTS.labels,
      environment: typeof saved.environment === 'boolean' ? saved.environment : DEFAULTS.environment,
      timeOfDay: typeof saved.timeOfDay === 'number' && saved.timeOfDay >= 5 && saved.timeOfDay <= 21 ? saved.timeOfDay : DEFAULTS.timeOfDay,
      weather: WEATHER_PRESETS.includes(saved.weather as WeatherPreset) ? (saved.weather as WeatherPreset) : DEFAULTS.weather,
      source: saved.source === 'live' || saved.source === 'demo' || saved.source === 'auto' ? saved.source : DEFAULTS.source,
      diagnostics: typeof saved.diagnostics === 'boolean' ? saved.diagnostics : DEFAULTS.diagnostics,
      speed: SPEEDS.includes(saved.speed as number) ? (saved.speed as number) : DEFAULTS.speed,
    };
  } catch {
    return DEFAULTS;
  }
}

const noTracks: LiveTrackCars[] = [];

export default function VirtualCircuitTab({ store, preview }: { store: LiveCarsStore; preview?: VirtualCircuitConfig }) {
  const { t, fmt } = useLanguage();
  const tv = t.virtualCircuit;
  const [settings, setSettings] = useState<Settings>(preview ? { ...DEFAULTS, quality: 'high', source: 'demo' } : DEFAULTS);
  const inStudio = !!preview;
  const [haze, setHaze] = useState(false);
  const [loadedSettings, setLoadedSettings] = useState(false);
  useEffect(() => {
    if (inStudio) return;
    // Read after mounting, as the server has no localStorage
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSettings(readSettings());
    setLoadedSettings(true);
  }, [inStudio]);
  useEffect(() => {
    if (!loadedSettings) return;
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // private browsing: kept for this visit only
    }
  }, [settings, loadedSettings]);
  const set = useCallback(<K extends keyof Settings>(key: K, value: Settings[K]) => setSettings((s) => ({ ...s, [key]: value })), []);

  const base = circuitById(settings.circuit) ?? VIRTUAL_CIRCUITS[0];
  const circuit = useCircuitBuild({ base, preview, quality: settings.quality, endpoints: LIVE_CIRCUIT_ENDPOINTS })!;
  const { config, outline, ready, build, broadcastCameras } = circuit;
  const [showBlender, setShowBlender] = useState(false);
  const environmentGlb = useCircuitEnvironment(inStudio && showBlender && settings.environment ? config.id : null, settings.quality);
  const [glbFailed, setGlbFailed] = useState(false);
  const [glbUrl, setGlbUrl] = useState(environmentGlb.url);
  if (environmentGlb.url !== glbUrl) {
    setGlbUrl(environmentGlb.url);
    setGlbFailed(false);
  }
  const onEnvironmentGlb = useCallback((ok: boolean) => setGlbFailed(!ok), []);

  // Live: the page's tracks. This circuit's when someone is on it, else another track's live session
  const tracks = useSyncExternalStore(store.subscribe, store.get, () => noTracks);
  const liveHere = tracks.find((tr) => tr.trackKey && circuitForTrackKey(tr.trackKey)?.id === config.id && tr.cars.some((c) => c.pct != null)) ?? null;
  const liveElsewhere = liveHere ? null : (tracks.find((tr) => tr.cars.some((c) => c.pct != null)) ?? null);
  // A live session at another circuit that has a layout (e.g. Lime Rock while Road Atlanta is picked) switches to it,
  // once per live track, so the picker can still be changed afterwards
  const followedLive = useRef<string | null>(null);
  const liveCircuit = circuitForTrackKey(liveElsewhere?.trackKey);
  const elsewhereCircuit = !inStudio && settings.source !== 'demo' ? circuitForTrackKey(liveElsewhere?.trackKey)?.id ?? null : null;
  useEffect(() => {
    // Only once the saved settings are read, or reading them would put the saved circuit back
    if (!loadedSettings || !elsewhereCircuit || followedLive.current === elsewhereCircuit) return;
    followedLive.current = elsewhereCircuit;
    set('circuit', elsewhereCircuit);
  }, [elsewhereCircuit, set, loadedSettings]);
  const mode: 'live' | 'demo' | 'elsewhere' | 'waiting' =
    settings.source === 'demo'
      ? 'demo'
      : liveHere
        ? 'live'
        : liveElsewhere
          ? 'elsewhere'
          : settings.source === 'live'
            ? 'waiting'
            : 'demo';

  // What the scene reads every frame for live cars: the newest list, without re-rendering the scene
  const liveCarsRef = useRef<LiveCarInput[]>([]);
  useEffect(() => {
    liveCarsRef.current = (liveHere?.cars ?? []).map((c) => ({ ...c.race, id: c.id, pct: c.pct, speed: c.speed, rate: c.rate, sampledAt: c.sampledAt, moving: c.moving, onPitRoad: !!c.onPitRoad }));
  }, [liveHere]);
  // The announcers' camera cue for the director, its cars resolved to this scene's ids: read by the scene every frame,
  // worked out again only when the cue or the cars change
  const [resolveCue] = useState(createCueResolver);
  const cueSource = useCallback(() => resolveCue(store.getCue(), liveCarsRef.current), [resolveCue, store]);
  // The sim's weather at this circuit while it's live (Sim weather), else the preset picked; kept the same object
  // while the readings don't change, as the page publishes every second
  const simWeather = mode === 'live' ? liveHere?.weather ?? null : null;
  const simWeatherKey = simWeather ? JSON.stringify([simWeather.precipitation, simWeather.wetness, simWeather.skies, simWeather.windSpeed, simWeather.windDir, simWeather.declaredWet]) : '';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const weather = useMemo(() => weatherFor(settings.weather, simWeather), [settings.weather, simWeatherKey]);
  const liveIds = (liveHere?.cars ?? []).map((c) => `${c.id}|${c.race?.number ?? ''}|${c.label}|${c.color}|${c.carKey ?? ''}|${c.carName ?? ''}|${c.dim ? 1 : 0}`).join(';');

  const field = useMemo(() => demoField(12), []);
  const profile = useMemo(() => (build ? speedProfile(build.racingLine) : null), [build]);
  const clockRef = useRef<DemoClock>({ seconds: 0, playing: true, speed: DEFAULTS.speed });
  const [playing, setPlaying] = useState(true);
  useEffect(() => {
    clockRef.current.speed = settings.speed;
  }, [settings.speed]);
  useEffect(() => {
    clockRef.current.playing = playing;
  }, [playing]);

  // Some of the simulated field stops in the pit lane now and then, so pit road can be seen without a live session
  const pits = useMemo(() => (build?.pit && profile ? demoPitStops(build.racingLine, build.pit, profile) : null), [build, profile]);
  const motion = useMemo<MotionSource | null>(() => (mode === 'demo' ? (profile ? { kind: 'demo', profile, field, pits } : null) : { kind: 'live' }), [mode, profile, field, pits]);

  const sceneCars = useMemo<SceneCar[]>(() => {
    if (mode === 'demo') return field.map((c) => ({ id: c.id, number: String(c.number), label: `#${c.number} ${c.name}`, color: c.color, carKey: c.carKey, carName: c.carName }));
    if (mode !== 'live') return [];
    return (liveHere?.cars ?? []).map((c) => ({ id: c.id, number: c.race?.number, label: c.label, color: c.color, carKey: c.carKey ?? null, carName: c.carName ?? null, dim: c.dim }));
    // liveIds is what the list depends on: positions alone don't rebuild the cars
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, field, liveIds]);

  const [selected, setSelected] = useState<string>('');
  const selectedId = sceneCars.some((c) => c.id === selected) ? selected : null;
  const [leader, setLeader] = useState<string | null>(null);
  const [programme, setProgramme] = useState<Programme | null>(null);
  const sessions = mode === 'live' ? new Set(liveHere?.cars.map(car => car.race?.session).filter(Boolean)) : [];
  const replaySource = `${config.id}:${mode}:${Array.from(sessions).sort().join(',')}`;
  const replay = useMemo(() => new InstantReplay(replaySource), [replaySource]);
  const replayState = useSyncExternalStore(replay.subscribe, replay.snapshot, replay.snapshot);
  const replaying = replayState === 'playing';

  // Diagnostics: written by the scene, read by the panel twice a second
  const stats = useRef<SceneStats | null>(null);
  const models = useRef(new Map<string, ModelStatus>());
  const onStats = useCallback((s: SceneStats) => {
    stats.current = s;
  }, []);
  const onModelStatus = useCallback((id: string, status: ModelStatus) => {
    models.current.set(id, status);
  }, []);

  // Cars that left (or a switch between live and demo) no longer count in the diagnostics
  useEffect(() => {
    const ids = new Set(sceneCars.map((c) => c.id));
    for (const id of [...models.current.keys()]) if (!ids.has(id)) models.current.delete(id);
  }, [sceneCars]);

  const [resetToken, setResetToken] = useState(0);
  const [contextLost, setContextLost] = useState(false);
  const [canvasKey, setCanvasKey] = useState(0);
  const onContextLost = useCallback(() => setContextLost(true), []);
  const [webgl, setWebgl] = useState<boolean | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWebgl(webglAvailable());
  }, []);

  const frame = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === frame.current && !!frame.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void frame.current?.requestFullscreen?.().catch(() => undefined);
  };

  const showScene = webgl && build && motion && (mode === 'live' || mode === 'demo' || mode === 'waiting') && !contextLost;
  const leaderCar = sceneCars.find((c) => c.id === leader);

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-xl font-bold text-foreground">{tv.title}</h2>
        <p className="text-sm text-muted-foreground">{tv.intro}</p>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-3 text-sm">
        {inStudio && <label><input type="checkbox" checked={haze} onChange={event => setHaze(event.target.checked)} /> Hazy sky preview</label>}
        <Field label={tv.circuit}>
          {/* In Track Studio the circuit is the one picked in its Circuit box above, so it's only named here */}
          {inStudio ? (
            <span className="block py-1.5 font-semibold text-foreground">{config.name}</span>
          ) : (
            <select className={SELECT} value={config.id} onChange={(e) => set('circuit', e.target.value)}>
              {VIRTUAL_CIRCUITS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={tv.source}>
          <select disabled={inStudio} className={SELECT} value={settings.source} onChange={(e) => set('source', e.target.value as Source)}>
            {(['auto', 'live', 'demo'] as Source[]).map((s) => (
              <option key={s} value={s}>
                {tv.sources[s]}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tv.camera}>
          <select className={SELECT} value={settings.camera} onChange={(e) => set('camera', e.target.value as CameraKind)}>
            {CAMERA_KINDS.map((k) => (
              <option key={k} value={k}>
                {tv.cameras[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tv.driver}>
          <select className={`${SELECT} max-w-[14rem]`} value={selectedId ?? ''} onChange={(e) => setSelected(e.target.value)}>
            <option value="">{leaderCar ? `${tv.leaderOrFirst} (${leaderCar.label})` : tv.leaderOrFirst}</option>
            {sceneCars.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tv.quality}>
          <select className={SELECT} value={settings.quality} onChange={(e) => {
              set('quality', e.target.value as GraphicsQuality);
              setContextLost(false);
            }}>
            {GRAPHICS_QUALITIES.map((q) => (
              <option key={q} value={q}>
                {tv.qualities[q]}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`${tv.timeOfDay} ${formatHour(settings.timeOfDay)}`}>
          <input
            type="range"
            min={5}
            max={21}
            step={0.25}
            value={settings.timeOfDay}
            onChange={(e) => set('timeOfDay', Number(e.target.value))}
            className="w-32 accent-primary"
            aria-label={tv.timeOfDay}
          />
        </Field>
        <Field label={tv.weather}>
          <select className={SELECT} value={settings.weather} onChange={(e) => set('weather', e.target.value as WeatherPreset)}>
            {WEATHER_PRESETS.map((w) => (
              <option key={w} value={w}>
                {tv.weathers[w]}
              </option>
            ))}
          </select>
        </Field>
        <label className="flex items-center gap-1.5 pb-1.5">
          <input type="checkbox" checked={settings.labels} onChange={(e) => set('labels', e.target.checked)} className="accent-primary" />
          {tv.labels}
        </label>
        <label className="flex items-center gap-1.5 pb-1.5">
          <input type="checkbox" checked={settings.environment} onChange={(e) => set('environment', e.target.checked)} className="accent-primary" />
          {tv.environment}
        </label>
        {inStudio && config.id === 'road-atlanta-full' && <label className="flex items-center gap-1.5 pb-1.5">
          <input type="checkbox" checked={showBlender} onChange={e => setShowBlender(e.target.checked)} />
          Overlay approved Blender reference (excluded from publication)
        </label>}
        {showScene && mode !== 'waiting' && (
          <button type="button" className={`${BUTTON} mb-0.5 disabled:opacity-50`} disabled={replayState === 'buffering'} aria-pressed={replaying}
            onClick={() => replaying ? replay.stop() : replay.start(selectedId ?? programme?.subject.id ?? leader)}>
            <RotateCcw size={15} aria-hidden /> {replaying ? tv.endReplay : tv.replay}
          </button>
        )}
        {mode === 'demo' && !replaying && (
          <div className="flex items-center gap-1.5 pb-0.5">
            <button type="button" className={BUTTON} onClick={() => setPlaying((p) => !p)} aria-label={playing ? tv.pause : tv.play} title={playing ? tv.pause : tv.play}>
              {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
            </button>
            <select className={SELECT} aria-label={tv.speed} title={tv.speed} value={settings.speed} onChange={(e) => set('speed', Number(e.target.value))}>
              {SPEEDS.map((s) => (
                <option key={s} value={s}>
                  {s}×
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="ml-auto flex items-center gap-1.5 pb-0.5">
          <button type="button" className={BUTTON} onClick={() => setResetToken((n) => n + 1)} title={tv.resetCamera} aria-label={tv.resetCamera}>
            <RotateCcw size={16} aria-hidden />
          </button>
          <button
            type="button"
            className={`${BUTTON} ${settings.diagnostics ? 'bg-primary text-primary-foreground' : ''}`}
            onClick={() => set('diagnostics', !settings.diagnostics)}
            title={tv.diagnostics}
            aria-label={tv.diagnostics}
            aria-pressed={settings.diagnostics}
          >
            <Activity size={16} aria-hidden />
          </button>
          <button type="button" className={BUTTON} onClick={toggleFullscreen} title={fullscreen ? tv.exitFullscreen : tv.fullscreen} aria-label={fullscreen ? tv.exitFullscreen : tv.fullscreen}>
            {fullscreen ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}
          </button>
        </div>
      </div>

      <div ref={frame} className="relative h-[68vh] min-h-[420px] overflow-hidden rounded-lg border border-border bg-[#0b0f14]" data-no-track>
        {webgl === false ? (
          <Message text={tv.noWebgl} />
        ) : outline.status === 'error' ? (
          <Message text={tv.loadFailed} action={tv.retry} onAction={circuit.retry} />
        ) : outline.status === 'none' ? (
          <Message text={tv.noOutline} />
        ) : mode === 'elsewhere' && liveElsewhere && liveCircuit ? (
          // The live circuit has a layout of its own, but another was picked
          <Message
            text={fmt(tv.liveAtOtherCircuit, { track: liveElsewhere.trackName })}
            action={fmt(tv.showLiveCircuit, { track: liveCircuit.name })}
            onAction={() => set('circuit', liveCircuit.id)}
          />
        ) : mode === 'elsewhere' && liveElsewhere ? (
          <Message
            text={fmt(tv.liveElsewhere, { track: liveElsewhere.trackName })}
            detail={fmt(tv.liveElsewhereHint, { circuit: config.name })}
            action={tv.sources.demo}
            onAction={() => set('source', 'demo')}
          />
        ) : contextLost ? (
          <Message
            text={tv.contextLost}
            action={tv.retry}
            onAction={() => {
              setContextLost(false);
              setCanvasKey((n) => n + 1);
            }}
          />
        ) : !build || !motion ? (
          <SceneLoading text={tv.loading} />
        ) : null}
        {showScene && (
          <MemoScene
            replay={replay}
            onProgramme={setProgramme}
            key={canvasKey}
            build={build}
            quality={settings.quality}
            cars={sceneCars}
            motion={motion}
            liveCarsRef={liveCarsRef}
            clockRef={clockRef}
            camera={replaying ? 'cinematic' : settings.camera}
            selectedId={selectedId}
            resetToken={resetToken * 2 + Number(replaying)}
            labels={settings.labels}
            environment={settings.environment}
            environmentGlbUrl={settings.environment ? environmentGlb.url : null}
            onEnvironmentGlb={onEnvironmentGlb}
            timeOfDay={settings.timeOfDay}
            haze={haze}
            weather={weather}
            broadcastCameras={broadcastCameras}
            onStats={onStats}
            onModelStatus={onModelStatus}
            onLeader={setLeader}
            onContextLost={onContextLost}
            cueSource={mode === 'live' ? cueSource : undefined}
          />
        )}
        {showScene && (
          <div className="pointer-events-none absolute left-3 top-3 flex max-w-[calc(100%-1.5rem)] flex-col items-start gap-1.5">
            {replaying && <span className="rounded bg-red-600 px-3 py-1 text-xs font-black uppercase italic tracking-widest text-white">{tv.replay} · 0.5×</span>}
            {mode === 'demo' ? (
              <span className="rounded bg-amber-500/95 px-2 py-1 text-xs font-bold tracking-wide text-black">{tv.simulatedBanner}</span>
            ) : replaying ? null : mode === 'live' ? (
              <span className="rounded bg-red-600/95 px-2 py-1 text-xs font-bold tracking-wide text-white">{tv.liveBanner}</span>
            ) : (
              <span className="rounded bg-slate-800/90 px-2 py-1 text-xs text-white">{tv.diag.waiting}</span>
            )}
            {mode === 'demo' && settings.source === 'auto' && <span className="rounded bg-black/60 px-2 py-1 text-xs text-white">{fmt(tv.noLiveHere, { circuit: config.name })}</span>}
            <span className="rounded bg-black/55 px-2 py-0.5 text-[11px] text-white/85">{tv.provisionalNote}</span>
            {environmentGlb.draft && !glbFailed && (
              <span className="rounded bg-black/55 px-2 py-0.5 text-[11px] text-white/85">{tv.draftEnvironment}</span>
            )}
            {environmentGlb.draft && glbFailed && (
              <span className="rounded bg-black/55 px-2 py-0.5 text-[11px] text-white/85">{tv.environmentFallback}</span>
            )}
            {weather.wetness > 0 && (
              <span className="rounded bg-sky-900/80 px-2 py-0.5 text-[11px] text-white/90">
                {weather.source === 'sim' ? tv.weatherSimNote : tv.weatherPresetNote}
              </span>
            )}
          </div>
        )}
        {showScene && build.terrain.landscape && <span className="pointer-events-none absolute bottom-0 right-0 bg-black/60 px-2 py-0.5 text-[10px] text-white">{build.terrain.landscape.source.credit}</span>}
        {showScene && !replaying && settings.camera === 'director' && programme && !settings.diagnostics && (
          <BroadcastGraphics programme={programme} cars={sceneCars} circuit={config.name} />
        )}
        {showScene && settings.diagnostics && build && (
          <Diagnostics build={build} config={config} statsRef={stats} modelsRef={models} carCount={sceneCars.length} mode={mode} lengthFeet={ready?.lengthFeet ?? null} />
        )}
      </div>
    </div>
  );
}

function BroadcastGraphics({ programme, cars, circuit }: { programme: Programme; cars: SceneCar[]; circuit: string }) {
  const { t, fmt } = useLanguage();
  const units = useUnits();
  const { subject, shot, order } = programme;
  const field = new Map(cars.map(car => [car.id, car]));
  const focus = field.get(subject.id);
  if (!focus) return null;
  const standings = order.filter(entry => entry.position && field.has(entry.id)).slice(0, 6);
  return <div className="pointer-events-none absolute inset-0 text-white tabular-nums">
    <div className="absolute right-[3%] top-[5%] hidden overflow-hidden rounded-md bg-slate-950/90 shadow-xl md:block">
      <div className="border-b-2 border-red-500 px-3 py-1.5 text-xs font-black italic tracking-wider">RACINGCOACH <span className="text-red-400">TV</span></div>
      {standings.map(entry => <div key={entry.id} className={`flex items-center gap-2 border-b border-white/10 px-3 py-1 text-xs font-bold ${entry.id === subject.id ? 'bg-white text-slate-950' : ''}`}>
        <span className="w-5 text-right">{entry.position}</span><span className="h-4 w-1" style={{ backgroundColor: field.get(entry.id)?.color }} />{field.get(entry.id)?.label}
      </div>)}
    </div>
    <div className="absolute bottom-[6%] left-[3%] max-w-[94%] overflow-hidden rounded-md bg-slate-950/90 shadow-xl">
      <div className="flex items-center gap-3 bg-slate-800/95 pr-3 text-[10px] font-bold uppercase tracking-wider"><span className="bg-red-600 px-3 py-1">{t.virtualCircuit.cameras[shot]}</span><span className="truncate">{circuit}</span></div>
      <div className="flex items-center gap-3 border-l-4 px-3 py-2" style={{ borderColor: focus.color }}>
        {!!subject.position && <b className="text-xl italic">P{subject.position}</b>}
        <div className="min-w-0"><strong className="block truncate text-lg leading-tight">{focus.label}</strong><span className="block truncate text-xs text-slate-300">{focus.carName}</span></div>
        <div className="shrink-0 border-l border-white/20 pl-3 text-sm font-semibold">
          {subject.measuredSpeed && <div>{formatSpeed(subject.speed, units, 0)}</div>}
          {subject.lap != null && subject.lap > 0 && <div>{fmt(t.liveRacing.lap, { n: subject.lap })}</div>}
        </div>
      </div>
      <div className="h-1 bg-white/20"><div className="h-full bg-red-500 transition-[width] duration-200" style={{ width: `${100 * subject.pct}%` }} /></div>
    </div>
  </div>;
}

const formatHour = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      <span>{label}</span>
      <span className="text-sm text-foreground">{children}</span>
    </label>
  );
}

function SceneLoading({ text }: { text?: string }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <div className="flex items-center gap-3 text-sm text-white/80">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden />
        {text}
      </div>
    </div>
  );
}

function Message({ text, detail, action, onAction }: { text: string; detail?: string; action?: string; onAction?: () => void }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-6">
      <div className="max-w-md space-y-3 text-center text-sm text-white/90">
        <p>{text}</p>
        {detail && <p className="text-white/70">{detail}</p>}
        {action && onAction && (
          <button type="button" onClick={onAction} className="rounded-md bg-primary px-3 py-1.5 font-semibold text-primary-foreground hover:opacity-90">
            {action}
          </button>
        )}
      </div>
    </div>
  );
}

// Everything the scene measures and where its data came from, refreshed twice a second
function Diagnostics({
  build,
  config,
  statsRef,
  modelsRef,
  carCount,
  mode,
  lengthFeet,
}: {
  build: CircuitBuild;
  config: VirtualCircuitConfig;
  statsRef: React.RefObject<SceneStats | null>;
  modelsRef: React.RefObject<Map<string, ModelStatus>>;
  carCount: number;
  mode: 'live' | 'demo' | 'waiting' | 'elsewhere';
  lengthFeet: number | null;
}) {
  const { t, fmt } = useLanguage();
  const units = useUnits();
  const d = t.virtualCircuit.diag;
  const [snapshot, setSnapshot] = useState<{ s: SceneStats | null; loaded: number; generic: number }>({ s: null, loaded: 0, generic: 0 });
  useEffect(() => {
    const timer = window.setInterval(() => {
      const statuses = [...modelsRef.current.values()];
      setSnapshot({ s: statsRef.current, loaded: statuses.filter((v) => v === 'model').length, generic: statuses.filter((v) => v === 'generic').length });
    }, 500);
    return () => window.clearInterval(timer);
  }, [statsRef, modelsRef]);
  const { s, loaded, generic } = snapshot;
  const meters = (m: number) => (units === 'metric' ? `${Math.round(m).toLocaleString()} m` : `${Math.round(m / 0.3048).toLocaleString()} ft`);
  const provenance = (p: string) => (p === 'measured' ? d.measured : p === 'provisional' ? d.provisional : p === 'decorative' ? d.decorative : d.none);
  const elevationRange = build.line.bounds.maxZ - build.line.bounds.minZ;
  const rows: [string, string][] = [
    [d.fps, s ? s.fps.toFixed(0) : '…'],
    [d.frameMs, s ? `${s.frameMs.toFixed(1)} ms` : '…'],
    [d.cars, `${s?.carsOnTrack ?? 0} / ${carCount}`],
    [d.triangles, s ? s.triangles.toLocaleString() : '…'],
    [d.drawCalls, s ? String(s.drawCalls) : '…'],
    [d.geometries, s ? String(s.geometries) : '…'],
    [d.textures, s ? String(s.textures) : '…'],
    [d.pixelRatio, s ? s.pixelRatio.toFixed(2) : '…'],
    [d.camera, t.virtualCircuit.cameras[(s?.cameraLabel ?? 'overview') as CameraKind] ?? ''],
    [d.build, `${build.stats.buildMs.toFixed(0)} ms, ${build.stats.triangles.toLocaleString()} ▲`],
    [d.trackGeometry, `${provenance(build.provenance.geometry)} · ${fmt(d.samples, { n: build.stats.samples, corners: build.corners.length })}`],
    [d.trackSource, fmt(d.trackDataSource, { points: build.line.points.length, length: meters(lengthFeet ? lengthFeet * 0.3048 : build.line.length) })],
    [d.elevationSource, build.provenance.elevation === 'none' ? d.none : fmt(d.iracingAlt, { range: meters(elevationRange) })],
    [d.terrain, build.terrain.landscape ? elevationName(build.terrain.landscape.source) : d[config.terrain.mode]],
    [d.layout, `${provenance(build.provenance.curbs)} / ${provenance(build.provenance.objects)}`],
    [d.assets, `${fmt(d.models, { loaded, total: carCount, generic })}${generic ? ` (${t.virtualCircuit.genericCar})` : ''}`],
    [d.telemetry, mode === 'live' ? fmt(d.connected, { n: carCount }) : mode === 'demo' ? d.simulated : d.waiting],
    [d.interpolation, mode === 'demo' ? d.demoProfile : d.lapPosition],
  ];
  if (build.skipped.length) rows.push(['', fmt(d.skipped, { n: build.skipped.length })]);
  return (
    <div className="absolute bottom-3 right-3 max-h-[calc(100%-1.5rem)] w-[22rem] max-w-[calc(100%-1.5rem)] overflow-auto rounded-md bg-black/75 p-3 text-[11px] leading-snug text-white/90 backdrop-blur-sm">
      <p className="mb-1.5 font-semibold text-white">{t.virtualCircuit.diagnostics}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {rows.map(([k, v], i) => (
          <div key={i} className="contents">
            <dt className="text-white/60">{k}</dt>
            <dd className="text-right tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

