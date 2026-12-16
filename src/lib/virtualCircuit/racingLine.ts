import { findCorners, type Corner } from './autoLayout.ts';
import { offsetLine, type TrackLine } from './centerline.ts';
import { safeOffset } from './meshes.ts';

const clearance = 1.8;
const wrap = (value: number, length: number) => ((value % length) + length) % length;

function cornerTargets(line: TrackLine, corners: Corner[]) {
  const count = line.samples.length;
  const spacing = line.length / count;
  const turns = corners.map(corner => {
    const start = Math.round(corner.from * count);
    const span = Math.round(corner.lengthMeters / spacing);
    let weight = 0;
    let moment = 0;
    for (let step = 0; step < span; step++) {
      const curvature = line.samples[(start + step) % count].curvature;
      weight += curvature ** 2;
      moment += curvature ** 2 * (step + 0.5);
    }
    const fraction = weight ? moment / weight / span : 0.5;
    const apex = corner.from * line.length + corner.lengthMeters * Math.min(0.68, Math.max(0.38, fraction + 0.035));
    const reach = Math.max(65, corner.lengthMeters * 0.57 + 25);
    return { at: wrap(apex, line.length), side: corner.sign, reach };
  }).sort((first, second) => first.at - second.at);

  const targets: { at: number; side: number }[] = [...turns];
  for (const [index, turn] of turns.entries()) {
    const next = turns[(index + 1) % turns.length];
    const gap = wrap(next.at - turn.at, line.length) || line.length;
    const linked = turn.side !== next.side;
    if (linked && gap < 180) continue;
    const reach = linked ? gap / 3 : gap / 2;
    const exit = Math.min(turn.reach, reach);
    const entry = Math.min(next.reach, reach);
    targets.push({ at: wrap(turn.at + exit, line.length), side: -turn.side });
    if (gap - exit - entry > 1) targets.push({ at: wrap(next.at - entry, line.length), side: -next.side });
  }
  return targets.sort((first, second) => first.at - second.at);
}

// A paved oval has one continuous arc at each end. Project onto the long axis
// so local curvature peaks and short chutes don't create extra apexes.
function ovalTargets(line: TrackLine) {
  const { samples, length } = line;
  const count = samples.length;
  let xxMinusYY = 0;
  let twiceXY = 0;
  for (const [i, sample] of samples.entries()) {
    const opposite = samples[(i + Math.floor(count / 2)) % count];
    const x = sample.position[0] - opposite.position[0];
    const y = sample.position[1] - opposite.position[1];
    xxMinusYY += x * x - y * y;
    twiceXY += 2 * x * y;
  }
  const heading = Math.atan2(twiceXY, xxMinusYY) / 2;
  const dx = Math.cos(heading);
  const dy = Math.sin(heading);
  const projection = samples.map(({ position: [x, y] }) => x * dx + y * dy);
  const ends = [projection.indexOf(Math.min(...projection)), projection.indexOf(Math.max(...projection))];
  const inside = line.clockwise ? -1 : 1;
  const targets = [];
  for (const [i, apex] of ends.entries()) {
    targets.push({ at: samples[apex].pct * length, side: inside });
    for (const direction of [-1, 1]) {
      // Stop at the straight on each side, never beyond halfway to the other end.
      const gap = wrap(direction * (ends[1 - i] - apex), count);
      let steps = Math.ceil(gap * 0.16);
      while (steps < Math.floor(gap / 2)) {
        const [tx, ty] = samples[wrap(apex + direction * steps, count)].tangent;
        if (Math.abs(tx * dx + ty * dy) > 0.99) break;
        steps++;
      }
      targets.push({ at: samples[wrap(apex + direction * steps, count)].pct * length, side: -inside });
    }
  }
  return targets.sort((a, b) => a.at - b.at);
}

export function planRacingLine(line: TrackLine, corners = findCorners(line), pavedOval = false) {
  const targets = pavedOval ? ovalTargets(line) : cornerTargets(line, corners.length ? corners : findCorners(line, 500));
  const count = line.samples.length;
  if (!targets.length) return { path: line, offsets: new Array<number>(count).fill(0) };
  const spacing = line.length / count;
  const limits = line.samples.map(sample => Math.max(0,
    Math.abs(safeOffset(Math.abs(sample.curvature), sample.width / 2)) - clearance));
  for (let step = 0; step < 2 * count; step++) {
    const forward = step % count;
    const reverse = count - 1 - forward;
    limits[forward] = Math.min(limits[forward], limits[(forward + count - 1) % count] + 0.12 * spacing);
    limits[reverse] = Math.min(limits[reverse], limits[(reverse + 1) % count] + 0.12 * spacing);
  }
  let cursor = 0;
  let offsets = line.samples.map((sample, index) => {
    const station = sample.pct * line.length;
    while (cursor < targets.length && targets[cursor].at <= station) cursor++;
    const before = targets[(cursor + targets.length - 1) % targets.length];
    const after = targets[cursor % targets.length];
    const span = wrap(after.at - before.at, line.length) || line.length;
    const fraction = wrap(station - before.at, line.length) / span;
    const blend = (1 - Math.cos(Math.PI * fraction)) / 2;
    const offset = pavedOval ? Math.min(sample.width / 3, limits[index]) : limits[index];
    return offset * (before.side + (after.side - before.side) * blend);
  });

  // A fixed 12 m smoothing radius would flatten the apex on short Legends ovals.
  const radius = pavedOval ? Math.min(12, line.length * 0.01) : 12;
  const reach = Math.max(1, Math.round(radius / spacing));
  for (let pass = 0; pass < 4; pass++) {
    let sum = 0;
    for (let step = -reach; step <= reach; step++) sum += offsets[(step + count) % count];
    offsets = offsets.map((_, index) => {
      const relaxed = sum / (2 * reach + 1);
      sum += offsets[(index + reach + 1) % count] - offsets[(index - reach + count) % count];
      const limit = limits[index];
      return Math.max(-limit, Math.min(limit, relaxed));
    });
  }
  return { path: offsetLine(line, offsets), offsets };
}
