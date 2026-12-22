// Rallycross layouts (docs/virtual-circuit.md's Rallycross): the stretches of the road that are dirt rather than
// pavement, and the jumps. Pure: the geometry (generate.ts, centerline.ts), Track Studio's editor, the studio's
// checks and Circuit Factory's surface agent (agentPlatform/dirtDetect.ts) share it.

import type { Provenance } from './types.ts';

// A stretch of the road drawn as dirt, by lap position (wrapping past the line when `to` < `from`)
export type DirtSection = { from: number; to: number; provenance: Provenance };

// A jump: the road rises over `length` meters to `height` meters above the ground at its crest (`pct`), then lands
// over 60% of that. Decorative: nothing measured says how tall a track's jumps are.
export type JumpDef = { id: string; pct: number; height: number; length: number; provenance: Provenance };

export const JUMP_LIMITS = { height: { min: 0.2, max: 3 }, length: { min: 8, max: 60 }, count: 12 } as const;
export const DEFAULT_JUMP = { height: 1.2, length: 20 } as const;
export const DIRT_LIMITS = { count: 24, minSpan: 0.005, maxSpan: 0.95 } as const;
const LANDING_SHARE = 0.6;

const wrap = (pct: number) => ((pct % 1) + 1) % 1;
export const sectionSpan = (section: { from: number; to: number }) => wrap(section.to - section.from) || 1;
export const withinSection = (pct: number, section: { from: number; to: number }) => wrap(pct - section.from) <= wrap(section.to - section.from);
export const onDirt = (pct: number, sections: readonly DirtSection[] | undefined) => (sections ?? []).some((s) => withinSection(pct, s));

// The road's rise (m) at `distance` meters from a jump's crest (negative before it)
export function jumpRise(jump: Pick<JumpDef, 'height' | 'length'>, distance: number): number {
  const landing = jump.length * LANDING_SHARE;
  if (distance <= -jump.length || distance >= landing) return 0;
  if (distance <= 0) return (jump.height * (1 - Math.cos((Math.PI * (distance + jump.length)) / jump.length))) / 2;
  return (jump.height * (1 + Math.cos((Math.PI * distance) / landing))) / 2;
}

// The stretch of the lap a jump's ramp and landing cover, for a lap `lapMeters` long
export function jumpRange(jump: Pick<JumpDef, 'pct' | 'length'>, lapMeters: number) {
  return { from: wrap(jump.pct - jump.length / lapMeters), to: wrap(jump.pct + (jump.length * LANDING_SHARE) / lapMeters) };
}

// Every jump's rise at lap position `pct`, for a lap `lapMeters` long
export function jumpsRiseAt(jumps: readonly JumpDef[] | undefined, pct: number, lapMeters: number): number {
  let rise = 0;
  for (const jump of jumps ?? []) {
    let delta = wrap(pct - jump.pct);
    if (delta > 0.5) delta -= 1;
    rise += jumpRise(jump, delta * lapMeters);
  }
  return rise;
}

// A layout's dirt sections are sound: in range, not too short or long, not overlapping one another
export function dirtSectionsProblem(sections: readonly DirtSection[] | undefined): string | null {
  const list = sections ?? [];
  if (list.length > DIRT_LIMITS.count) return `At most ${DIRT_LIMITS.count} dirt sections`;
  for (const section of list) {
    if (![section.from, section.to].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) return 'Dirt section out of range';
    const span = sectionSpan(section);
    if (span < DIRT_LIMITS.minSpan || span > DIRT_LIMITS.maxSpan) return 'Dirt sections must be 0.5% to 95% of a lap';
  }
  for (let i = 0; i < list.length; i++) {
    for (let k = i + 1; k < list.length; k++) {
      if (withinSection(list[k].from, list[i]) || withinSection(list[i].from, list[k])) return 'Dirt sections overlap';
    }
  }
  return null;
}

export function jumpsProblem(jumps: readonly JumpDef[] | undefined): string | null {
  const list = jumps ?? [];
  if (list.length > JUMP_LIMITS.count) return `At most ${JUMP_LIMITS.count} jumps`;
  const ids = new Set<string>();
  for (const jump of list) {
    if (ids.has(jump.id)) return 'Jump IDs must be unique';
    ids.add(jump.id);
    if (!(jump.pct >= 0 && jump.pct <= 1)) return 'Jump position out of range';
    if (!(jump.height >= JUMP_LIMITS.height.min && jump.height <= JUMP_LIMITS.height.max)) return `Jump height must be ${JUMP_LIMITS.height.min}-${JUMP_LIMITS.height.max} m`;
    if (!(jump.length >= JUMP_LIMITS.length.min && jump.length <= JUMP_LIMITS.length.max)) return `Jump length must be ${JUMP_LIMITS.length.min}-${JUMP_LIMITS.length.max} m`;
  }
  const sorted = [...list].sort((a, b) => a.pct - b.pct);
  for (let i = 0; i < sorted.length; i++) {
    const next = sorted[(i + 1) % sorted.length];
    if (sorted.length > 1 && wrap(next.pct - sorted[i].pct) < 0.01) return 'Jumps must be at least 1% of a lap apart';
  }
  return null;
}

