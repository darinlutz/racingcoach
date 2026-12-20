import type { EnhancedAsset } from './contracts.ts';

export const CAR_LODS = ['minimal', 'low', 'medium', 'high', 'ultra'] as const;
export type CarLod = typeof CAR_LODS[number];
export type CarQuality = 'automatic' | 'performance' | 'balanced' | 'high' | 'ultra';

const thresholds = [0, 28, 86, 210, 480];
export function selectCarLod(pixels: number, focused: boolean, visible: boolean, quality: CarQuality, previous?: CarLod, autoCap: CarLod = 'high'): CarLod {
  if (!visible) return 'minimal';
  const cap = quality === 'automatic' ? autoCap : quality === 'balanced' ? 'medium' : quality === 'performance' ? 'low' : quality;
  const size = focused ? Math.max(110, pixels * 1.5) : pixels;
  const last = previous ? CAR_LODS.indexOf(previous) : -1;
  let level = 0;
  for (let i = 1; i <= CAR_LODS.indexOf(cap); i++) {
    const factor = last < 0 ? 1 : last >= i ? 0.82 : 1.18;
    if (size >= thresholds[i] * factor) level = i;
  }
  return CAR_LODS[level];
}

// Try smaller variants first. Some imported revisions have only one (larger) variant.
export function availableLods(asset: EnhancedAsset, desired: CarLod) {
  const end = CAR_LODS.indexOf(desired) + 1;
  return [...CAR_LODS.slice(0, end).reverse(), ...CAR_LODS.slice(end)].filter(level => asset.urls[level]);
}

export function deviceCap(cores: number, memoryGB?: number): CarLod {
  if (cores <= 4 || (memoryGB ?? Infinity) <= 4) return 'low';
  return cores >= 10 && (memoryGB ?? 8) >= 8 ? 'ultra' : 'high';
}

// Wait for sustained headroom before stepping up. Ignore suspended tabs.
export function adaptiveCap(maximum: CarLod) {
  let level = CAR_LODS.indexOf(maximum);
  let frames = 0, seconds = 0, fast = 0;
  return (delta: number) => {
    if (delta > 0 && delta < 0.5) {
      frames++;
      seconds += delta;
      if (seconds >= 2) {
        const fps = frames / seconds;
        fast = fps >= 54 ? fast + 1 : 0;
        if (fps < 32) level = Math.max(0, level - 1);
        if (fast >= 3) {
          level = Math.min(CAR_LODS.indexOf(maximum), level + 1);
          fast = 0;
        }
        frames = seconds = 0;
      }
    }
    return CAR_LODS[level];
  };
}
