'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useLanguage } from '@/components/LanguageProvider';
import { webglAvailable } from '@/components/car3d/threeModels';
import type { MapCar } from '@/components/LiveTrackMap';
import type { LiveWeather } from '@/lib/liveWeather';
import type { LiveCarInput } from '@/lib/virtualCircuit/carMotion';
import { InstantReplay } from '@/lib/virtualCircuit/instantReplay';
import { circuitForTrackKey } from '@/lib/virtualCircuit/registry';
import { useVirtualCircuitCatalog } from './useVirtualCircuitCatalog';
import type { Programme } from '@/lib/virtualCircuit/visionDirector';
import { weatherFor } from '@/lib/virtualCircuit/weather';
import type { LiveCameraCue } from './liveCarsStore';
import { createCueResolver } from './sceneCue';
import { LIVE_CIRCUIT_ENDPOINTS, useCircuitBuild } from './useCircuitBuild';
import { useCircuitEnvironment } from './useCircuitEnvironment';
import type { MotionSource, VirtualCircuitSceneProps } from './VirtualCircuitScene';
import type { SceneCar } from './VirtualCars';

// The Live Racing page's 3D map (docs/virtual-circuit.md): the track's 3D Virtual Circuit (its published Track Studio
// layout, else the registered one) with the page's own live cars on it and the director choosing every shot: the pit
// lane cameras while the followed driver is on pit road, the announcers' camera cue while it holds, else its rotation,
// which gives the 3D Camera Manager's cameras 1-4 a turn at least every couple of laps (visionDirector.ts). Mounted
// only while 3D is picked, so switching away gives its GPU memory back. A track without a circuit calls onMissing, and
// LiveRacing shows the track map instead (the registry isn't in the page's own bundle).

const VirtualCircuitScene = dynamic(() => import('./VirtualCircuitScene'), { ssr: false });
const MemoScene = memo(function MemoScene(props: VirtualCircuitSceneProps) {
  return <VirtualCircuitScene {...props} />;
});

const LIVE: MotionSource = { kind: 'live' };
const STILL_CLOCK = { current: { seconds: 0, playing: false, speed: 1 } };
const noop = () => undefined;

