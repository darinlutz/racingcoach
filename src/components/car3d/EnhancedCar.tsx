'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { EnhancedAsset } from '@/lib/carEnhancement/contracts';
import { availableLods, type CarLod } from '@/lib/carEnhancement/lod';
import { createEnhancedInstance, type EnhancedMotion } from './enhancedRuntime';
import { acquireModel, releaseModel } from './threeModels';

type Instance = ReturnType<typeof createEnhancedInstance>;
type Display = { instance: Instance; url: string };
export type CarFrame = EnhancedMotion & { lod: CarLod; visible: boolean };

// Keep the previous model on screen until the replacement is ready. One lease per mounted
// instance and at most one pending request, even during fast camera changes.
export default function EnhancedCar({ asset, color, repaint, frame, shadows, pending, fallback, onLoaded, wheels }: {
  asset: EnhancedAsset;
  color?: string;
  // Swap a textured body's colour for `color` (bodyHue.ts): the session has more than one car of this model
  repaint?: boolean;
  frame?: React.RefObject<CarFrame>;
  shadows: boolean;
  pending?: ReactNode;
  fallback: ReactNode;
  onLoaded?: () => void;
  wheels?: (root: THREE.Object3D) => ReactNode;
}) {
  const invalidate = useThree(state => state.invalidate);
  const [display, setDisplay] = useState<Display | null>(null);
  const [failed, setFailed] = useState(false);
  const request = useRef<((lod: CarLod) => void) | null>(null);
  const visibleGroup = useRef<THREE.Group>(null);
  const loaded = useRef(onLoaded);
  useEffect(() => { loaded.current = onLoaded; }, [onLoaded]);
  useEffect(() => {
    let live = true;
    let busy = false;
    let desired: CarLod | undefined;
    let current: Display | undefined;
    const missing = new Set<string>();
    const release = (item?: Display) => {
      if (!item) return;
      item.instance.dispose();
      releaseModel(item.url);
    };
    async function load() {
      busy = true;
      while (live && desired) {
        const level = availableLods(asset, desired).find(key => !missing.has(asset.urls[key]!));
        if (!level) {
          if (!current) setFailed(true);
          break;
        }
        const url = asset.urls[level]!;
        if (current?.url === url) break;
        try {
          const scene = await acquireModel(url);
          if (!live) {
            releaseModel(url);
            return;
          }
          const detailed = level === 'high' || level === 'ultra';
          const instance = createEnhancedInstance(scene, asset, color, { blur: detailed, bloom: level === 'ultra', repaint });
          instance.root.traverse(node => {
            if (node instanceof THREE.Mesh) node.castShadow = shadows && !node.material.transparent;
          });
          if (current) Object.assign(instance.phase, current.instance.phase);
          if (frame) instance.update({ ...frame.current, distance: 0, delta: 0 });
          release(current);
          current = { instance, url };
          setFailed(false);
          setDisplay(current);
          loaded.current?.();
          invalidate();
        } catch (error) {
          missing.add(url);
          releaseModel(url);
          console.warn('Enhanced car variant unavailable', error);
        }
      }
      busy = false;
    }
    request.current = lod => {
      if (desired === lod) return;
      desired = lod;
      if (!busy) void load();
    };
    if (!frame) request.current('high');
    return () => {
      live = false;
      request.current = null;
      release(current);
    };
  }, [asset, color, repaint, frame, shadows, invalidate]);
  useFrame(() => {
    if (!frame) return;
    if (frame.current.visible || display) request.current?.(frame.current.lod);
    if (display) {
      if (visibleGroup.current) visibleGroup.current.visible = frame.current.visible;
      display.instance.update(frame.current);
    }
  }, -0.6);
  if (failed) return fallback;
  if (!display) return pending;
  return <group ref={visibleGroup}>
    <primitive object={display.instance.root} />
    {!display.instance.rigged && wheels?.(display.instance.root)}
  </group>;
}
