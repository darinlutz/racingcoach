'use client';

import { useEffect, useRef, useState } from 'react';
import type { Group, Mesh } from 'three';
import { acquireModel, releaseModel } from '@/components/car3d/threeModels';

// Circuit Factory draft GLB in the three.js (Y-up) frame, the same mapping Blender's glTF export uses for the measured
// ENU centerline. Road meshes stay hidden so Track Data's TrackMeshes remain the driven surface. On load failure the
// parent keeps EnvironmentAssets primitives.

const ROAD_MESH = /racing surface|edge stripe|raised kerb|pit lane/i;

export default function CircuitEnvironmentGlb({
  url,
  shadows,
  onStatus,
}: {
  url: string;
  shadows: boolean;
  onStatus: (ok: boolean) => void;
}) {
  const [root, setRoot] = useState<Group | null>(null);
  const onStatusRef = useRef(onStatus);
  useEffect(() => {
    onStatusRef.current = onStatus;
  }, [onStatus]);
  useEffect(() => {
    let live = true;
    acquireModel(url)
      .then((scene) => {
        if (!live) {
          releaseModel(url);
          return;
        }
        scene.traverse((object) => {
          const mesh = object as Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = shadows;
          mesh.receiveShadow = shadows;
          if (ROAD_MESH.test(mesh.name)) mesh.visible = false;
        });
        setRoot(scene);
        onStatusRef.current(true);
      })
      .catch(() => {
        if (live) {
          setRoot(null);
          onStatusRef.current(false);
        }
      });
    return () => {
      live = false;
      setRoot(null);
      releaseModel(url);
    };
  }, [url, shadows]);
  if (!root) return null;
  return <primitive object={root} />;
}
