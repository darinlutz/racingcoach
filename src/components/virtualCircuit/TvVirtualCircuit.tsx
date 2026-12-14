'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useLanguage } from '@/components/LanguageProvider';
import { webglAvailable } from '@/components/car3d/threeModels';
import type { LiveWeather } from '@/lib/liveWeather';
import type { TvMapCar } from '@/lib/tvBroadcast';
import type { LiveCarInput } from '@/lib/virtualCircuit/carMotion';
import { InstantReplay } from '@/lib/virtualCircuit/instantReplay';
import { circuitForTrackKey } from '@/lib/virtualCircuit/registry';
import type { GraphicsQuality } from '@/lib/virtualCircuit/types';
import type { Programme } from '@/lib/virtualCircuit/visionDirector';
import { weatherFor } from '@/lib/virtualCircuit/weather';
import type { LiveCameraCue } from './liveCarsStore';
import { createCueResolver } from './sceneCue';
import { TV_CIRCUIT_ENDPOINTS, useCircuitBuild } from './useCircuitBuild';
import type { MotionSource, VirtualCircuitSceneProps } from './VirtualCircuitScene';
import type { SceneCar } from './VirtualCars';

// TV Broadcast Mode's 3D Virtual Circuit (docs/virtual-circuit.md, docs/tv-broadcast.md): the followed driver's track
// as the Live Racing page's 3D tab draws it, in the map's panel, with its director choosing every shot: the pit lane
// cameras while the followed driver is on pit road, the announcers' camera cue while it holds (useTvCommentary's
// cue), else its rotation. Nothing to pick on a TV, so no toolbar: Low quality by default for Fire TV, the sim's
// weather, labels and scenery on. At a track with no registered circuit, no exact outline, no WebGL, or when the
// graphics card resets, it shows `fallback` (the track map) instead, so the panel is never empty.

const VirtualCircuitScene = dynamic(() => import('./VirtualCircuitScene'), { ssr: false });
const MemoScene = memo(function MemoScene(props: VirtualCircuitSceneProps) {
  return <VirtualCircuitScene {...props} />;
});

const LIVE: MotionSource = { kind: 'live' };
const noop = () => undefined;

export default function TvVirtualCircuit({
  trackKey,
  cars,
  receivedAt,
  weather,
  getCue,
  quality = 'low',
  fallback,
}: {
  trackKey: string | null;
  cars: TvMapCar[];
  // When this page received the picture the cars came with (performance.now())
  receivedAt: number;
  weather: LiveWeather | null;
  // The announcers' camera cue of the line playing (useTvCommentary)
  getCue: () => LiveCameraCue | null;
  quality?: GraphicsQuality;
  fallback: ReactNode;
}) {
  const { t } = useLanguage();
  const base = circuitForTrackKey(trackKey) ?? null;
  const circuit = useCircuitBuild({ base, quality, endpoints: TV_CIRCUIT_ENDPOINTS });
  const [webgl, setWebgl] = useState<boolean | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser
    setWebgl(webglAvailable());
  }, []);
  const [lost, setLost] = useState(false);
  const onContextLost = useCallback(() => setLost(true), []);

  // The cars as the scene reads them every frame, moved on from when they were sampled
  const liveCarsRef = useRef<LiveCarInput[]>([]);
  useEffect(() => {
    liveCarsRef.current = cars.map((c) => ({
      ...c.race,
      id: c.id,
      pct: c.pct,
      speed: c.speed,
      rate: c.rate ?? null,
      sampledAt: receivedAt - c.ageMs,
      moving: c.moving,
      onPitRoad: !!c.onPitRoad,
    }));
  }, [cars, receivedAt]);
  const carsKey = cars.map((c) => `${c.id}|${c.race?.number ?? ''}|${c.label}|${c.color}|${c.carKey ?? ''}|${c.carName ?? ''}|${c.dim ? 1 : 0}`).join(';');
  const sceneCars = useMemo<SceneCar[]>(
    () => cars.map((c) => ({ id: c.id, number: c.race?.number, label: c.label, color: c.color, carKey: c.carKey ?? null, carName: c.carName ?? null, dim: c.dim })),
    // carsKey is what the list depends on: positions alone don't rebuild the cars
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [carsKey]
  );
  const [resolveCue] = useState(createCueResolver);
  const cueSource = useCallback(() => resolveCue(getCue(), liveCarsRef.current), [resolveCue, getCue]);
  const replay = useMemo(() => new InstantReplay(`tv:${base?.id ?? ''}`), [base?.id]);
  const [, setProgramme] = useState<Programme | null>(null);

  const w = weather;
  const weatherKey = w ? JSON.stringify([w.precipitation, w.wetness, w.skies, w.windSpeed, w.windDir, w.declaredWet]) : '';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sceneWeather = useMemo(() => weatherFor('live', w), [weatherKey]);

  const build = circuit?.build ?? null;
  if (!base || !circuit || webgl === false || lost || circuit.outline.status === 'none' || circuit.outline.status === 'error') return <>{fallback}</>;
  if (!build || webgl === null) return <>{fallback}</>;
  return (
    <div className="relative h-full w-full overflow-hidden rounded-xl bg-black" data-testid="tv-virtual-circuit">
      <MemoScene
        replay={replay}
        onProgramme={setProgramme}
        build={build}
        quality={quality}
        cars={sceneCars}
        motion={LIVE}
        liveCarsRef={liveCarsRef}
        clockRef={STILL_CLOCK}
        camera="director"
        selectedId={null}
        resetToken={0}
        labels
        environment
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
      <span className="pointer-events-none absolute left-3 top-3 rounded bg-black/60 px-3 py-1 text-[18px] text-white/90">{t.tv.virtualCircuitBadge}</span>
    </div>
  );
}

const STILL_CLOCK = { current: { seconds: 0, playing: false, speed: 1 } };
