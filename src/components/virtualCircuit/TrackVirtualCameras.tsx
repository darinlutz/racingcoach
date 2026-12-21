'use client';

import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useLanguage } from '@/components/LanguageProvider';
import { webglAvailable } from '@/components/car3d/threeModels';
import type { LiveCarInput } from '@/lib/virtualCircuit/carMotion';
import { InstantReplay } from '@/lib/virtualCircuit/instantReplay';
import { circuitForTrackKey } from '@/lib/virtualCircuit/registry';
import { weatherFor } from '@/lib/virtualCircuit/weather';
import { LIVE_CIRCUIT_ENDPOINTS, useCircuitBuild, type CircuitEndpoints } from './useCircuitBuild';
import { useVirtualCircuitCatalog } from './useVirtualCircuitCatalog';
import type { MotionSource, VirtualCircuitSceneProps } from './VirtualCircuitScene';

// The Cars & Tracks page's View 3D Track (TrackManagement.tsx): the 3D Camera Manager's four broadcast cameras
// (Cam 1-4) looking at the track's published 3D Virtual Circuit, each in its own small view, with no cars. A track
// without a published circuit, or whose circuit can't be built here (no exact outline, no WebGL), shows `fallback`:
// the camera preview over the elevated outline.

const VirtualCircuitScene = dynamic(() => import('./VirtualCircuitScene'), { ssr: false });
const MemoScene = memo(function MemoScene(props: VirtualCircuitSceneProps) {
  return <VirtualCircuitScene {...props} />;
});

const PUBLISHED_ONLY: CircuitEndpoints = { ...LIVE_CIRCUIT_ENDPOINTS, publishedOnly: true };
const LIVE: MotionSource = { kind: 'live' };
const NO_CARS = { current: [] as LiveCarInput[] };
const STILL_CLOCK = { current: { seconds: 0, playing: false, speed: 1 } };
const SUNNY = weatherFor('dry', null);
const CAMERAS = ['cam1', 'cam2', 'cam3', 'cam4'] as const;
const noop = () => undefined;

export default function TrackVirtualCameras({ trackKey, fallback }: { trackKey: string; fallback: ReactNode }) {
  const { t } = useLanguage();
  const catalogReady = useVirtualCircuitCatalog('/api/live/virtual-circuit-catalog');
  const base = catalogReady ? circuitForTrackKey(trackKey) : null;
  const circuit = useCircuitBuild({ base, quality: 'low', endpoints: PUBLISHED_ONLY });
  const [webgl, setWebgl] = useState<boolean | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser
    setWebgl(webglAvailable());
  }, []);
  const [lost, setLost] = useState(false);
  const onContextLost = useCallback(() => setLost(true), []);
  const replay = useMemo(() => new InstantReplay(`track-cameras:${trackKey}`), [trackKey]);

  if (!catalogReady || webgl === null || circuit === undefined) {
    return <p className="p-4 text-sm text-muted-foreground">{t.tracks.loading}</p>;
  }
  const unusable = !base || circuit === null || webgl === false || lost
    || circuit.outline.status === 'none' || circuit.outline.status === 'error';
  if (unusable) return <>{fallback}</>;
  const build = circuit.build;
  if (!build || circuit.broadcastCameras.length === 0) {
    return <p className="p-4 text-sm text-muted-foreground">{t.tracks.loading}</p>;
  }
  return (
    <div className="grid w-full max-w-2xl grid-cols-2 gap-1 overflow-hidden rounded-lg border border-border bg-black" data-testid="track-virtual-cameras">
      {CAMERAS.map((camera, index) => (
        <div key={camera} className="relative aspect-[4/3]">
          <MemoScene
            replay={replay}
            onProgramme={noop}
            build={build}
            quality="low"
            cars={[]}
            motion={LIVE}
            liveCarsRef={NO_CARS}
            clockRef={STILL_CLOCK}
            camera={camera}
            selectedId={null}
            resetToken={0}
            labels={false}
            environment
            carLights={false}
            timeOfDay={15}
            haze={false}
            weather={SUNNY}
            broadcastCameras={circuit.broadcastCameras}
            onStats={noop}
            onModelStatus={noop}
            onLeader={noop}
            onContextLost={onContextLost}
          />
          <span className="pointer-events-none absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-xs font-semibold text-white">
            Cam {index + 1}
          </span>
        </div>
      ))}
      {build.terrain.landscape && (
        <span className="col-span-2 bg-black/60 px-2 py-0.5 text-right text-[10px] text-white">{build.terrain.landscape.source.credit}</span>
      )}
    </div>
  );
}