// ---- Circuit Factory's surface agent on Rallycross layouts ----

export type SurfaceReading = 'dirt' | 'paved' | 'unsure';

export const DIRT_VISION_SYSTEM =
  'You inspect satellite photos of rallycross circuits. Rallycross circuits mix paved sections (asphalt or concrete: smooth grey or black) ' +
  'and loose-surface sections (dirt or gravel: brown, tan or beige, often with tyre marks). Each photo has a red ring on the race track. ' +
  'Say what the racing surface is inside the red ring. Return only JSON: {"surface":"paved"|"dirt"|"unsure","confidence":"high"|"medium"|"low"}.';

export const dirtPrompt = (name: string) =>
  `This satellite photo shows part of ${name}, a rallycross circuit. Is the track surface inside the red ring paved or dirt?`;

// Qwen3-VL's answer for one photo; anything unreadable or low confidence counts as unsure
export function parseSurfaceAnswer(answer: unknown): SurfaceReading {
  if (typeof answer !== 'string') return 'unsure';
  let value: { surface?: unknown; confidence?: unknown } | null = null;
  try {
    const match = /\{[\s\S]*\}/.exec(answer);
    value = match ? JSON.parse(match[0]) : null;
  } catch {
    value = null;
  }
  const surface = typeof value?.surface === 'string' ? value.surface.toLowerCase() : '';
  if (value?.confidence === 'low') return 'unsure';
  if (/dirt|gravel|loose|soil/.test(surface)) return 'dirt';
  if (/paved|asphalt|tarmac|concrete/.test(surface)) return 'paved';
  return 'unsure';
}

// The dirt sections from readings at lap positions round the lap. An unsure reading takes its nearer neighbour's;
// each change of surface falls halfway between the two readings. Null unless the lap has both dirt and pavement.
export function sectionsFromReadings(readings: { pct: number; surface: SurfaceReading }[]): DirtSection[] | null {
  const sorted = [...readings].filter((r) => Number.isFinite(r.pct)).sort((a, b) => a.pct - b.pct);
  const n = sorted.length;
  if (n < 4) return null;
  const known = sorted.map((r) => r.surface);
  for (let i = 0; i < n; i++) {
    if (known[i] !== 'unsure') continue;
    for (let step = 1; step < n; step++) {
      const after = sorted[(i + step) % n].surface;
      const before = sorted[(i - step + n) % n].surface;
      if (before !== 'unsure' || after !== 'unsure') {
        known[i] = before !== 'unsure' ? before : after;
        break;
      }
    }
  }
  if (!known.includes('dirt') || !known.includes('paved')) return null;
  const boundary = (i: number) => {
    const a = sorted[i].pct;
    const b = sorted[(i + 1) % n].pct + (i + 1 === n ? 1 : 0);
    return Math.round(wrap((a + b) / 2) * 10000) / 10000;
  };
  const sections: DirtSection[] = [];
  // Start at a paved reading so no section is split across the array's end
  const start = known.indexOf('paved');
  let from: number | null = null;
  for (let step = 1; step <= n; step++) {
    const i = (start + step) % n;
    const previous = (i - 1 + n) % n;
    if (known[i] === 'dirt' && known[previous] !== 'dirt') from = boundary(previous);
    if (known[i] !== 'dirt' && known[previous] === 'dirt' && from != null) {
      sections.push({ from, to: boundary(previous), provenance: 'provisional' });
      from = null;
    }
  }
  return sections.filter((s) => sectionSpan(s) >= DIRT_LIMITS.minSpan);
}

// The lap positions to photograph: evenly round the lap
export const readingPositions = (count: number) => Array.from({ length: count }, (_, i) => Math.round(((i + 0.5) / count) * 10000) / 10000);

export const describeSections = (sections: readonly DirtSection[]) =>
  sections.map((s) => `${(s.from * 100).toFixed(1)}–${(s.to * 100).toFixed(1)}%`).join(', ');
