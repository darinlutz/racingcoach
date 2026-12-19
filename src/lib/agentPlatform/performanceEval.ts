// Held-out performance measurements (Phase 12). Pure. FPS and triangle counts come only from recorded samples.
// Missing values stay missing. Nothing is invented.

export type PerformanceSample = {
  view: string;
  fps: number | null;
  triangles: number | null;
  source: 'measured';
};

export type PerformanceFixture = {
  id: string;
  synthetic: true;
  samples: PerformanceSample[];
};

export type PerformanceEval = {
  fixtureId: string;
  synthetic: true;
  samples: number;
  measuredFps: number | null;
  measuredTriangles: number | null;
  missingFps: number;
  invented: false;
  productionUnchanged: true;
};

export function parsePerformanceFixture(raw: unknown): PerformanceFixture | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'performance fixture missing' };
  const value = raw as Record<string, unknown>;
  if (value.synthetic !== true) return { error: 'performance fixture must be synthetic' };
  if (typeof value.id !== 'string' || !value.id.trim()) return { error: 'performance fixture id' };
  if (!Array.isArray(value.samples) || value.samples.length < 1) return { error: 'performance fixture samples' };
  const samples: PerformanceSample[] = [];
  for (const item of value.samples) {
    if (!item || typeof item !== 'object') return { error: 'performance sample' };
    const row = item as Record<string, unknown>;
    if (row.source !== 'measured') return { error: 'performance source' };
    if (typeof row.view !== 'string' || !row.view.trim()) return { error: 'performance view' };
    const fps = row.fps == null ? null : typeof row.fps === 'number' && Number.isFinite(row.fps) && row.fps >= 0 ? row.fps : null;
    if (row.fps != null && fps == null) return { error: 'performance fps' };
    const triangles =
      row.triangles == null
        ? null
        : typeof row.triangles === 'number' && Number.isInteger(row.triangles) && row.triangles >= 0
          ? row.triangles
          : null;
    if (row.triangles != null && triangles == null) return { error: 'performance triangles' };
    samples.push({ view: row.view.trim().slice(0, 80), fps, triangles, source: 'measured' });
  }
  return { id: value.id.trim().slice(0, 80), synthetic: true, samples };
}

export function evaluatePerformance(fixture: PerformanceFixture): PerformanceEval {
  const fpsValues = fixture.samples.map((s) => s.fps).filter((n): n is number => n != null);
  const triValues = fixture.samples.map((s) => s.triangles).filter((n): n is number => n != null);
  const mean = (values: number[]) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null);
  return {
    fixtureId: fixture.id,
    synthetic: true,
    samples: fixture.samples.length,
    measuredFps: mean(fpsValues),
    measuredTriangles: mean(triValues) != null ? Math.round(mean(triValues)!) : null,
    missingFps: fixture.samples.length - fpsValues.length,
    invented: false,
    productionUnchanged: true,
  };
}

export function sanitizePerformancePayload(): Record<string, unknown> {
  return { pipeline: 'performance', synthetic: true, invented: false };
}
