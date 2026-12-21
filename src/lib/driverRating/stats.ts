// The robust statistics Driver Rating measures with. Pure, no imports.

import type { Anchor } from './config.ts';

export const finite = (values: readonly (number | null | undefined)[]): number[] =>
  values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

export function mean(values: readonly number[]): number | null {
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Population standard deviation (the spread of what was driven, not an estimate of a wider population)
export function standardDeviation(values: readonly number[]): number | null {
  const m = mean(values);
  if (m === null || values.length < 2) return null;
  return Math.sqrt(values.reduce((sum, v) => sum + (v - m) ** 2, 0) / values.length);
}

// Median absolute deviation, scaled by 1.4826 so it estimates the standard deviation of normally distributed values
// while one bad lap moves it far less than it moves the standard deviation
export function robustSpread(values: readonly number[]): number | null {
  const m = median(values);
  if (m === null || values.length < 2) return null;
  return 1.4826 * (median(values.map((v) => Math.abs(v - m))) ?? 0);
}

// Robust coefficient of variation, in percent of the median
export function robustCvPct(values: readonly number[]): number | null {
  const m = median(values);
  const spread = robustSpread(values);
  return m === null || spread === null || m <= 0 ? null : (spread / m) * 100;
}

// Least-squares slope of the values against their order (units per step)
export function slope(values: readonly number[]): number | null {
  const n = values.length;
  if (n < 3) return null;
  const xMean = (n - 1) / 2;
  const yMean = mean(values)!;
  let num = 0;
  let den = 0;
  values.forEach((y, x) => {
    num += (x - xMean) * (y - yMean);
    den += (x - xMean) ** 2;
  });
  return den === 0 ? null : num / den;
}

// The score an anchor table gives a metric: linear between anchors, flat beyond the ends
export function scoreFrom(anchors: readonly Anchor[], metric: number): number {
  if (anchors.length === 0) return 0;
  if (metric <= anchors[0][0]) return anchors[0][1];
  for (let i = 1; i < anchors.length; i++) {
    const [x1, y1] = anchors[i];
    if (metric <= x1) {
      const [x0, y0] = anchors[i - 1];
      return y0 + ((y1 - y0) * (metric - x0)) / (x1 - x0);
    }
  }
  return anchors[anchors.length - 1][1];
}

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

// Rounded for storage and display of a measurement (never of a score the engine keeps working with)
export const round = (value: number, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

// A weighted mean of the parts that are present; null when none is
export function weighted(parts: readonly { value: number | null; weight: number }[]): number | null {
  let total = 0;
  let weight = 0;
  for (const part of parts) {
    if (part.value === null || !Number.isFinite(part.value) || part.weight <= 0) continue;
    total += part.value * part.weight;
    weight += part.weight;
  }
  return weight > 0 ? total / weight : null;
}
