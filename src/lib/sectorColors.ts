// The colors of the sector boxes beside each lap in Debrief Coach's recorded laps (no imports, so Node tests run it).
// Each lap's sector times come from the collector (from 1.108.0); a sector the lap didn't drive in full is null.
//
// - purple: the stint's fastest time in that sector (every lap that ties it)
// - green: the first time in that sector in the stint, or faster than the lap before's
// - grey: slower than (or as fast as) the lap before's
// - none: the lap has no time for the sector

export type SectorColor = 'purple' | 'green' | 'grey' | 'none';

// laps: each lap's sector times, in the order they were driven (null for a lap without any). Answers one row of colors
// per lap, as long as the most sectors any lap has
export function sectorColors(laps: readonly (readonly (number | null)[] | null)[]): SectorColor[][] {
  const count = Math.max(0, ...laps.map((times) => times?.length ?? 0));
  const best = Array.from({ length: count }, (_, k) => {
    const times = laps.map((lap) => lap?.[k]).filter((time): time is number => typeof time === 'number');
    return times.length > 0 ? Math.min(...times) : null;
  });
  return laps.map((lap, i) =>
    best.map((fastest, k) => {
      const time = lap?.[k];
      if (typeof time !== 'number') return 'none';
      if (time === fastest) return 'purple';
      const before = i > 0 ? laps[i - 1]?.[k] : null;
      return typeof before !== 'number' || time < before ? 'green' : 'grey';
    })
  );
}
