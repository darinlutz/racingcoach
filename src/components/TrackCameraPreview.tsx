'use client';

import { useEffect, useMemo, useState } from 'react';
import CameraQuadPreview from '@/components/broadcastCameras/CameraQuadPreview';
import { useBroadcastCameras } from '@/components/useBroadcastCameras';
import { useLanguage } from '@/components/LanguageProvider';
import { heightRange, imageryTiles, outlineGeometry } from '@/lib/liveMap3d';
import { resolveCameras, resolvedCamera } from '@/lib/broadcastCameras/cameraRules';
import { useMapSettings } from '@/lib/satelliteImagery';
import type { MapTrack } from '@/lib/liveMapTrack';

export default function TrackCameraPreview({ trackKey }: { trackKey: string }) {
  const { t } = useLanguage();
  const [track, setTrack] = useState<MapTrack | null>(null);
  const [failed, setFailed] = useState(false);
  const cameras = useBroadcastCameras(trackKey);
  const settings = useMapSettings();
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/live/outline?key=${encodeURIComponent(trackKey)}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Track preview unavailable');
        const data = await response.json();
        if (data.track?.outline?.kind !== 'latlon') throw new Error('Exact outline unavailable');
        setTrack(data.track);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [trackKey]);
  const outline = track?.outline?.kind === 'latlon' ? track.outline : null;
  const geometry = useMemo(() => outline ? outlineGeometry(outline.points, outline.alts) : null, [outline]);
  const tiles = useMemo(() => outline && settings?.available ? imageryTiles(outline.points) : [], [outline, settings]);
  if (failed) return <p role="alert" className="p-4 text-sm text-muted-foreground">{t.broadcastCameras.previewFailed}</p>;
  if (!geometry) return <p className="p-4 text-sm text-muted-foreground">{t.tracks.loading}</p>;
  const heightScale = heightRange(geometry) > 0.5 ? 1 : 0;
  const resolved = resolveCameras(cameras).map((c) => ({
    number: c.number, source: c.source, dirty: false, camera: resolvedCamera(geometry, c, heightScale),
  }));
  return (
    <div className="relative aspect-[4/3] w-full max-w-2xl overflow-hidden rounded-lg border border-border bg-slate-800">
      <CameraQuadPreview geometry={geometry} tiles={tiles} imageryOpacity={0.75} areas={track?.areas ?? []}
        heightScale={heightScale} cameras={resolved} readOnly onError={() => setFailed(true)} />
    </div>
  );
}
