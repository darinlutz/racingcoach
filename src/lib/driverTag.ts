import type { Bounds, Vec3 } from './carModels/matrix';

export type ScreenBox = { left: number; right: number; top: number; bottom: number };
export const TAG_HEIGHT = 16;
export const TAG_MAX_WIDTH = 44;
// Three's non-attenuated sprites still scale with the camera projection.
export function tagSpriteScale(viewHeight: number, projectionY: number, width: number): [number, number, number] {
  const unitsPerPixel = 2 / (viewHeight * projectionY);
  return [width * unitsPerPixel, TAG_HEIGHT * unitsPerPixel, 1];
}

const generic: Bounds = { min: [-2.5, -1.1, 0], max: [2.5, 1.1, 1.5] };

// Project the whole car, including its far end in overhead and chase views.
// Keep the fallback car covered while a custom model loads.
export function carScreenBox(bounds: Bounds | undefined, project: (point: Vec3) => number[]): ScreenBox | null {
  const { min, max } = bounds ?? generic;
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  let visible = false;
  for (const x of [Math.min(min[0], generic.min[0]), Math.max(max[0], generic.max[0])]) {
    for (const y of [Math.min(min[1], generic.min[1]), Math.max(max[1], generic.max[1])]) {
      for (const z of [Math.min(min[2], 0), Math.max(max[2], generic.max[2])]) {
        const [px, py, depth] = project([x, y, z]);
        if (depth < -1 || depth > 1) continue;
        visible = true;
        box.left = Math.min(box.left, px);
        box.right = Math.max(box.right, px);
        box.top = Math.min(box.top, py);
        box.bottom = Math.max(box.bottom, py);
      }
    }
  }
  return visible ? box : null;
}

// CSS pixels, independent of camera FOV, display density and canvas size.
// Reserve all cars first, then the followed driver's tag, then the rest.
export function placeDriverTag(car: ScreenBox, width: number, occupied: ScreenBox[]): ScreenBox | null {
  const x = (car.left + car.right) / 2;
  const bottom = car.top - 4;
  const tag = { left: x - width / 2, right: x + width / 2, top: bottom - TAG_HEIGHT, bottom };
  if (tag.top < 0 || occupied.some(b => tag.left < b.right + 2 && tag.right > b.left - 2 &&
    tag.top < b.bottom + 2 && tag.bottom > b.top - 2)) return null;
  occupied.push(tag);
  return tag;
}
