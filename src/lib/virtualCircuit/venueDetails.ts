import type { Vec3 } from './centerline.ts';
import type { PlacedObject } from './generate.ts';
import type { GraphicsQuality } from './types.ts';
import { mulberry32 } from './proceduralTextures.ts';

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
  if (asset === 'controlTower') {
    for (const side of [-1, 1]) {
      for (let floor = 1; floor <= 4; floor++) {
        const top = floor * height * 0.16;
        box([0, side * depth * 0.353, top], [length * 0.64, 0.14, height * 0.077], '#25394c');
        box([0, side * depth * 0.36, top - height * 0.04], [length * 0.68, 0.4, 0.13], steel);
        for (let post = -2; post <= 2; post++) box([post * length * 0.11, side * depth * 0.36, top], [0.08, 0.1, height * 0.08], steel);
      }
      box([0, side * front, height * 0.75], [length + 0.4, 0.3, 0.36], fascia);
      for (let post = -4; post <= 4; post++) box([post * length / 8, side * front, height * 0.85], [0.12, 0.15, height * 0.2], steel);
    }
    if (fine) box([0, 0, height + 1.8], [0.15, 0.15, 5], steel);
  } else if (asset === 'bridge') {
    for (const side of [-1, 1]) {
      box([side * length * 0.5, 0, height - 1.25], [0.32, depth + 5, 2.5], '#143d72');
      box([side * length * 0.5, 0, height - 2.52], [0.4, depth + 5, 0.15], '#fbc632');
      for (let post = -6; post <= 6; post++) box([side * length * 0.5, post * (depth + 5) / 12, height + 1.15], [0.21, 0.17, 1.4], '#465765');
    }
  } else if (asset === 'grandstand' || asset === 'bleachers') {
    const sections = Math.max(2, Math.round(length / 14));
    const tread = depth * 0.75 / 8;
    const rise = height * 0.7 / 8;
    if (fine && height >= 6) {
      const random = mulberry32(Math.round(length * depth));
      const shirts = ['#c62636', '#265793', '#dddcd5', '#242939', '#e9a92b', '#588875', '#42638c'];
      const faces = ['#ae704e', '#724a38', '#e3ac80', '#d59971'];
      for (let row = 0; row < 8; row++) {
        for (let seat = 0.6; seat < length - 0.5; seat += 0.72) {
          const section = seat * sections / length;
          if (Math.abs(section - Math.round(section)) * length / sections < 1 || random() < 0.23) continue;
          const along = seat - length / 2;
          const across = front - 1 - (row + 0.55) * tread;
          const top = (row + 1) * rise;
          const torso = 0.48 + random() * 0.2;
          box([along, across, top + torso / 2], [0.44, 0.32, torso], shirts[Math.floor(random() * shirts.length)]);
          box([along, across, top + torso + 0.11], [0.22, 0.23, 0.24], faces[Math.floor(random() * faces.length)]);
        }
      }
    }
    if (asset === 'grandstand') box([0, depth * 0.45, height + 0.15], [length + 2, 0.14, 0.65], fascia);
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
      const team = ['#e0313d', '#1485ab', '#ef9c22', '#25447a'][Math.floor(bay / 2) % 4];
      box([center, front + 0.42, opening + 0.15], [pitch - 0.05, 0.84, 0.14], '#343e47');
      box([center, front + 0.86, opening + 0.15], [pitch - 0.05, 0.06, 0.21], team);
      box([center, front + 0.49, opening + 0.05], [width * 0.78, 0.12, 0.05], '#fff7dd');
      box([center, front + 0.12, opening], [width + 0.25, 0.25, 0.18], fascia);
      for (const side of [-1, 1]) {
        box([center + side * width / 2, front + 0.09, opening / 2], [0.14, 0.2, opening], steel);
      }
      if (fine) {
        const cabinet = center - width / 2 + 0.65;
        box([cabinet, front + 0.52, 0.52], [1.02, 0.62, 0.9], team);
        box([cabinet, front + 0.52, 1], [1.08, 0.7, 0.08], '#242930');
        for (let drawer = 0; drawer < 5; drawer++) {
          box([cabinet, front + 0.84, 0.24 + drawer * 0.15], [0.85, 0.04, 0.035], steel);
        }
        if (bay % 3 === 1) {
          const roof = pit ? height * 0.9 + 0.5 : height + 0.35;
          box([center, 0, roof + 0.29], [2.8, 1.6, 0.58], '#b3bac0');
          for (let vent = -4; vent <= 4; vent++) {
            box([center + vent * 0.27, 0, roof + 0.59], [0.17, 1.25, 0.025], '#434d54');
          }
        }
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