export default function LiveVirtualCircuit({
  trackKey,
  cars,
  weather,
  followId,
  getCue,
  onMissing,
}: {
  trackKey: string | null;
  cars: MapCar[];
  weather: LiveWeather | null;
  // The page's focused driver's car, whom the director follows
  followId: string | null;
  // The camera cue of the commentary line playing now
  getCue: () => LiveCameraCue | null;
  onMissing: (trackKey: string) => void;
}) {
  const { t } = useLanguage();
  const catalogReady = useVirtualCircuitCatalog('/api/live/virtual-circuit-catalog');
  const base = catalogReady ? circuitForTrackKey(trackKey) : null;
  const circuit = useCircuitBuild({ base, quality: 'medium', endpoints: LIVE_CIRCUIT_ENDPOINTS });
  const environmentGlb = useCircuitEnvironment(base?.id ?? null, 'medium');
  const [glbFailed, setGlbFailed] = useState(false);
  const [glbUrl, setGlbUrl] = useState(environmentGlb.url);
  if (environmentGlb.url !== glbUrl) {
    setGlbUrl(environmentGlb.url);
    setGlbFailed(false);
  }
  const onEnvironmentGlb = useCallback((ok: boolean) => setGlbFailed(!ok), []);
  // No circuit for the track, or no exact outline to build it on: the page shows the track map
  const missing = catalogReady && (!base || circuit?.outline.status === 'none');
  useEffect(() => {
    if (missing) onMissing(trackKey ?? '');
  }, [missing, trackKey, onMissing]);
  const [webgl, setWebgl] = useState<boolean | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser
    setWebgl(webglAvailable());
  }, []);
  const [lost, setLost] = useState(false);
  const onContextLost = useCallback(() => setLost(true), []);

  // What the scene reads every frame: the newest cars, without re-rendering the scene
  const liveCarsRef = useRef<LiveCarInput[]>([]);
  useEffect(() => {
    liveCarsRef.current = cars.map((c) => ({ ...c.race, id: c.id, pct: c.pct, speed: c.speed, rate: c.rate, sampledAt: c.sampledAt, moving: c.moving, onPitRoad: !!c.onPitRoad }));
  }, [cars]);
  const carsKey = cars.map((c) => `${c.id}|${c.race?.number ?? ''}|${c.label}|${c.color}|${c.carKey ?? ''}|${c.carName ?? ''}|${c.dim ? 1 : 0}`).join(';');
  const sceneCars = useMemo<SceneCar[]>(
    () => cars.map((c) => ({ id: c.id, number: c.race?.number, label: c.label, color: c.color, carKey: c.carKey ?? null, carName: c.carName ?? null, dim: c.dim })),
    // carsKey is what the list depends on: positions alone don't rebuild the cars
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [carsKey]
  );
  const selectedId = followId && sceneCars.some((c) => c.id === followId) ? followId : null;
  const [resolveCue] = useState(createCueResolver);
  const cueSource = useCallback(() => resolveCue(getCue(), liveCarsRef.current), [resolveCue, getCue]);
  const replay = useMemo(() => new InstantReplay(`live:${base?.id ?? ''}`), [base?.id]);
  const [, setProgramme] = useState<Programme | null>(null);

  const weatherKey = weather ? JSON.stringify([weather.precipitation, weather.wetness, weather.skies, weather.windSpeed, weather.windDir, weather.declaredWet]) : '';
  // Kept the same object while the readings don't change, as the page updates every second
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sceneWeather = useMemo(() => weatherFor('live', weather), [weatherKey]);

  const build = circuit?.build ?? null;
  const failed = circuit === null || webgl === false || lost || circuit?.outline.status === 'none' || circuit?.outline.status === 'error';
  if (failed || !circuit || !build || webgl === null) {
    return (
      <div className="absolute inset-0 grid place-items-center bg-[#0b0f14] p-6 text-center text-sm text-white/80" role="status" data-testid="live-virtual-circuit-status">
        {failed ? (webgl === false ? t.virtualCircuit.noWebgl : lost ? t.virtualCircuit.contextLost : t.virtualCircuit.noOutline) : t.common.loading}
      </div>
    );
  }
  return (
    <div className="absolute inset-0 overflow-hidden bg-black" data-testid="live-virtual-circuit" data-no-track>
      <MemoScene
        replay={replay}
        onProgramme={setProgramme}
        build={build}
        quality="medium"
        cars={sceneCars}
        motion={LIVE}
        liveCarsRef={liveCarsRef}
        clockRef={STILL_CLOCK}
        camera="director"
        selectedId={selectedId}
        resetToken={0}
        labels
        environment
        environmentGlbUrl={environmentGlb.url}
        onEnvironmentGlb={onEnvironmentGlb}
        timeOfDay={15}
        haze={false}
        weather={sceneWeather}
        broadcastCameras={circuit.broadcastCameras}
        onStats={noop}
        onModelStatus={noop}
        onLeader={noop}
        onContextLost={onContextLost}
        cueSource={cueSource}
      />
      {environmentGlb.draft && !glbFailed && (
        <span className="pointer-events-none absolute top-0 left-0 bg-black/60 px-2 py-0.5 text-[10px] text-white">{t.virtualCircuit.draftEnvironment}</span>
      )}
      {environmentGlb.draft && glbFailed && (
        <span className="pointer-events-none absolute top-0 left-0 bg-black/60 px-2 py-0.5 text-[10px] text-white">{t.virtualCircuit.environmentFallback}</span>
      )}
      {build.terrain.landscape && (
        <span className="pointer-events-none absolute bottom-0 right-0 bg-black/60 px-2 py-0.5 text-[10px] text-white">{build.terrain.landscape.source.credit}</span>
      )}
    </div>
  );
}
