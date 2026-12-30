// How long AI Race Director's detector takes and how much it needs, for simulated fields (npm run race-director:benchmark)
import { detectRace } from '../src/lib/raceDirector/detect.ts';
import { contextOf, read, simulate } from './lib/simulatedRace.mjs';

console.log('cars  minutes  timeline     read      detect   heap     events');
for (const [n, minutes] of [[20, 20], [40, 45], [60, 60], [60, 180], [60, 360]]) {
  const cars = Array.from({ length: n }, (_, i) => ({ idx: i, grid: 0.002 + i * 0.002, lap: 90 + ((i * 7) % 23) * 0.12, does: Array.from({ length: Math.floor(minutes / 15) }, (_, j) => ({ from: 200 + j * 850 + i * 7, to: 215 + j * 850 + i * 7, pace: 1 + (((i + j) % 5) - 2) * 0.02 })) }));
  const bytes = simulate({ cars, laps: Math.round((minutes * 60) / 91), hz: 2 });
  globalThis.gc?.();
  const before = process.memoryUsage().rss;
  const a = performance.now();
  const timeline = read(bytes);
  const b = performance.now();
  const result = detectRace(timeline, contextOf(cars));
  const c = performance.now();
  console.log(`${String(n).padEnd(6)}${String(minutes).padEnd(9)}${(bytes.length / 1e6).toFixed(1).padStart(5)} MB ${(b - a).toFixed(0).padStart(6)} ms ${(c - b).toFixed(0).padStart(6)} ms ${((process.memoryUsage().rss - before) / 1e6).toFixed(0).padStart(5)} MB  ${result.events.length} (${timeline.samples} samples)`);
}
