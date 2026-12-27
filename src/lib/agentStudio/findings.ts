// The Telemetry Analyst's findings (docs/agent-studio.md): deterministic, from a measured session (the focus area
// runs measureCollectorSession makes), each with an evidence ID the Driver Coach must cite and Quality Assurance
// checks. Brakepoints are only ever relative to the driver's fastest run there, never a place on the track
// (AGENTS.md: AI coaches never say where on the track something happens). No imports.

type Run = { lap: string; seconds: number; brakeFeet: number | null; maxBrakePct: number; minSpeedMph: number; exitSpeedMph: number };
export type MeasuredInput = {
  track: string;
  car: string;
  laps: { id: string; lapSeconds: number; offTrack?: boolean; incidents?: number }[];
  session: { areas: { name: string; runs: Run[] }[] } | null;
};

export type FindingKind = 'timeLoss' | 'brakepoint' | 'peakBrake' | 'minSpeed' | 'exitSpeed' | 'consistency';
export type Finding = { id: string; area: string; kind: FindingKind; text: string; value: number };
export type AreaSummary = { area: string; runs: number; bestSeconds: number; meanSeconds: number; timeLostSeconds: number; spreadSeconds: number };
export type Findings = {
  summary: { track: string; car: string; laps: number; cleanLaps: number; bestLapSeconds: number | null; areas: number; recoverableSeconds: number };
  areas: AreaSummary[];
  items: Finding[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const round5 = (n: number) => Math.round(n / 5) * 5;
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

export function analyzeFindings(measured: MeasuredInput): Findings {
  const unclean = new Set(measured.laps.filter((l) => l.offTrack || (l.incidents ?? 0) > 0).map((l) => l.id));
  const clean = measured.laps.filter((l) => !unclean.has(l.id));
  const areas: AreaSummary[] = [];
  const items: Finding[] = [];
  const byArea: { area: string; runs: Run[]; best: Run; summary: AreaSummary }[] = [];
  for (const area of measured.session?.areas ?? []) {
    const runs = area.runs.filter((r) => !unclean.has(r.lap) && Number.isFinite(r.seconds) && r.seconds > 0);
    if (runs.length < 2) continue;
    const best = runs.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    const meanSeconds = mean(runs.map((r) => r.seconds));
    const summary = {
      area: area.name,
      runs: runs.length,
      bestSeconds: r2(best.seconds),
      meanSeconds: r2(meanSeconds),
      timeLostSeconds: r2(meanSeconds - best.seconds),
      spreadSeconds: r2(Math.max(...runs.map((r) => r.seconds)) - best.seconds),
    };
    areas.push(summary);
    byArea.push({ area: area.name, runs, best, summary });
  }
  areas.sort((a, b) => b.timeLostSeconds - a.timeLostSeconds);
  byArea.sort((a, b) => b.summary.timeLostSeconds - a.summary.timeLostSeconds);
  let n = 0;
  const add = (area: string, kind: FindingKind, text: string, value: number) => items.push({ id: `F${++n}`, area, kind, text, value });
  for (const { area, runs, best, summary } of byArea) {
    add(area, 'timeLoss', `${area}: you lose ${summary.timeLostSeconds.toFixed(2)} s on average to your fastest run there (${summary.runs} clean runs).`, summary.timeLostSeconds);
    const others = runs.filter((r) => r !== best);
    if (best.brakeFeet !== null && others.every((r) => r.brakeFeet !== null)) {
      const diff = round5(mean(others.map((r) => r.brakeFeet!)) - best.brakeFeet);
      if (Math.abs(diff) >= 5) {
        add(area, 'brakepoint', `${area}: on your other runs you brake ${Math.abs(diff)} ft ${diff < 0 ? 'earlier' : 'later'} than on your fastest run, on average.`, diff);
      }
    }
    const peak = Math.round(mean(others.map((r) => r.maxBrakePct)) - best.maxBrakePct);
    if (best.maxBrakePct > 0 && Math.abs(peak) >= 5) {
      add(area, 'peakBrake', `${area}: your peak brake pressure is ${Math.abs(peak)}% ${peak < 0 ? 'lower' : 'higher'} than on your fastest run.`, peak);
    }
    const minDiff = Math.round((mean(others.map((r) => r.minSpeedMph)) - best.minSpeedMph) * 10) / 10;
    if (Math.abs(minDiff) >= 1) add(area, 'minSpeed', `${area}: minimum speed is ${Math.abs(minDiff)} mph ${minDiff < 0 ? 'lower' : 'higher'} than on your fastest run.`, minDiff);
    const exitDiff = Math.round((mean(others.map((r) => r.exitSpeedMph)) - best.exitSpeedMph) * 10) / 10;
    if (Math.abs(exitDiff) >= 1) add(area, 'exitSpeed', `${area}: exit speed is ${Math.abs(exitDiff)} mph ${exitDiff < 0 ? 'lower' : 'higher'} than on your fastest run.`, exitDiff);
    if (summary.spreadSeconds >= 0.3) add(area, 'consistency', `${area}: your runs there spread over ${summary.spreadSeconds.toFixed(2)} s.`, summary.spreadSeconds);
  }
  const best = clean.length ? Math.min(...clean.map((l) => l.lapSeconds)) : null;
  return {
    summary: {
      track: measured.track,
      car: measured.car,
      laps: measured.laps.length,
      cleanLaps: clean.length,
      bestLapSeconds: best,
      areas: areas.length,
      recoverableSeconds: r2(areas.reduce((s, a) => s + a.timeLostSeconds, 0)),
    },
    areas,
    items,
  };
}
