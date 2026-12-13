import type { Vec3 } from './centerline.ts';
import type { PlacedObject } from './generate.ts';
import type { GraphicsQuality } from './types.ts';

type Detail = { at: Vec3; size: Vec3; color: string };

export function venueDetails({ asset, size }: Pick<PlacedObject, 'asset' | 'size'>, quality: GraphicsQuality) {
  const parts: Detail[] = [];
  if (quality === 'low') return parts;
  const [length, depth, height] = size;
  const front = depth / 2;
  const steel = '#a4b0ba';
  const fascia = '#bd2431';
  const fine = quality === 'high' || quality === 'ultra';
  function box(at: Vec3, size: Vec3, color: string) {
    parts.push({ at, size, color });
  }
  if (asset === 'grandstand') {
    const sections = Math.max(2, Math.round(length / 14));
    const tread = depth * 0.75 / 8;
    const rise = height * 0.7 / 8;
    box([0, depth * 0.45, height + 0.15], [length + 2, 0.14, 0.65], fascia);
    for (let aisle = 1; aisle < sections; aisle++) {
      const along = length * (aisle / sections - 0.5);
      for (let row = 0; row < 8; row++) {
        const edge = front - 1 - row * tread;
        const top = (row + 1) * rise;
        box([along, edge - tread / 2, top], [1.4, tread, 0.08], '#d6d3ca');
        box([along, edge + 0.02, top - rise / 2], [1.4, 0.07, rise], '#aaa8a0');
        if (fine) box([along, edge - 0.06, top + 0.05], [1.4, 0.12, 0.03], '#f5bd44');
      }
    }
    for (let post = 0; post <= sections * 4; post++) {
      box([length * (post / (sections * 4) - 0.5), front - 1, rise + 0.5], [0.08, 0.08, 1], steel);
    }
    for (const offset of [0.5, 1]) box([0, front - 1, rise + offset], [length, 0.08, 0.08], steel);
  } else if (asset === 'pitBuilding' || asset === 'garageRow') {
    const pit = asset === 'pitBuilding';
    const bays = Math.max(pit ? 4 : 3, Math.round(length / (pit ? 8 : 7)));
    const pitch = length / bays;
    const width = pitch * (pit ? 0.7 : 0.78);
    const opening = height * (pit ? 0.42 : 0.7);
    for (let bay = 0; bay < bays; bay++) {
      const center = pitch * (bay + 0.5) - length / 2;
      box([center, front + 0.12, opening], [width + 0.25, 0.25, 0.18], fascia);
      for (const side of [-1, 1]) {
        box([center + side * width / 2, front + 0.09, opening / 2], [0.14, 0.2, opening], steel);
      }
      if (fine) {
        for (let slat = 1; slat < 9; slat++) {
          box([center, front + 0.11, opening * slat / 9], [width, 0.04, 0.045], '#636e78');
        }
      }
      if (pit) {
        for (const offset of [-0.25, 0.25]) {
          box([center + pitch * offset, depth * 0.375, height * 0.725], [0.14, 0.16, height * 0.35], steel);
          box([center + pitch * offset, front + 0.5, height * 0.55 + 0.55], [0.08, 0.08, 1.1], steel);
        }
      }
    }
    if (pit) {
      box([0, front + 0.25, height * 0.55], [length, 0.7, 0.16], '#deded9');
      for (const offset of [0.55, 1.1]) box([0, front + 0.5, height * 0.55 + offset], [length, 0.08, 0.08], steel);
    }
  }
  return parts;
}
